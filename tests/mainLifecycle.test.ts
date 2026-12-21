import fs from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  appEvents: new Map<string, (...args: unknown[]) => unknown>(),
  quit: vi.fn(),
  dir: '',
  running: false,
  starts: 0,
  stops: 0,
  outDir: '',
  recorder: null as null | { emit: (name: string) => boolean },
  watcher: null as null | { write: (line: string) => boolean },
  events: [] as unknown[],
  activeMeeting: null as unknown,
  agent: null as null | 'codex' | 'claude',
  generate: vi.fn(),
  ensureLocalModel: vi.fn(),
  prepare: null as null | ((onProgress: (s: unknown) => void) => Promise<void>),
}));

vi.mock('electron', () => {
  class Win {
    webContents = { send: vi.fn() };
    isDestroyed = () => false;
    once = vi.fn();
    on = vi.fn();
    loadFile = vi.fn();
    loadURL = vi.fn();
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setPosition = vi.fn();
    showInactive = vi.fn();
    hide = vi.fn();
  }
  class FakeTray {
    setToolTip = vi.fn();
    setTitle = vi.fn();
    setImage = vi.fn();
    setContextMenu = vi.fn();
  }
  const workArea = { x: 0, y: 0, width: 1000, height: 800 };
  return {
    app: {
      name: 'Oatmeal',
      getPath: () => h.dir,
      quit: h.quit,
      requestSingleInstanceLock: () => true,
      whenReady: () => Promise.resolve(),
      on: (name: string, cb: () => unknown) => h.appEvents.set(name, cb),
    },
    BrowserWindow: Win,
    Tray: FakeTray,
    Notification: class {
      static isSupported = () => false;
    },
    ipcMain: { handle: (name: string, cb: () => unknown) => h.handlers.set(name, cb) },
    Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
    nativeTheme: {},
    protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
    session: { defaultSession: { setPermissionRequestHandler: vi.fn() } },
    screen: {
      getPrimaryDisplay: () => ({ workArea }),
      getAllDisplays: () => [{ workArea }],
      getDisplayNearestPoint: () => ({ workArea }),
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    },
    shell: {},
  };
});
vi.mock('child_process', async (original) => ({
  ...(await original<typeof import('child_process')>()),
  spawn: () => {
    const stdout = new PassThrough();
    h.watcher = stdout;
    return { stdout, on: vi.fn(), kill: vi.fn() };
  },
  execFile: (...args: unknown[]) => (args.at(-1) as (e: Error) => void)(new Error('blocked')),
}));
vi.mock('../electron/meetingDetector', () => ({
  MeetingDetector: class {
    evaluate = () => h.events.splice(0);
    getActiveMeeting = () => h.activeMeeting;
    isSuppressed = () => false;
    suppress = vi.fn();
    reset = vi.fn();
  },
}));
vi.mock('../electron/transcriber', () => ({
  rumbleBlocker: () => null,
  TranscriberService: class {
    getLocalModelStatus = () => ({});
    ensureLocalModel = h.ensureLocalModel;
    prepare = async (onProgress: (s: unknown) => void) => {
      if (h.prepare) return h.prepare(onProgress);
      onProgress({ stage: 'installing-runtime' });
      throw new Error('No internet connection');
    };
    transcribeRecording = async () => ({
      segments: [{ id: '1', speaker: 'you', startSec: 0, endSec: 1, text: 'Hello there' }],
    });
  },
}));
vi.mock('../electron/notesGenerator', () => ({
  getNotesAgentAvailability: () => ({
    codexAvailable: h.agent === 'codex',
    claudeAvailable: h.agent === 'claude',
  }),
  refreshNotesAgentAvailability: async () => ({ codexAvailable: false, claudeAvailable: false }),
  resolveNotesAgent: () => h.agent,
  buildNotesPromptForCopy: () => 'PROMPT',
  isGenericTitle: () => false,
  NotesGeneratorService: class {
    generate = h.generate;
  },
}));
vi.mock('../electron/trayIcon', () => ({ createTrayIcon: vi.fn() }));
vi.mock('../electron/recorder', async () => {
  const { EventEmitter } = await import('events');
  return {
    NativeRecorder: class extends EventEmitter {
      constructor() {
        super();
        h.recorder = this;
      }
      isRunning = () => h.running;
      async start(outDir: string) {
        h.starts++;
        h.running = true;
        h.outDir = outDir;
        await new Promise((r) => setTimeout(r, 30));
        fs.writeFileSync(path.join(outDir, 'mic.wav'), Buffer.alloc(1000));
        return { micActive: true, systemActive: true, micDevice: 'Mic', outDir };
      }
      async stop() {
        h.stops++;
        await new Promise((r) => setTimeout(r, 30));
        h.running = false;
        // What a killed recorder reports: nothing captured, although mic.wav is on disk
        return { durationSec: 9, hasSystem: false, hasMic: false, hasMixed: false, outDir: '' };
      }
    },
  };
});

