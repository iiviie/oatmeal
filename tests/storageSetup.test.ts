import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isInsideAnyDir, resolveMediaFile, sanitizeSettingsPatch } from '../electron/ipcGuards';
import { getDefaultSettings, LocalStorage } from '../electron/storage';

let root: string;
let userData: string;
let recordings: string;

const saveSettings = (extra: object) =>
  fs.writeFileSync(
    path.join(userData, 'settings.json'),
    JSON.stringify({ recordingsDir: recordings, ...extra })
  );

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-setup-'));
  userData = path.join(root, 'data');
  recordings = path.join(root, 'recordings');
  fs.mkdirSync(userData);
  fs.mkdirSync(recordings);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('first-run settings', () => {
  it('starts new installs on auto notes with setup open', () => {
    expect(getDefaultSettings()).toMatchObject({
      notesAgentProvider: 'auto',
      setupCompleted: false,
    });
  });

  it('treats earlier saved settings as set up and keeps their notes choice', () => {
    saveSettings({ notesAgentProvider: 'claude' });
    expect(new LocalStorage(userData).getSettings()).toMatchObject({
      notesAgentProvider: 'claude',
      setupCompleted: true,
    });
  });

  it('remembers unfinished setup after another setting is saved', () => {
    saveSettings({ setupCompleted: false });
    new LocalStorage(userData).updateSettings({ autoTranscribe: false });
    expect(new LocalStorage(userData).getSettings().setupCompleted).toBe(false);
  });

  it('ignores an unknown notes provider and accepts the new keys in patches', () => {
    saveSettings({ notesAgentProvider: 'bogus' });
    expect(new LocalStorage(userData).getSettings().notesAgentProvider).toBe('auto');
    expect(sanitizeSettingsPatch({ notesAgentProvider: 'auto', setupCompleted: true })).toEqual({
      notesAgentProvider: 'auto',
      setupCompleted: true,
    });
  });
});

describe('recordings made while the chosen folder was unavailable', () => {
  it('stay listed, playable and editable in place once the folder works again', () => {
    // A file where the folder should be makes it unusable, like a denied Documents
    const chosen = path.join(root, 'chosen');
    const home = process.env.HOME;
    process.env.HOME = path.join(root, 'blocked-home');
    fs.writeFileSync(process.env.HOME, '');
    fs.writeFileSync(chosen, '');
    saveSettings({ recordingsDir: chosen });
    let folder: string;
    try {
      const denied = new LocalStorage(userData);
      expect(denied.getUnavailableDir()).toBe(chosen);
      folder = denied.createRecordingFolder('fallback1', 'Sync', 1000);
      expect(folder.startsWith(path.join(userData, 'Recordings'))).toBe(true);
      fs.writeFileSync(path.join(folder, 'mic.wav'), Buffer.alloc(100));
      denied.saveRecording({
        id: 'fallback1',
        title: 'Sync',
        source: 'manual',
        startedAt: 1000,
        endedAt: 2000,
        durationSec: 1,
        folderPath: folder,
        files: {},
        peaks: { all: [], system: [], mic: [] },
      });
    } finally {
      process.env.HOME = home;
    }

    fs.rmSync(chosen);
    const storage = new LocalStorage(userData);
    expect(storage.getSettings().recordingsDir).toBe(chosen);
    expect(storage.getUnavailableDir()).toBeNull();
    storage.renameRecording('fallback1', 'Renamed');
    storage.saveNotes('fallback1', 'My notes');
    const [rec, ...rest] = storage.listRecordings();
    expect(rest).toEqual([]);
    expect(rec).toMatchObject({ title: 'Renamed', folderPath: folder });
    expect(rec.notes?.markdown).toBe('My notes');

    const dirs = storage.getRecordingDirs();
    const url = `oatmeal-media://audio?path=${encodeURIComponent(rec.files.mic!)}`;
    expect(resolveMediaFile(url, dirs)?.size).toBe(100);
    expect(isInsideAnyDir(dirs, folder)).toBe(true);
    expect(isInsideAnyDir(dirs, path.join(userData, 'settings.json'))).toBe(false);
  });
});

describe('recoverInterruptedRecordings', () => {
  it('repairs the WAV header and duration once nothing is writing the folder', () => {
    const folder = path.join(recordings, '2026-01-02_10-00-00_sync_abc123');
    const mic = path.join(folder, 'mic.wav');
    fs.mkdirSync(folder);
    // 2 s of 16 kHz mono PCM whose header still claims only 0.5 s
    const wav = Buffer.alloc(44 + 64_000);
    wav.write('RIFF', 0, 'latin1');
    wav.writeUInt32LE(36 + 16_000, 4);
    wav.write('WAVEfmt ', 8, 'latin1');
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16_000, 24);
    wav.writeUInt32LE(32_000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36, 'latin1');
    wav.writeUInt32LE(16_000, 40);
    fs.writeFileSync(mic, wav);
    const meta = path.join(folder, 'meta.json');
    fs.writeFileSync(
      meta,
      JSON.stringify({ id: 'a', title: 'Sync', source: 'manual', startedAt: 1000, endedAt: 1000, durationSec: 0 })
    );
    saveSettings({});
    const storage = new LocalStorage(userData);

    expect(storage.recoverInterruptedRecordings()).toBe(1);
    expect(fs.readFileSync(mic).readUInt32LE(40)).toBe(16_000);

    const old = new Date(Date.now() - 60_000);
    for (const file of [mic, meta]) fs.utimesSync(file, old, old);
    expect(storage.recoverInterruptedRecordings()).toBe(0);
    expect(fs.readFileSync(mic).readUInt32LE(40)).toBe(64_000);
    expect(storage.listRecordings()[0]).toMatchObject({ id: 'a', durationSec: 2, endedAt: 3000 });
  });
});
