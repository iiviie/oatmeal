import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  Notification,
  protocol,
  screen,
  session,
  shell,
  Tray,
} from 'electron';
import { ChildProcess, execFile, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { Readable } from 'stream';
import { promisify } from 'util';
import {
  ActiveRecordingState,
  AppSettings,
  AppStateSnapshot,
  AudioLevels,
  CountdownAlertState,
  DetectedMeeting,
  MeetingSource,
  NotesGenerationProgress,
  PermissionsState,
  RecordingRecord,
  TranscriptData,
  TranscriptionProgress,
  TranscriptionSetup,
  ViewCommand,
  WatcherStatus,
} from '../shared/types';
import { inspectBrowsersForMeet, resetBrowserDenials } from './browserInspector';
import {
  isInsideAnyDir,
  parseByteRange,
  resolveMediaFile,
  sanitizeSettingsPatch,
} from './ipcGuards';
import { MeetingDetector, NativeSnapshot } from './meetingDetector';
import {
  buildNotesPromptForCopy,
  getNotesAgentAvailability,
  isGenericTitle,
  NotesGeneratorService,
  refreshNotesAgentAvailability,
  resolveNotesAgent,
} from './notesGenerator';
import { NativeRecorder } from './recorder';
import { LocalStorage } from './storage';
import { rumbleBlocker, TranscriberService } from './transcriber';
import { createTrayIcon } from './trayIcon';
import { readBounds, writeBounds } from './windowState';

const execFileAsync = promisify(execFile);

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'oatmeal-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

const isDev = Boolean(process.env.ELECTRON_DEV_URL);
const devUrl = process.env.ELECTRON_DEV_URL || 'http://localhost:5179';

function resolveHelperBinary(): string {
  const candidates = [
    path.resolve(process.resourcesPath || '', 'native/oatmeal-helper'),
    path.resolve(__dirname, '../../../native/bin/oatmeal-helper'),
    path.resolve(__dirname, '../../native/bin/oatmeal-helper'),
    path.resolve(process.cwd(), 'native/bin/oatmeal-helper'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[0];
}

function isPackagedMacApp(): boolean {
  return process.platform === 'darwin' && process.execPath.includes('.app/Contents/MacOS/Oatmeal');
}

/** A mounted DMG or a quarantined copy: permissions and login items would not stick there. */
export function isTemporaryAppLocation(execPath: string, bundleWritable: boolean): boolean {
  if (execPath.includes('/AppTranslocation/')) return true;
  return execPath.startsWith('/Volumes/') && !bundleWritable;
}

function runsFromTemporaryLocation(): boolean {
  if (!isPackagedMacApp()) return false;
  let writable = true;
  try {
    fs.accessSync(path.resolve(process.execPath, '../../..'), fs.constants.W_OK);
  } catch {
    writable = false;
  }
  return isTemporaryAppLocation(process.execPath, writable);
}

/** Returns true when the app is moving and will relaunch itself. */
async function offerMoveToApplications(): Promise<boolean> {
  if (!runsFromTemporaryLocation()) return false;
  const { response } = await dialog.showMessageBox({
    type: 'question',
    message: 'Move Oatmeal to your Applications folder?',
    detail:
      'Oatmeal is running from a temporary location, so macOS may forget its permissions. Moving it fixes that.',
    buttons: ['Move to Applications', 'Not Now'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return false;
  try {
    if (app.moveToApplicationsFolder()) return true;
  } catch (err) {
    console.error('Could not move to Applications:', err);
  }
  await dialog.showMessageBox({
    type: 'info',
    message: 'Oatmeal could not be moved',
    detail: 'Quit Oatmeal, then drag it into your Applications folder in Finder.',
    buttons: ['OK'],
  });
  return false;
}

function formatTimerShort(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function hasAudioData(filePath: string): boolean {
  try {
    return fs.statSync(filePath).size > 44;
  } catch {
    return false;
  }
}

function folderHasAudio(folderPath: string): boolean {
  return ['mixed.wav', 'system.wav', 'mic.wav'].some((name) =>
    hasAudioData(path.join(folderPath, name))
  );
}

class OatmealApp {
  private mainWindow: BrowserWindow | null = null;
  private alertWindow: BrowserWindow | null = null;
  private tray: Tray | null = null;
  private storage!: LocalStorage;
  private transcriber!: TranscriberService;
  private notesGenerator = new NotesGeneratorService();
  private helperPath!: string;
  private recorder!: NativeRecorder;
  private watcherProc: ChildProcess | null = null;
  private detector = new MeetingDetector();
  private activeTranscriptions = new Map<string, TranscriptionProgress>();
  private activeNotesJobs = new Map<string, NotesGenerationProgress>();

  private activeRecording: ActiveRecordingState | null = null;
  private activeFolderPath: string | null = null;
  private activeRecordingRecord: RecordingRecord | null = null;
  private startPromise: Promise<ActiveRecordingState | null> | null = null;
  private stopPromise: Promise<RecordingRecord | null> | null = null;
  private recorderWatchdog: NodeJS.Timeout | null = null;
  private transcriptionQueue: Promise<unknown> = Promise.resolve();
  private transcribing = false;
  private transcriptionSetup: TranscriptionSetup = { stage: 'idle' };
  private preparePromise: Promise<void> | null = null;
  private setupRun = 0;
  private agentRefresh: Promise<void> | null = null;
  private lastAgentRefreshTs = 0;
  private permissionQueue: Promise<unknown> = Promise.resolve();
  private runningBrowsers: string[] = [];
  private initialized = false;

  private permissions: PermissionsState = {
    microphone: 'notDetermined',
    systemAudio: 'notDetermined',
    automation: 'notDetermined',
    defaultInputDevice: 'Microphone',
  };

  private countdownState: CountdownAlertState | null = null;
  private countdownMeeting: DetectedMeeting | null = null;
  private countdownInterval: NodeJS.Timeout | null = null;
  private alertDismissTimer: NodeJS.Timeout | null = null;
  private inspectingBrowsers = false;
  private lastBrowserInspectTs = 0;
  private cachedBrowserTabs: Awaited<ReturnType<typeof inspectBrowsersForMeet>>['tabs'] = [];
  private isQuitting = false;
  private logFilePath = '';

  private logDetector(msg: string): void {
    try {
      if (!this.logFilePath) {
        const dir = path.join(app.getPath('logs'));
        fs.mkdirSync(dir, { recursive: true });
        this.logFilePath = path.join(dir, 'detector.log');
      }
      if (fs.existsSync(this.logFilePath) && fs.statSync(this.logFilePath).size > 256_000) {
        fs.truncateSync(this.logFilePath, 0);
      }
      fs.appendFileSync(this.logFilePath, `[${new Date().toISOString()}] ${msg}\n`);
    } catch {
      // never crash on logging
    }
  }

  public async init(): Promise<void> {
    nativeTheme.themeSource = 'dark';
    this.storage = new LocalStorage(app.getPath('userData'));
    this.transcriber = new TranscriberService(app.getPath('userData'));
    this.helperPath = resolveHelperBinary();
    this.recorder = new NativeRecorder(this.helperPath);
    const { openAtLogin, setupCompleted } = this.storage.getSettings();
    if (setupCompleted !== false) this.applyLoginItemSetting(openAtLogin);
    this.recoverInterruptedRecordings();

    this.recorder.on('unexpected-exit', () => this.handleRecorderExit());
    this.recorder.on('levels', (levels: AudioLevels) => {
      if (this.activeRecording) {
        this.activeRecording.elapsedSec = levels.elapsedSec;
        this.updateTrayTitle();
      }
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        this.mainWindow.webContents.send('oatmeal:levels', levels);
      }
    });

    this.registerMediaProtocol();
    this.setupApplicationMenu();
    this.registerIpcHandlers();
    this.createTray();
    this.createMainWindow();
    this.createAlertWindow();
    this.initialized = true;
    if (this.storage.getUnavailableDir()) {
      this.notifyUser(
        'Recordings folder unavailable',
        `New recordings are saved in ${this.storage.getSettings().recordingsDir} for now. Check that Oatmeal may access your Documents folder in System Settings, then reopen it.`
      );
    }
    void this.refreshNotesAgents();

    await this.refreshPermissions();
    this.startNativeWatcher();
  }

  private registerMediaProtocol(): void {
    protocol.handle('oatmeal-media', async (request) => {
      try {
        const media = resolveMediaFile(request.url, this.storage.getRecordingDirs());
        if (!media) return new Response('Not found', { status: 404 });
        const { filePath: resolved, contentType, size: fileSize } = media;

        const range = parseByteRange(request.headers.get('range'), fileSize);
        if (range === 'unsatisfiable') {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${fileSize}` },
          });
        }
        if (range) {
          const { start, end } = range;
          const chunkSize = end - start + 1;
          const nodeStream = fs.createReadStream(resolved, { start, end });
          const webStream = Readable.toWeb(nodeStream) as ReadableStream;
          return new Response(webStream, {
            status: 206,
            headers: {
              'Content-Range': `bytes ${start}-${end}/${fileSize}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': String(chunkSize),
              'Content-Type': contentType,
            },
          });
        }

        const nodeStream = fs.createReadStream(resolved);
        const webStream = Readable.toWeb(nodeStream) as ReadableStream;
        return new Response(webStream, {
          status: 200,
          headers: {
            'Accept-Ranges': 'bytes',
            'Content-Length': String(fileSize),
            'Content-Type': contentType,
          },
        });
      } catch {
        return new Response('Internal error', { status: 500 });
      }
    });
  }

  private viewItem(
    label: string,
    accelerator: string,
    command: ViewCommand
  ): Electron.MenuItemConstructorOptions {
    return {
      label,
      accelerator,
      click: () => {
        if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
        this.showMainWindow();
        this.mainWindow.webContents.send('oatmeal:command', command);
      },
    };
  }

  private setupApplicationMenu(): void {
    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: app.name,
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      {
        label: 'Edit',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ],
      },
      {
        label: 'Meeting',
        submenu: [
          {
            label: 'Start / Stop Recording',
            accelerator: 'CmdOrCtrl+R',
            click: () => {
              if (this.activeRecording) {
                void this.stopActiveRecording(false);
              } else {
                void this.startRecording('manual', 'Untitled recording', undefined, undefined, false);
              }
            },
          },
          { type: 'separator' },
          {
            label: 'Test Google Meet 5s Alert',
            accelerator: 'CmdOrCtrl+Shift+M',
            click: () => this.triggerSimulatedMeeting('google-meet'),
          },
          {
            label: 'Test Slack Huddle 5s Alert',
            accelerator: 'CmdOrCtrl+Shift+H',
            click: () => this.triggerSimulatedMeeting('slack-huddle'),
          },
        ],
      },
      {
        label: 'View',
        submenu: [
          this.viewItem('Show / Hide Sidebar', 'CmdOrCtrl+\\', 'toggle-sidebar'),
          this.viewItem('Show / Hide Player', 'CmdOrCtrl+J', 'toggle-player'),
          { type: 'separator' },
          this.viewItem('Bigger Text', 'CmdOrCtrl+Plus', 'text-bigger'),
          this.viewItem('Smaller Text', 'CmdOrCtrl+-', 'text-smaller'),
          this.viewItem('Default Text Size', 'CmdOrCtrl+0', 'text-reset'),
          { type: 'separator' },
          this.viewItem('Go to…', 'CmdOrCtrl+K', 'palette'),
          this.viewItem('Search', 'CmdOrCtrl+F', 'search'),
          this.viewItem('Calendar', 'CmdOrCtrl+D', 'calendar'),
          { type: 'separator' },
          // Intentionally remap Reload to Cmd+Shift+R so Cmd+R never wipes an active recording!
          ...(isDev
            ? [
                { role: 'forceReload' as const, accelerator: 'CmdOrCtrl+Shift+R' },
                { role: 'toggleDevTools' as const, accelerator: 'Alt+CmdOrCtrl+I' },
              ]
            : []),
          { role: 'togglefullscreen' },
        ],
      },
      {
        label: 'Window',
        submenu: [{ role: 'minimize' }, { role: 'close' }],
      },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  private applyLoginItemSetting(openAtLogin: boolean): void {
    if (!isPackagedMacApp() || runsFromTemporaryLocation()) return;
    try {
      app.setLoginItemSettings({
        openAtLogin,
        openAsHidden: true,
      });
    } catch {
      // ignore if login item registration is unavailable in sandboxed env
    }
  }

  private createMainWindow(): void {
    const boundsFile = path.join(app.getPath('userData'), 'window.json');
    const win = new BrowserWindow({
      width: 1040,
      height: 700,
      ...readBounds(
        boundsFile,
        screen.getAllDisplays().map((d) => d.workArea)
      ),
      minWidth: 760,
      minHeight: 520,
      title: 'Oatmeal',
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 20, y: 18 },
      backgroundColor: '#1c1c1e',
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    win.once('ready-to-show', () => {
      const openedHidden =
        process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAsHidden;
      if (!openedHidden || this.storage.getSettings().setupCompleted === false) {
        win.show();
      }
    });
    let saveTimer: NodeJS.Timeout | undefined;
    const saveBounds = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        if (!win.isDestroyed() && !win.isFullScreen()) writeBounds(boundsFile, win.getNormalBounds());
      }, 400);
    };
    win.on('resize', saveBounds);
    win.on('move', saveBounds);
    win.on('focus', () => {
      void this.refreshPermissions();
      if (Date.now() - this.lastAgentRefreshTs > 10_000) void this.refreshNotesAgents();
    });
    win.on('close', (e) => {
      if (!win.isFullScreen()) writeBounds(boundsFile, win.getNormalBounds());
      // Keep running quietly as a background menu bar daemon unless user explicitly quits
      if (!this.isQuitting && process.platform === 'darwin') {
        e.preventDefault();
        if (win.isFullScreen()) {
          // Hiding a fullscreen window leaves an empty black Space behind
          win.once('leave-full-screen', () => win.hide());
          win.setFullScreen(false);
        } else {
          win.hide();
        }
      }
    });

    if (isDev) {
      void win.loadURL(devUrl);
    } else {
      void win.loadFile(path.resolve(__dirname, '../../dist/index.html'));
    }

    this.mainWindow = win;
  }

  private createAlertWindow(): void {
    const workArea = screen.getPrimaryDisplay().workArea;
    const frameW = 368;
    const frameH = 92;
    const x = workArea.x + workArea.width - frameW - 4;
    const y = workArea.y + 4;

    const win = new BrowserWindow({
      width: frameW,
      height: frameH,
      x,
      y,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      acceptFirstMouse: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

    if (isDev) {
      void win.loadURL(`${devUrl}/alert.html`);
    } else {
      void win.loadFile(path.resolve(__dirname, '../../dist/alert.html'));
    }

    this.alertWindow = win;
  }

  private positionAlertTopRight(): void {
    if (!this.alertWindow || this.alertWindow.isDestroyed()) return;
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const workArea = (cursorDisplay || screen.getPrimaryDisplay()).workArea;
    const frameW = 368;
    const x = workArea.x + workArea.width - frameW - 4;
    const y = workArea.y + 4;
    this.alertWindow.setPosition(x, y, false);
  }

  private createTray(): void {
    this.tray = new Tray(createTrayIcon(false));
    this.tray.setToolTip('Oatmeal — Listening for Google Meet & Slack Huddles');
    this.updateTrayMenu();
  }

  private updateTrayTitle(): void {
    if (!this.tray) return;
    if (this.activeRecording) {
      this.tray.setTitle(` ${formatTimerShort(this.activeRecording.elapsedSec)}`, {
        fontType: 'monospacedDigit',
      });
    } else {
      this.tray.setTitle('');
    }
  }

  private updateTrayMenu(): void {
    if (!this.tray) return;
    this.tray.setImage(createTrayIcon(Boolean(this.activeRecording)));
    this.updateTrayTitle();

    const items: Electron.MenuItemConstructorOptions[] = [];
    if (this.activeRecording) {
      items.push(
        {
          label: `Recording: ${this.activeRecording.title}`,
          enabled: false,
        },
        {
          label: 'Stop Recording',
          click: () => void this.stopActiveRecording(false),
        }
      );
    } else {
      const settings = this.storage.getSettings();
      items.push(
        {
          label: settings.watcherEnabled
            ? 'Listening for Meet & Slack Huddles'
            : 'Auto-detection paused',
          enabled: false,
        },
        {
          label: 'Start Manual Recording',
          click: () => void this.startRecording('manual', 'Untitled recording', undefined, undefined, false),
        },
        {
          label: 'Record a Meeting in This Room',
          visible: rumbleBlocker() === null,
          click: () => void this.startRecording('in-person', 'In-person meeting'),
        }
      );
    }

    items.push(
      { type: 'separator' },
      {
        label: 'Open Oatmeal',
        click: () => this.showMainWindow(),
      },
      {
        label: 'Quit Oatmeal',
        click: () => {
          this.isQuitting = true;
          app.quit();
        },
      }
    );

    this.tray.setContextMenu(Menu.buildFromTemplate(items));
  }

  public showMainWindow(): void {
    if (!this.initialized) return;
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      this.createMainWindow();
    }
    this.mainWindow?.show();
    this.mainWindow?.focus();
  }

  // MARK: - Native Watcher & Meeting Detection

  private startNativeWatcher(): void {
    if (!fs.existsSync(this.helperPath)) {
      console.error('Native helper missing at', this.helperPath);
      return;
    }

    const child = spawn(this.helperPath, ['watch'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.watcherProc = child;

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed);
        if (msg.type === 'snapshot') {
          this.handleNativeSnapshot(msg as NativeSnapshot).catch((e) =>
            this.logDetector(`Snapshot error: ${String(e)}`)
          );
        }
      } catch {
        // ignore malformed line
      }
    });

    child.on('error', (err) => {
      this.logDetector(`Watcher error: ${err.message}`);
    });

    child.on('close', () => {
      this.watcherProc = null;
      if (!this.isQuitting) {
        setTimeout(() => this.startNativeWatcher(), 3000);
      }
    });
  }

  private async handleNativeSnapshot(snapshot: NativeSnapshot): Promise<void> {
    if (snapshot.defaultInputDevice) {
      this.permissions.defaultInputDevice = snapshot.defaultInputDevice;
    }

    const settings = this.storage.getSettings();
    if (!settings.watcherEnabled) {
      return;
    }

    // Inspect browser tabs via AppleScript (faster cadence when audio/mic is active!)
    const now = Date.now();
    const hasActiveBrowserAudio =
      snapshot.anyInputRunning ||
      snapshot.audioProcesses.some((p) => {
        const b = (p.bundleId + ' ' + p.appName).toLowerCase();
        return (
          b.includes('chrome') ||
          b.includes('brave') ||
          b.includes('safari') ||
          b.includes('arc') ||
          b.includes('edge')
        );
      });
    const inspectIntervalMs = hasActiveBrowserAudio ? 800 : 2200;
    this.runningBrowsers = snapshot.runningMeetingApps.filter(
      (b) => !b.toLowerCase().includes('slack')
    );
    // Reading tabs triggers a macOS prompt, so first-run setup asks for it instead
    const mayInspect =
      settings.setupCompleted !== false || this.permissions.automation === 'authorized';
    const shouldInspectBrowsers =
      mayInspect &&
      !this.inspectingBrowsers &&
      now - this.lastBrowserInspectTs >= inspectIntervalMs &&
      this.runningBrowsers.length > 0;

    if (shouldInspectBrowsers) {
      this.inspectingBrowsers = true;
      this.lastBrowserInspectTs = now;
      try {
        const res = await inspectBrowsersForMeet(snapshot.runningMeetingApps);
        if (res.errors.length > 0) {
          this.logDetector(`browserInspector errors: ${res.errors.join(' | ')}`);
        }
        if (res.tabs.length > 0 && this.cachedBrowserTabs.length === 0) {
          this.logDetector(
            `Found Meet tabs: ${res.tabs.map((t) => `${t.browser}:${t.meetingCode}`).join(', ')}`
          );
        }
        this.cachedBrowserTabs = res.tabs;
        const prevAuto = this.permissions.automation;
        if (res.automationChecked) {
          this.permissions.automation = 'authorized';
        } else if (res.automationDenied) {
          this.permissions.automation = 'denied';
        }
        if (prevAuto !== this.permissions.automation) {
          this.broadcastState();
        }
      } finally {
        this.inspectingBrowsers = false;
      }
    }

    // Detection may have been paused while the browsers were being inspected
    if (!this.storage.getSettings().watcherEnabled) return;

    const events = this.detector.evaluate(snapshot, this.cachedBrowserTabs);
    for (const ev of events) {
      this.logDetector(
        `Event ${ev.type}: ${ev.meeting.source} (${ev.meeting.meetingKey}) "${ev.meeting.title}"`
      );
      if (ev.type === 'meeting-started') {
        this.onMeetingDetected(ev.meeting);
      } else if (ev.type === 'meeting-updated') {
        if (
          this.activeRecording &&
          this.activeRecording.meetingKey === ev.meeting.meetingKey &&
          this.activeRecording.title.startsWith('Google Meet (')
        ) {
          this.activeRecording.title = ev.meeting.title;
          this.broadcastState();
        }
      } else if (ev.type === 'meeting-ended') {
        this.onMeetingEnded(ev.meeting);
      }
    }
  }

  private onMeetingDetected(meeting: DetectedMeeting): void {
    const settings = this.storage.getSettings();
    if (!settings.watcherEnabled) return;
    if (this.detector.isSuppressed(meeting.meetingKey)) return;
    if (this.stopPromise) {
      // Back-to-back meetings: wait for the previous recording to finish saving
      void this.stopPromise
        .catch(() => null)
        .then(() => {
          if (this.detector.getActiveMeeting()?.meetingKey === meeting.meetingKey) {
            this.onMeetingDetected(meeting);
          }
        });
      return;
    }
    if (this.activeRecording || this.startPromise) return; // already recording

    this.broadcastState();

    if (!settings.autoRecordCountdown) {
      return;
    }

    this.startCountdownAlert(meeting, settings.countdownSeconds || 5);
  }

  private onMeetingEnded(meeting: DetectedMeeting): void {
    // Cancel pending countdown if meeting already closed before 5s elapsed
    if (this.countdownState && this.countdownState.meetingKey === meeting.meetingKey) {
      this.dismissAlertImmediate();
    }

    // Automatically stop recording when the detected meeting ends!
    if (this.activeRecording && this.activeRecording.meetingKey === meeting.meetingKey) {
      void this.stopActiveRecording(false);
    }

    this.broadcastState();
  }

  // MARK: - 5-Second Top-Right Countdown Alert

  private startCountdownAlert(meeting: DetectedMeeting, totalSec: number): void {
    this.clearAlertTimers();
    this.countdownMeeting = meeting;

    const totalMs = Math.max(3, totalSec) * 1000;
    const deadline = Date.now() + totalMs;

    this.countdownState = {
      phase: 'countdown',
      meetingKey: meeting.meetingKey,
      source: meeting.source,
      title: meeting.title,
      meetingCode: meeting.meetingCode,
      totalSec,
      remainingMs: totalMs,
    };

    this.positionAlertTopRight();
    if (this.alertWindow && !this.alertWindow.isDestroyed()) {
      this.alertWindow.webContents.send('oatmeal:alert-state', this.countdownState);
      this.alertWindow.showInactive();
    }

    this.countdownInterval = setInterval(() => {
      if (!this.countdownState || this.countdownState.phase !== 'countdown') {
        this.clearAlertTimers();
        return;
      }
      const remaining = Math.max(0, deadline - Date.now());
      this.countdownState = { ...this.countdownState, remainingMs: remaining };
      if (this.alertWindow && !this.alertWindow.isDestroyed()) {
        this.alertWindow.webContents.send('oatmeal:alert-state', this.countdownState);
      }

      if (remaining <= 0) {
        this.clearAlertTimers();
        void this.commitCountdownToRecording();
      }
    }, 100);
  }

  private async commitCountdownToRecording(): Promise<void> {
    const meeting = this.countdownMeeting;
    if (!meeting) {
      this.dismissAlertImmediate();
      return;
    }

    const started = await this.startRecording(
      meeting.source,
      meeting.title,
      meeting.meetingKey,
      meeting.meetingCode,
      true,
      meeting.meetingUrl
    );

    if (!started) {
      if (this.countdownMeeting === meeting) this.dismissAlertImmediate();
      return;
    }
    if (started.meetingKey !== meeting.meetingKey) {
      if (this.countdownMeeting === meeting) this.dismissAlertImmediate();
      return;
    }
    // Cancelled, or the meeting ended, while the recorder was still starting
    if (this.countdownMeeting !== meeting) {
      await this.stopActiveRecording(false, true);
      return;
    }

    // Hold a calm 1.6s "Recording started" confirmation beat before gliding to the Menu Bar
    this.countdownState = {
      phase: 'started',
      meetingKey: meeting.meetingKey,
      source: meeting.source,
      title: meeting.title,
      meetingCode: meeting.meetingCode,
      totalSec: 5,
      remainingMs: 0,
    };
    if (this.alertWindow && !this.alertWindow.isDestroyed()) {
      this.alertWindow.webContents.send('oatmeal:alert-state', this.countdownState);
    }

    this.alertDismissTimer = setTimeout(() => {
      this.dismissAlertImmediate();
    }, 1600);
  }

  private cancelCountdownAlert(): void {
    if (this.countdownState) {
      this.detector.suppress(this.countdownState.meetingKey);
    }
    this.dismissAlertImmediate();
    this.broadcastState();
  }

  private dismissAlertImmediate(): void {
    this.clearAlertTimers();
    this.countdownState = null;
    this.countdownMeeting = null;
    if (this.alertWindow && !this.alertWindow.isDestroyed()) {
      this.alertWindow.webContents.send('oatmeal:alert-state', null);
      this.alertWindow.hide();
    }
  }

  private clearAlertTimers(): void {
    if (this.countdownInterval) {
      clearInterval(this.countdownInterval);
      this.countdownInterval = null;
    }
    if (this.alertDismissTimer) {
      clearTimeout(this.alertDismissTimer);
      this.alertDismissTimer = null;
    }
  }

  private triggerSimulatedMeeting(source: 'google-meet' | 'slack-huddle'): void {
    if (this.activeRecording || this.startPromise) return;
    const code = source === 'google-meet' ? 'abc-defg-hij' : undefined;
    const simulated: DetectedMeeting = {
      meetingKey: `sim:${source}:${Date.now()}`,
      source,
      title: source === 'google-meet' ? 'Weekly Design Sync' : 'Huddle · #product',
      meetingCode: code,
      meetingUrl: code ? `https://meet.google.com/${code}` : undefined,
      browser: source === 'google-meet' ? 'Google Chrome' : undefined,
      detectedAt: Date.now(),
    };
    this.startCountdownAlert(simulated, this.storage.getSettings().countdownSeconds || 5);
  }

  // MARK: - Recording Lifecycle

  private notifyUser(title: string, body: string): void {
    this.logDetector(`${title}: ${body}`);
    try {
      if (Notification.isSupported()) new Notification({ title, body }).show();
    } catch {
      // notifications are best effort
    }
  }

  private handleRecorderExit(): void {
    if (this.stopPromise || (!this.activeRecording && !this.startPromise)) return;
    this.notifyUser('Recording stopped', 'The audio recorder quit unexpectedly.');
    this.stopActiveRecording(false).catch((err) =>
      this.logDetector(`Could not save after recorder exit: ${String(err)}`)
    );
  }

  private recoverInterruptedRecordings(): void {
    try {
      const pending = this.storage.recoverInterruptedRecordings();
      this.broadcastState();
      if (pending > 0) setTimeout(() => this.recoverInterruptedRecordings(), 20_000).unref();
    } catch (err) {
      this.logDetector(`Recording recovery failed: ${String(err)}`);
    }
  }

  private async startRecording(
    ...args: Parameters<OatmealApp['launchRecording']>
  ): Promise<ActiveRecordingState | null> {
    if (this.startPromise) return this.startPromise;
    if (this.stopPromise) await this.stopPromise.catch(() => null);
    if (this.startPromise) return this.startPromise;
    if (this.isQuitting) return null;

    this.startPromise = this.launchRecording(...args);
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  private async launchRecording(
    source: MeetingSource,
    title: string,
    meetingKey?: string,
    meetingCode?: string,
    autoTriggered = false,
    meetingUrl?: string
  ): Promise<ActiveRecordingState | null> {
    // The previous recorder reports "stopped" slightly before its process exits
    for (let i = 0; i < 30 && !this.activeRecording && this.recorder.isRunning(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (this.activeRecording || this.recorder.isRunning()) {
      return this.activeRecording;
    }

    const id = crypto.randomUUID();
    const startedAt = Date.now();
    const cleanTitle = title.trim() || 'Untitled recording';
    let folderPath = '';
    if (!autoTriggered && this.countdownState) this.dismissAlertImmediate();

    try {
      folderPath = this.storage.createRecordingFolder(id, cleanTitle, startedAt);
      const startInfo = await this.recorder.start(folderPath, source === 'in-person');
      this.activeFolderPath = folderPath;
      this.activeRecording = {
        id,
        title: cleanTitle,
        source,
        meetingKey,
        meetingCode,
        startedAt,
        elapsedSec: 0,
        micActive: startInfo.micActive,
        systemActive: startInfo.systemActive,
        micDevice: startInfo.micDevice,
        autoTriggered,
      };
      this.activeRecordingRecord = {
        id,
        title: cleanTitle,
        source,
        meetingCode,
        meetingUrl,
        startedAt,
        endedAt: startedAt,
        durationSec: 0,
        folderPath,
        files: {},
        peaks: { all: [], system: [], mic: [] },
        micDevice: startInfo.micDevice,
      };

      // Saved up front so a crash mid-meeting still leaves a findable recording
      try {
        this.storage.saveRecording(this.activeRecordingRecord);
      } catch (err) {
        this.logDetector(`Could not save recording draft: ${String(err)}`);
      }

      this.recorderWatchdog = setInterval(() => {
        if (this.activeRecording && !this.recorder.isRunning()) this.handleRecorderExit();
      }, 2000);

      // If System Audio capture succeeded, mark systemAudio permission authorized
      if (startInfo.systemActive) {
        this.permissions.systemAudio = 'authorized';
      }

      this.updateTrayMenu();
      this.broadcastState();
      return this.activeRecording;
    } catch (err) {
      console.error('Failed to start recording:', err);
      this.notifyUser(
        'Recording could not start',
        err instanceof Error ? err.message : String(err)
      );
      try {
        if (folderPath && !folderHasAudio(folderPath)) {
          fs.rmSync(folderPath, { recursive: true, force: true });
        }
      } catch {
        // ignore cleanup error
      }
      return null;
    }
  }

  private async stopActiveRecording(
    fromAlertUndo: boolean,
    discardShort = fromAlertUndo
  ): Promise<RecordingRecord | null> {
    if (this.stopPromise) return this.stopPromise;
    if (this.startPromise) await this.startPromise.catch(() => null);
    if (this.stopPromise) return this.stopPromise;

    this.stopPromise = this.finishRecording(fromAlertUndo, discardShort);
    try {
      return await this.stopPromise;
    } catch (err) {
      this.notifyUser(
        'Recording could not be saved',
        err instanceof Error ? err.message : String(err)
      );
      return null;
    } finally {
      this.stopPromise = null;
      this.updateTrayMenu();
      this.broadcastState();
    }
  }

  private async finishRecording(
    fromAlertUndo: boolean,
    discardShort: boolean
  ): Promise<RecordingRecord | null> {
    if (!this.activeRecording || !this.activeFolderPath || !this.activeRecordingRecord) {
      return null;
    }

    const current = this.activeRecording;
    const folderPath = this.activeFolderPath;
    const draftRecord = this.activeRecordingRecord;

    if (fromAlertUndo && current.meetingKey) {
      this.detector.suppress(current.meetingKey);
      this.dismissAlertImmediate();
    }

    const stopRes = await this.recorder.stop();
    const endedAt = Date.now();
    // The recorder reports 0 when it has already exited
    const durationSec = stopRes.durationSec || current.elapsedSec;

    if (this.recorderWatchdog) {
      clearInterval(this.recorderWatchdog);
      this.recorderWatchdog = null;
    }
    this.activeRecording = null;
    this.activeFolderPath = null;
    this.activeRecordingRecord = null;

    // Only an explicit undo or cancel of a just-started recording may delete audio
    const shouldDiscard = discardShort && Math.max(durationSec, current.elapsedSec) < 6;

    // Trust the disk over the recorder's report: a killed recorder reports no files
    if (shouldDiscard || !folderHasAudio(folderPath)) {
      try {
        fs.rmSync(folderPath, { recursive: true, force: true });
      } catch {
        // ignore
      }
      this.updateTrayMenu();
      this.broadcastState();
      return null;
    }

    const mixedPath = path.join(folderPath, 'mixed.wav');
    const systemPath = path.join(folderPath, 'system.wav');
    const micPath = path.join(folderPath, 'mic.wav');
    const peaksPath = path.join(folderPath, 'peaks.json');

    const finalRecord: RecordingRecord = {
      ...draftRecord,
      title: current.title,
      endedAt,
      durationSec: Math.max(0.5, durationSec),
      files: {
        mixed: hasAudioData(mixedPath) ? mixedPath : undefined,
        system: hasAudioData(systemPath) ? systemPath : undefined,
        mic: hasAudioData(micPath) ? micPath : undefined,
        peaks: fs.existsSync(peaksPath) ? peaksPath : undefined,
      },
      peaks: this.storage.loadPeaks(folderPath),
    };

    this.storage.saveRecording(finalRecord);
    this.updateTrayMenu();
    this.broadcastState();

    // Auto-transcribe in the background when enabled
    if (!this.isQuitting && this.storage.getSettings().autoTranscribe) {
      void this.runTranscription(finalRecord.id);
    }

    return finalRecord;
  }

  private async runTranscription(recordingId: string): Promise<TranscriptData | null> {
    const running = this.activeTranscriptions.get(recordingId);
    if (running && running.status !== 'error') {
      return null;
    }
    const record = this.storage.findRecordingById(recordingId);
    if (!record) return null;

    const emit = (progress: TranscriptionProgress) => {
      if (progress.status === 'done') {
        this.activeTranscriptions.delete(recordingId);
      } else {
        this.activeTranscriptions.set(recordingId, progress);
      }
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        this.mainWindow.webContents.send('oatmeal:transcription-progress', progress);
      }
      this.broadcastState();
    };

    emit({
      recordingId,
      status: 'preparing',
      detail: this.transcribing ? 'Waiting for another transcription…' : 'Preparing audio stems…',
    });

    // One at a time: parallel local models exhaust memory
    const previous = this.transcriptionQueue;
    let release: () => void = () => undefined;
    this.transcriptionQueue = new Promise<void>((resolve) => (release = resolve));
    await previous;
    this.transcribing = true;

    try {
      const latest = this.storage.findRecordingById(recordingId);
      if (!latest) throw new Error('Recording no longer exists');
      const transcript = await this.transcriber.transcribeRecording(
        latest,
        this.storage.getSettings(),
        emit
      );
      this.storage.saveTranscript(recordingId, transcript);
      emit({
        recordingId,
        status: 'done',
        detail: `${transcript.segments.length} segments transcribed`,
      });

      // Automatically trigger the Notes Agent / Webhook once transcription finishes!
      if (transcript.segments.length > 0) {
        const latestSettings = this.storage.getSettings();
        if (latestSettings.autoGenerateNotes && latestSettings.notesAgentProvider !== 'off') {
          void this.autoGenerateNotes(recordingId);
        } else {
          this.notifyPassiveWebhook(recordingId);
        }
      }

      return transcript;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      emit({
        recordingId,
        status: 'error',
        error: message,
      });
      // Keep error visible briefly, clear from map on next manual retry
      return null;
    } finally {
      this.transcribing = false;
      release();
    }
  }

  /** Fires the webhook even when no notes agent runs. */
  private notifyPassiveWebhook(recordingId: string): void {
    const settings = this.storage.getSettings();
    if (!settings.notesWebhookUrl.trim()) return;
    const record = this.storage.findRecordingById(recordingId);
    if (!record) return;
    void this.notesGenerator
      .notifyWebhookIfConfigured(record, settings)
      .then((wh) => {
        if (!wh?.markdown) return;
        const latest = this.storage.findRecordingById(recordingId);
        if (!latest || latest.notes?.markdown.trim()) return;
        if (wh.title && isGenericTitle(latest.title)) {
          this.storage.renameRecording(recordingId, wh.title);
        }
        this.storage.saveNotes(recordingId, wh.markdown, 'Webhook');
        this.broadcastState();
      })
      .catch((e) => this.logDetector(`Webhook notify error: ${String(e)}`));
  }

  private usableNotesAgent(settings: AppSettings): 'codex' | 'claude' | 'webhook' | null {
    const available = getNotesAgentAvailability();
    const agent = resolveNotesAgent(settings.notesAgentProvider, available);
    if (agent === 'codex' && !available.codexAvailable) return null;
    if (agent === 'claude' && !available.claudeAvailable) return null;
    if (agent === 'webhook' && !settings.notesWebhookUrl.trim()) return null;
    return agent;
  }

  private async autoGenerateNotes(recordingId: string): Promise<void> {
    // Re-transcribing must not replace notes that already exist
    if (this.storage.findRecordingById(recordingId)?.notes?.markdown.trim()) return;
    if (!this.usableNotesAgent(this.storage.getSettings())) await this.refreshNotesAgents();

    const agent = this.usableNotesAgent(this.storage.getSettings());
    if (agent) {
      this.logDetector(`Auto-triggering notes agent (${agent}) for ${recordingId}`);
      await this.runNotesGeneration(recordingId);
      return;
    }
    // Not an error: the notes panel offers the options while notes are empty
    this.logDetector(`No usable notes agent for ${recordingId}`);
    this.notifyPassiveWebhook(recordingId);
  }

  private async runNotesGeneration(recordingId: string): Promise<RecordingRecord | null> {
    const running = this.activeNotesJobs.get(recordingId);
    if (running && running.status !== 'error') {
      return null;
    }
    const record = this.storage.findRecordingById(recordingId);
    if (!record) return null;

    const settings = this.storage.getSettings();
    const provider =
      settings.notesAgentProvider === 'auto'
        ? this.usableNotesAgent(settings)
        : settings.notesAgentProvider;
    const providerLabel =
      provider === 'codex'
        ? 'Codex'
        : provider === 'claude'
          ? 'Claude Code'
          : provider === 'webhook'
            ? 'Webhook'
            : 'Notes Agent';

    this.activeNotesJobs.set(recordingId, {
      recordingId,
      status: 'generating',
      detail: `Generating notes with ${providerLabel}…`,
    });
    this.broadcastState();

    try {
      const result = await this.notesGenerator.generate(record, settings);
      const latest = this.storage.findRecordingById(recordingId);
      if (result.title && latest && isGenericTitle(latest.title)) {
        this.storage.renameRecording(recordingId, result.title);
      }
      // Keep anything the user typed while the agent was running
      const typed =
        latest?.notes && latest.notes.updatedAt !== record.notes?.updatedAt
          ? latest.notes.markdown.trim()
          : '';
      const markdown = typed ? `${typed}\n\n---\n\n${result.markdown}` : result.markdown;
      const saved = this.storage.saveNotes(recordingId, markdown, result.generatedBy);
      this.activeNotesJobs.delete(recordingId);
      this.broadcastState();

      // If user also configured a companion Webhook URL alongside Codex/Claude, notify it too
      if (
        settings.notesAgentProvider !== 'webhook' &&
        settings.notesWebhookUrl.trim() &&
        saved
      ) {
        void this.notesGenerator
          .notifyWebhookIfConfigured(saved, settings)
          .catch((e) => this.logDetector(`Companion webhook error: ${String(e)}`));
      }

      return saved;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logDetector(`Notes generation error (${recordingId}): ${message}`);
      this.activeNotesJobs.set(recordingId, {
        recordingId,
        status: 'error',
        error: message,
      });
      this.broadcastState();
      return null;
    }
  }

  // MARK: - Setup

  private refreshNotesAgents(): Promise<void> {
    this.agentRefresh ??= refreshNotesAgentAvailability()
      .then(() => undefined)
      .catch((err) => this.logDetector(`CLI check failed: ${String(err)}`))
      .finally(() => {
        this.agentRefresh = null;
        this.lastAgentRefreshTs = Date.now();
        this.broadcastState();
      });
    return this.agentRefresh;
  }

  private prepareTranscription(): Promise<void> {
    if (this.preparePromise) return this.preparePromise;
    const run = this.setupRun;
    this.preparePromise = this.installTranscription(run).finally(() => {
      if (run === this.setupRun) this.preparePromise = null;
    });
    return this.preparePromise;
  }

  /** After an engine change, the old engine's install may finish but no longer reports here. */
  private resetTranscriptionSetup(): void {
    this.setupRun++;
    this.preparePromise = null;
    this.transcriptionSetup = { stage: 'idle' };
  }

  private async installTranscription(run: number): Promise<void> {
    let lastSentTs = 0;
    const update = (setup: TranscriptionSetup) => {
      if (run !== this.setupRun) return;
      const stageChanged = setup.stage !== this.transcriptionSetup.stage;
      this.transcriptionSetup = setup;
      // Each broadcast re-reads the recordings folder, so limit download progress
      if (!stageChanged && Date.now() - lastSentTs < 500) return;
      lastSentTs = Date.now();
      this.broadcastState();
    };
    try {
      const engine = this.storage.getSettings().transcriptionProvider;
      if (engine === 'sarvam') {
        update({ stage: 'ready' });
      } else if (engine === 'local-whisper') {
        if (!this.transcriber.getLocalModelStatus().whisperCliAvailable) {
          throw new Error(
            'Whisper needs the whisper-cli tool, which is not on this Mac. Choose Rumble or Sarvam in Settings instead.'
          );
        }
        update({ stage: 'downloading-model' });
        await this.transcriber.ensureLocalModel((progressPct, detail) =>
          update({ stage: 'downloading-model', progressPct, detail })
        );
        update({ stage: 'ready' });
      } else {
        await this.transcriber.prepare(update);
      }
    } catch (err) {
      // The UI reads the failure from the snapshot
      if (this.transcriptionSetup.stage !== 'error') {
        update({ stage: 'error', error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  private getNotesPrompt(id: string): string | null {
    const record = this.storage.findRecordingById(id);
    if (!record?.transcript?.segments.length) return null;
    return buildNotesPromptForCopy(record);
  }

  // MARK: - Permissions

  private async refreshPermissions(): Promise<PermissionsState> {
    if (fs.existsSync(this.helperPath)) {
      try {
        const { stdout } = await execFileAsync(this.helperPath, ['permissions'], {
          timeout: 4000,
        });
        const parsed = JSON.parse(stdout.trim());
        this.permissions.microphone = parsed.microphone || this.permissions.microphone;
        if (parsed.systemAudio === 'authorized') {
          this.permissions.systemAudio = 'authorized';
        }
        if (parsed.defaultInputDevice) {
          this.permissions.defaultInputDevice = parsed.defaultInputDevice;
        }
      } catch {
        // keep previous permissions
      }
    }
    this.broadcastState();
    return { ...this.permissions };
  }

  /** One macOS prompt at a time, even if several are requested together. */
  private requestPermission(
    kind: 'microphone' | 'systemAudio' | 'automation'
  ): Promise<PermissionsState> {
    const next = this.permissionQueue.then(() => this.askForPermission(kind));
    this.permissionQueue = next.catch(() => undefined);
    return next;
  }

  private async askForPermission(
    kind: 'microphone' | 'systemAudio' | 'automation'
  ): Promise<PermissionsState> {
    if (kind === 'microphone') {
      try {
        const { stdout } = await execFileAsync(
          this.helperPath,
          ['permissions', '--request-mic'],
          { timeout: 35000 }
        );
        const parsed = JSON.parse(stdout.trim());
        this.permissions.microphone = parsed.microphone || this.permissions.microphone;
        if (this.permissions.microphone === 'denied') {
          await shell.openExternal(
            'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
          );
        }
      } catch {
        await shell.openExternal(
          'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
        );
      }
    } else if (kind === 'systemAudio') {
      try {
        const { stdout } = await execFileAsync(
          this.helperPath,
          ['permissions', '--request-system'],
          { timeout: 10000 }
        );
        const parsed = JSON.parse(stdout.trim());
        if (parsed.systemAudio === 'authorized') {
          this.permissions.systemAudio = 'authorized';
        } else {
          await shell.openExternal(
            'x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture'
          );
        }
      } catch {
        await shell.openExternal(
          'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
        );
      }
    } else if (kind === 'automation') {
      resetBrowserDenials();
      const browsers = this.runningBrowsers.length
        ? this.runningBrowsers
        : ['com.google.Chrome', 'com.brave.Browser', 'com.apple.Safari'];
      const res = { automationChecked: false, automationDenied: false };
      for (const browser of browsers) {
        const one = await inspectBrowsersForMeet([browser], true);
        res.automationChecked ||= one.automationChecked;
        res.automationDenied ||= one.automationDenied;
      }
      if (res.automationChecked) {
        this.permissions.automation = 'authorized';
      } else if (res.automationDenied) {
        this.permissions.automation = 'denied';
        await shell.openExternal(
          'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation'
        );
      }
    }

    this.broadcastState();
    return { ...this.permissions };
  }

  // MARK: - State & IPC

  private buildStateSnapshot(): AppStateSnapshot {
    const settings = this.storage.getSettings();
    const needsPerm =
      this.permissions.microphone === 'denied' || this.permissions.systemAudio === 'denied';

    let watcherState: WatcherStatus['state'] = 'listening';
    if (this.activeRecording) watcherState = 'recording';
    else if (!settings.watcherEnabled) watcherState = 'paused';
    else if (needsPerm) watcherState = 'needs-permission';

    return {
      recordings: this.storage
        .listRecordings()
        .filter((r) => r.id !== this.activeRecordingRecord?.id),
      activeRecording: this.activeRecording ? { ...this.activeRecording } : null,
      watcher: {
        enabled: settings.watcherEnabled,
        autoRecord: settings.autoRecordCountdown,
        state: watcherState,
        activeDetection: this.detector.getActiveMeeting(),
        defaultInputDevice: this.permissions.defaultInputDevice,
      },
      permissions: { ...this.permissions },
      settings,
      localModel: this.transcriber.getLocalModelStatus(),
      notesAgents: getNotesAgentAvailability(),
      activeTranscriptions: Object.fromEntries(this.activeTranscriptions.entries()),
      activeNotesJobs: Object.fromEntries(this.activeNotesJobs.entries()),
      transcriptionSetup: this.transcriptionSetup,
    };
  }

  private broadcastState(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
    const snap = this.buildStateSnapshot();
    this.mainWindow.webContents.send('oatmeal:state', snap);
  }

  private registerIpcHandlers(): void {
    ipcMain.handle('oatmeal:get-state', () => this.buildStateSnapshot());

    ipcMain.handle('oatmeal:start-manual', (_e, title?: string, inPerson?: boolean) =>
      inPerson === true
        ? this.startRecording('in-person', title || 'In-person meeting')
        : this.startRecording('manual', title || 'Untitled recording')
    );

    ipcMain.handle('oatmeal:stop-recording', () => this.stopActiveRecording(false));

    ipcMain.handle('oatmeal:update-active-title', (_e, title: string) => {
      if (this.activeRecording) {
        this.activeRecording.title = title.trim() || 'Untitled recording';
        this.updateTrayMenu();
        this.broadcastState();
      }
    });

    ipcMain.handle('oatmeal:rename-recording', (_e, id: string, title: string) => {
      const updated = this.storage.renameRecording(id, title);
      this.broadcastState();
      return updated;
    });

    ipcMain.handle('oatmeal:rename-speaker', (_e, id: string, speaker: string, name: string) => {
      const updated = this.storage.renameSpeaker(id, String(speaker), String(name));
      this.broadcastState();
      return updated;
    });

    ipcMain.handle('oatmeal:delete-recording', async (_e, id: string) => {
      const target = this.storage.findRecordingById(id);
      if (!target) return false;
      try {
        await shell.trashItem(target.folderPath);
      } catch (err) {
        console.error('Could not move recording to Trash:', err);
        return false;
      }
      this.activeTranscriptions.delete(id);
      this.activeNotesJobs.delete(id);
      this.broadcastState();
      return true;
    });

    ipcMain.handle('oatmeal:reveal-in-finder', (_e, targetPath: string) => {
      if (isInsideAnyDir(this.storage.getRecordingDirs(), targetPath)) {
        shell.showItemInFolder(targetPath);
      }
    });

    ipcMain.handle('oatmeal:open-recordings-folder', () => {
      const dir = this.storage.getSettings().recordingsDir;
      fs.mkdirSync(dir, { recursive: true });
      void shell.openPath(dir);
    });

    ipcMain.handle('oatmeal:update-settings', (_e, rawPatch: Partial<AppSettings>) => {
      const patch = sanitizeSettingsPatch(rawPatch);
      const previousEngine = this.storage.getSettings().transcriptionProvider;
      const updated = this.storage.updateSettings(patch);
      if (updated.transcriptionProvider !== previousEngine) this.resetTranscriptionSetup();
      if (patch.watcherEnabled === false) {
        this.detector.reset();
        this.dismissAlertImmediate();
      }
      if (typeof patch.openAtLogin === 'boolean' || patch.setupCompleted) {
        this.applyLoginItemSetting(updated.openAtLogin);
      }
      this.updateTrayMenu();
      this.broadcastState();
      return updated;
    });

    ipcMain.handle('oatmeal:refresh-permissions', () => this.refreshPermissions());
    ipcMain.handle('oatmeal:request-permission', (_e, kind) => this.requestPermission(kind));
    ipcMain.handle('oatmeal:simulate-meeting', (_e, source) => {
      this.triggerSimulatedMeeting(source);
    });
    ipcMain.handle('oatmeal:transcribe-recording', (_e, id: string) => {
      return this.runTranscription(id);
    });
    ipcMain.handle('oatmeal:save-notes', (_e, id: string, markdown: string) => {
      const updated = this.storage.saveNotes(id, markdown);
      this.broadcastState();
      return updated;
    });
    ipcMain.handle('oatmeal:generate-notes', (_e, id: string) => {
      return this.runNotesGeneration(id);
    });

    ipcMain.handle('oatmeal:prepare-transcription', () => this.prepareTranscription());
    ipcMain.handle('oatmeal:refresh-setup', async () => {
      await Promise.all([this.refreshPermissions(), this.refreshNotesAgents()]);
    });
    ipcMain.handle('oatmeal:get-notes-prompt', (_e, id: string) => this.getNotesPrompt(id));

    // Alert window IPC
    ipcMain.handle('oatmeal:get-alert-state', () => this.countdownState);
    ipcMain.handle('oatmeal:cancel-countdown', () => this.cancelCountdownAlert());
    ipcMain.handle('oatmeal:start-countdown-now', () => {
      if (this.countdownState?.phase === 'countdown') {
        this.clearAlertTimers();
        void this.commitCountdownToRecording();
      }
    });
    ipcMain.handle('oatmeal:stop-from-alert', () => {
      void this.stopActiveRecording(true);
    });
  }

  public hasUnsavedRecording(): boolean {
    return Boolean(this.activeRecording || this.startPromise || this.stopPromise);
  }

  public async shutdown(): Promise<void> {
    this.isQuitting = true;
    this.clearAlertTimers();
    if (this.hasUnsavedRecording()) {
      await Promise.race([
        this.stopActiveRecording(false),
        new Promise((resolve) => setTimeout(resolve, 15_000)),
      ]);
    }
    if (this.watcherProc) {
      this.watcherProc.kill('SIGTERM');
      this.watcherProc = null;
    }
  }
}

const oatmealApp = new OatmealApp();

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    oatmealApp.showMainWindow();
  });

  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url).catch(() => undefined);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (url !== contents.getURL()) event.preventDefault();
    });
  });

  app
    .whenReady()
    .then(async () => {
      if (await offerMoveToApplications()) return;
      session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) =>
        callback(permission === 'clipboard-sanitized-write')
      );
      await oatmealApp.init();
    })
    .catch((err) => {
      console.error('Startup failed:', err);
      dialog.showErrorBox(
        'Oatmeal could not start',
        err instanceof Error ? err.message : String(err)
      );
      app.quit();
    });

  app.on('activate', () => {
    oatmealApp.showMainWindow();
  });

  // Hold the quit until the recording is finalized and saved
  let shutdownState: 'idle' | 'running' | 'done' = 'idle';
  app.on('before-quit', (e) => {
    if (shutdownState === 'done') return;
    if (shutdownState === 'running') {
      e.preventDefault();
      return;
    }
    // Only delay when needed, since preventing a quit also cancels a system logout
    if (!oatmealApp.hasUnsavedRecording()) {
      shutdownState = 'done';
      void oatmealApp.shutdown();
      return;
    }
    e.preventDefault();
    shutdownState = 'running';
    void oatmealApp
      .shutdown()
      .catch((err) => console.error('Shutdown failed:', err))
      .finally(() => {
        shutdownState = 'done';
        app.quit();
      });
  });
}