const call = <T>(name: string, ...args: unknown[]) =>
  h.handlers.get(`oatmeal:${name}`)!({}, ...args) as Promise<T>;

describe('recording lifecycle', () => {
  beforeAll(async () => {
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-main-'));
    fs.writeFileSync(
      path.join(h.dir, 'settings.json'),
      JSON.stringify({
        recordingsDir: path.join(h.dir, 'recordings'),
        autoTranscribe: false,
        autoGenerateNotes: false,
        watcherEnabled: true,
        rumbleDefaultApplied: true,
      })
    );
    const exists = fs.existsSync;
    vi.spyOn(fs, 'existsSync').mockImplementation((p) =>
      String(p).endsWith('oatmeal-helper') ? true : exists(p)
    );
    await import('../electron/main');
    await vi.waitFor(() => expect(h.handlers.has('oatmeal:stop-from-alert')).toBe(true));
    await vi.waitFor(() => expect(h.watcher).toBeTruthy());
  });
  afterAll(() => {
    vi.restoreAllMocks();
    fs.rmSync(h.dir, { recursive: true, force: true });
  });

  it('starts one recorder for a double start, and stop during start still saves it', async () => {
    const a = call<{ id: string }>('start-manual', 'Sync');
    const b = call<{ id: string }>('start-manual', 'Sync');
    const stop = call<{ id: string; files: { mic?: string } }>('stop-recording');
    const stopAgain = call('stop-recording');
    expect((await a).id).toBe((await b).id);
    const saved = await stop;
    await stopAgain;
    expect(h.starts).toBe(1);
    expect(h.stops).toBe(1);
    expect(saved.id).toBe((await a).id);
    expect(saved.files.mic).toBeTruthy();
    expect(fs.existsSync(path.join(h.outDir, 'meta.json'))).toBe(true);
  });

  it('keeps the audio when the recorder dies, without racing a normal stop', async () => {
    const stopsBefore = h.stops;
    const started = await call<{ id: string }>('start-manual', 'Helper crash');
    h.recorder!.emit('unexpected-exit');
    h.recorder!.emit('unexpected-exit');
    await call('stop-recording');
    h.recorder!.emit('unexpected-exit');
    expect(h.stops).toBe(stopsBefore + 1);
    const state = await call<{ activeRecording: unknown; recordings: { id: string }[] }>(
      'get-state'
    );
    expect(state.activeRecording).toBeNull();
    expect(state.recordings.some((r) => r.id === started.id)).toBe(true);
    expect(fs.existsSync(path.join(h.outDir, 'mic.wav'))).toBe(true);
  });

  it.each([true, false])(
    'offers a meeting found while the last one is saving only if it is still on (%s)',
    async (stillOn) => {
      const meeting = { meetingKey: `next-${stillOn}`, source: 'google-meet', title: 'Next' };
      await call('start-manual', 'First');
      const stop = call('stop-recording');
      h.activeMeeting = stillOn ? meeting : null;
      h.events.push({ type: 'meeting-started', meeting });
      h.watcher!.write(
        '{"type":"snapshot","runningMeetingApps":[],"audioProcesses":[],"anyInputRunning":false}\n'
      );
      await vi.waitFor(() => expect(h.events).toHaveLength(0), { interval: 2 });
      expect(await call('get-alert-state')).toBeNull();
      await stop;
      await new Promise((r) => setTimeout(r, 10));
      const alert = await call<{ meetingKey: string } | null>('get-alert-state');
      expect(alert?.meetingKey ?? null).toBe(stillOn ? meeting.meetingKey : null);
      await call('cancel-countdown');
      h.activeMeeting = null;
    }
  );

  it('leaves notes empty without an error when no assistant is installed', async () => {
    type Snapshot = {
      activeNotesJobs: Record<string, unknown>;
      recordings: { id: string; notes?: { markdown: string } }[];
    };
    await call('update-settings', { autoGenerateNotes: true, notesAgentProvider: 'auto' });
    const { id } = await call<{ id: string }>('start-manual', 'Notes');
    await call('stop-recording');
    expect(await call('get-notes-prompt', id)).toBeNull();

    await call('transcribe-recording', id);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.generate).not.toHaveBeenCalled();
    expect((await call<Snapshot>('get-state')).activeNotesJobs).toEqual({});
    expect(await call('get-notes-prompt', id)).toBe('PROMPT');

    h.agent = 'claude';
    h.generate.mockResolvedValue({ markdown: 'Summary', generatedBy: 'Claude Code' });
    await call('transcribe-recording', id);
    await vi.waitFor(async () => {
      const state = await call<Snapshot>('get-state');
      expect(state.recordings.find((r) => r.id === id)?.notes?.markdown).toBe('Summary');
    });
    expect(h.generate.mock.calls[0][1].notesAgentProvider).toBe('auto');
  });

  it('reports a failed transcription install in the snapshot instead of rejecting', async () => {
    await call('prepare-transcription');
    await call('refresh-setup');
    const state = await call<{ transcriptionSetup: unknown }>('get-state');
    expect(state.transcriptionSetup).toEqual({ stage: 'error', error: 'No internet connection' });
  });

  it('forgets an install when the engine changes, and checks for whisper-cli first', async () => {
    const setup = async () =>
      (await call<{ transcriptionSetup: { stage: string; error?: string } }>('get-state'))
        .transcriptionSetup;
    let report: (s: unknown) => void = () => undefined;
    let finish: () => void = () => undefined;
    h.prepare = (onProgress) => {
      report = onProgress;
      onProgress({ stage: 'downloading-model', progressPct: 10 });
      return new Promise((resolve) => (finish = resolve));
    };
    const oldInstall = call('prepare-transcription');
    expect((await setup()).stage).toBe('downloading-model');

    await call('update-settings', { transcriptionProvider: 'local-whisper' });
    expect(await setup()).toEqual({ stage: 'idle' });
    report({ stage: 'ready' });
    expect(await setup()).toEqual({ stage: 'idle' });

    await call('prepare-transcription');
    expect(h.ensureLocalModel).not.toHaveBeenCalled();
    expect(await setup()).toMatchObject({
      stage: 'error',
      error: expect.stringMatching(/whisper-cli.*Rumble or Sarvam/),
    });
    finish();
    await oldInstall;
    expect((await setup()).stage).toBe('error');

    await call('update-settings', { transcriptionProvider: 'local-rumble' });
    expect(await setup()).toEqual({ stage: 'idle' });
    h.prepare = null;
  });

  it('spots a mounted DMG or translocated copy, but not an app on an external drive', async () => {
    const { isTemporaryAppLocation } = await import('../electron/main');
    const inApp = 'Oatmeal.app/Contents/MacOS/Oatmeal';
    expect(isTemporaryAppLocation(`/Volumes/Oatmeal/${inApp}`, false)).toBe(true);
    expect(isTemporaryAppLocation(`/private/var/x/AppTranslocation/y/d/${inApp}`, false)).toBe(true);
    expect(isTemporaryAppLocation(`/Volumes/External/${inApp}`, true)).toBe(false);
    expect(isTemporaryAppLocation(`/Applications/${inApp}`, false)).toBe(false);
  });

  it('writes a hidden draft while recording and holds the quit until it is saved', async () => {
    const started = await call<{ id: string }>('start-manual', 'Quit test');
    const meta = path.join(h.outDir, 'meta.json');
    expect(JSON.parse(fs.readFileSync(meta, 'utf-8')).durationSec).toBe(0);
    const state = await call<{ recordings: { id: string }[] }>('get-state');
    expect(state.recordings.some((r) => r.id === started.id)).toBe(false);

    const preventDefault = vi.fn();
    h.appEvents.get('before-quit')!({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(h.quit).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(h.quit).toHaveBeenCalled());
    expect(JSON.parse(fs.readFileSync(meta, 'utf-8')).durationSec).toBe(9);
  });
});
