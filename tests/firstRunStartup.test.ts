import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, AppStateSnapshot, RecordingRecord } from '../shared/types';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  windows: 0,
  requests: [] as string[],
  userData: '',
  home: '',
}));

vi.mock('electron', () => {
  class Win {
    webContents = { send: vi.fn() };
    constructor() {
      h.windows++;
    }
    isDestroyed = () => false;
    once = vi.fn();
    on = vi.fn();
    show = vi.fn();
    focus = vi.fn();
    loadFile = vi.fn();
    loadURL = vi.fn();
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setPosition = vi.fn();
    showInactive = vi.fn();
    hide = vi.fn();
  }
  const workArea = { x: 0, y: 0, width: 1000, height: 800 };
  return {
    app: {
      name: 'Oatmeal',
      getPath: () => h.userData,
      getVersion: () => '0.0.0',
      quit: vi.fn(),
      requestSingleInstanceLock: () => true,
      whenReady: () => Promise.resolve(),
      on: vi.fn(),
    },
    BrowserWindow: Win,
    Tray: class {
      setToolTip = vi.fn();
      setTitle = vi.fn();
      setImage = vi.fn();
      setContextMenu = vi.fn();
    },
    Notification: class {
      static isSupported = () => false;
    },
    dialog: { showErrorBox: vi.fn(), showMessageBox: vi.fn(async () => ({ response: 0 })) },
    ipcMain: { handle: (name: string, cb: () => unknown) => h.handlers.set(name, cb) },
    Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
    nativeTheme: {},
    net: { fetch: vi.fn(async () => Promise.reject(new Error('offline'))) },
    protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
    session: { defaultSession: { setPermissionRequestHandler: vi.fn() } },
    screen: {
      getPrimaryDisplay: () => ({ workArea }),
      getAllDisplays: () => [{ workArea }],
      getDisplayNearestPoint: () => ({ workArea }),
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    },
    shell: { openExternal: vi.fn(), openPath: vi.fn() },
    systemPreferences: { getMediaAccessStatus: () => 'not-determined' },
  };
});
vi.mock('../electron/trayIcon', () => ({ createTrayIcon: vi.fn() }));
// Nothing real may run or reach the network
vi.mock('https', async () => {
  const { EventEmitter } = await import('events');
  const get = (url: unknown) => {
    h.requests.push(String(url));
    const req = Object.assign(new EventEmitter(), { setTimeout: vi.fn(), destroy: vi.fn() });
    setImmediate(() => req.emit('error', new Error('getaddrinfo ENOTFOUND github.com')));
    return req;
  };
  return { default: { get }, get };
});
vi.mock('child_process', async (original) => {
  const { EventEmitter } = await import('events');
  const { PassThrough } = await import('stream');
  const missing = () => Object.assign(new Error('blocked by test'), { code: 'ENOENT' });
  return {
    ...(await original<typeof import('child_process')>()),
    spawn: () => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: vi.fn(),
        unref: vi.fn(),
      });
      setImmediate(() => child.emit('error', missing()));
      return child;
    },
    execFile: (...args: unknown[]) => {
      const cb = args.at(-1);
      if (typeof cb === 'function') setImmediate(() => cb(missing(), '', ''));
      return new EventEmitter();
    },
  };
});

const HIDDEN = /^\/(opt\/homebrew|usr\/local)\/|oatmeal-helper$/;
const eperm = () => Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
const real = { existsSync: fs.existsSync, accessSync: fs.accessSync, mkdirSync: fs.mkdirSync };
const env = { HOME: process.env.HOME, PATH: process.env.PATH };

let documentsDenied = false;

const call = <T>(name: string, ...args: unknown[]) => {
  const handler = h.handlers.get(`oatmeal:${name}`);
  if (!handler) throw new Error(`no handler for ${name}`);
  return Promise.resolve(handler({}, ...args)) as Promise<T>;
};

async function openApp() {
  // Never let a changed test runner point this at someone's real recordings
  if (os.homedir() !== h.home) throw new Error('HOME is not isolated');
  vi.resetModules();
  h.handlers.clear();
  h.windows = 0;
  await import('../electron/main');
  await vi.waitFor(() => expect(h.handlers.has('oatmeal:get-state')).toBe(true));
  return call<AppStateSnapshot>('get-state');
}

describe('first open on a clean Mac', () => {
  beforeEach(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-first-'));
    h.home = path.join(root, 'Zoë दिव्या');
    fs.mkdirSync(h.home);
    h.userData = path.join(h.home, 'Library', 'Application Support', 'oatmeal');
    process.env.HOME = h.home;
    process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
    documentsDenied = false;
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    vi.spyOn(fs, 'existsSync').mockImplementation(
      (p) => !HIDDEN.test(String(p)) && real.existsSync(p)
    );
    vi.spyOn(fs, 'accessSync').mockImplementation((p, mode) => {
      if (HIDDEN.test(String(p))) throw eperm();
      return real.accessSync(p, mode);
    });
    vi.spyOn(fs, 'mkdirSync').mockImplementation(((p: string, opts: object) => {
      if (documentsDenied && p.startsWith(path.join(h.home, 'Documents'))) throw eperm();
      return real.mkdirSync(p, opts);
    }) as typeof fs.mkdirSync);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    // Replacing process.env itself would stop later HOME changes reaching os.homedir()
    Object.assign(process.env, env);
    fs.rmSync(path.dirname(h.home), { recursive: true, force: true });
  });

  it('opens with nothing installed and asks for setup', async () => {
    const state = await openApp();
    expect(h.windows).toBeGreaterThan(0);
    expect(state.settings.setupCompleted).not.toBe(true);
    expect(state.settings.notesAgentProvider).toBe('auto');
    expect(state.notesAgents.codexAvailable).toBe(false);
    expect(state.notesAgents.claudeAvailable).toBe(false);
    expect(state.localModel.rumbleVenvReady).toBe(false);
    expect(state.settings.recordingsDir.startsWith(h.home)).toBe(true);
  });

  it('does not show setup again after it is finished', async () => {
    await openApp();
    await call<AppSettings>('update-settings', { setupCompleted: true });
    expect((await openApp()).settings.setupCompleted).toBe(true);
  });

  it('lets someone pick automatic notes again after choosing another tool', async () => {
    await openApp();
    await call<AppSettings>('update-settings', { notesAgentProvider: 'claude' });
    const settings = await call<AppSettings>('update-settings', { notesAgentProvider: 'auto' });
    expect(settings.notesAgentProvider).toBe('auto');
  });

  it('leaves an existing user alone', async () => {
    fs.mkdirSync(h.userData, { recursive: true });
    fs.writeFileSync(
      path.join(h.userData, 'settings.json'),
      JSON.stringify({ notesAgentProvider: 'codex', rumbleDefaultApplied: true })
    );
    const state = await openApp();
    expect(state.settings.setupCompleted).toBe(true);
    expect(state.settings.notesAgentProvider).toBe('codex');
  });

  it('still opens when macOS denies access to Documents', async () => {
    documentsDenied = true;
    const state = await openApp();
    expect(h.windows).toBeGreaterThan(0);
    expect(state.recordings).toEqual([]);
  });

  it('keeps showing meetings recorded before Documents access was granted', async () => {
    documentsDenied = true;
    const { settings } = await openApp();
    const folderPath = path.join(settings.recordingsDir, '2026-01-01_10-00-00_early_abcdef');
    fs.mkdirSync(folderPath, { recursive: true });
    fs.writeFileSync(path.join(folderPath, 'mic.wav'), Buffer.alloc(1000));
    fs.writeFileSync(
      path.join(folderPath, 'meta.json'),
      JSON.stringify({ id: 'early', title: 'Early', startedAt: 1, durationSec: 1, files: {} })
    );
    documentsDenied = false;
    expect((await openApp()).recordings.map((r) => r.id)).toContain('early');
  });

  it('does not install Rumble for someone who chose Whisper', async () => {
    await openApp();
    await call('update-settings', { transcriptionProvider: 'local-whisper' });
    h.requests.length = 0;
    await call('prepare-transcription');
    expect(h.requests).toEqual([]);
    const { transcriptionSetup } = await call<AppStateSnapshot>('get-state');
    // whisper-cli is missing here, so setup must say so instead of reporting another engine
    expect(transcriptionSetup?.stage).toBe('error');
    expect(transcriptionSetup?.error).toMatch(/whisper/i);
  });

  it('answers a transcription request with an error state, never a crash', async () => {
    const { settings } = await openApp();
    const folderPath = path.join(settings.recordingsDir, '2026-01-01_10-00-00_first_abcdef');
    fs.mkdirSync(folderPath, { recursive: true });
    // One second of a loud square wave, 16 kHz mono
    const wav = Buffer.alloc(44 + 32000);
    wav.write('RIFF', 0, 'latin1');
    wav.writeUInt32LE(36 + 32000, 4);
    wav.write('WAVEfmt ', 8, 'latin1');
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16000, 24);
    wav.writeUInt32LE(32000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36, 'latin1');
    wav.writeUInt32LE(32000, 40);
    for (let i = 0; i < 16000; i++) wav.writeInt16LE(i % 40 < 20 ? 9000 : -9000, 44 + i * 2);
    fs.writeFileSync(path.join(folderPath, 'mic.wav'), wav);
    const record: RecordingRecord = {
      id: 'first',
      title: 'First meeting',
      source: 'manual',
      startedAt: 1,
      endedAt: 1001,
      durationSec: 1,
      folderPath,
      files: {},
      peaks: { all: [], system: [], mic: [] },
    };
    fs.writeFileSync(path.join(folderPath, 'meta.json'), JSON.stringify(record));

    h.requests.length = 0;
    await call('transcribe-recording', 'first');
    const after = await call<AppStateSnapshot>('get-state');
    const job = after.activeTranscriptions.first;
    expect(job?.status).toBe('error');
    expect(job?.error).toBeTruthy();
    // Plain words with a next step: no terminal commands, traces or error codes
    expect(job?.error).not.toMatch(/brew |ENOENT|EPERM|Traceback|exited \(/);
    // The audio survives, so a later retry works
    expect(fs.existsSync(path.join(folderPath, 'mic.wav'))).toBe(true);
  });
});
