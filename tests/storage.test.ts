import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { NativeRecorder } from '../electron/recorder';
import { inspectWav, LocalStorage, slugify } from '../electron/storage';
import { RecordingRecord } from '../shared/types';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-test-'));
  tempDirs.push(dir);
  return dir;
}

// Points at a temp recordings folder up front so the real default is never touched.
function makeStorage(extra: Record<string, unknown> = {}) {
  const userData = makeTempDir();
  const recDir = path.join(makeTempDir(), 'Oatmeal');
  const settingsPath = path.join(userData, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ recordingsDir: recDir, ...extra }));
  return { storage: new LocalStorage(userData), userData, recDir, settingsPath };
}

// 16 kHz mono 16-bit, with the data size a killed writer leaves behind (0)
function staleWav(seconds: number): Buffer {
  const buf = Buffer.alloc(44 + seconds * 32000);
  buf.write('RIFF', 0, 'latin1');
  buf.write('WAVEfmt ', 8, 'latin1');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'latin1');
  return buf;
}

function age(folder: string): void {
  const old = new Date(Date.now() - 60_000);
  for (const name of fs.readdirSync(folder)) fs.utimesSync(path.join(folder, name), old, old);
}

function makeHelper(script: string): string {
  const file = path.join(makeTempDir(), 'helper.sh');
  fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return file;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('LocalStorage', () => {
  it('persists settings and manages recording records cleanly', () => {
    const { storage, recDir } = makeStorage();

    const updatedSettings = storage.updateSettings({
      recordingsDir: recDir,
      countdownSeconds: 5,
      watcherEnabled: true,
    });
    expect(updatedSettings.recordingsDir).toBe(recDir);

    const folder = storage.createRecordingFolder('abc12345', 'Weekly Sync', 1734230000000);
    // Write dummy audio file > 44 bytes (WAV header size)
    fs.writeFileSync(path.join(folder, 'mixed.wav'), Buffer.alloc(1024));
    fs.writeFileSync(
      path.join(folder, 'peaks.json'),
      JSON.stringify({ all: [0.2, 0.8], system: [0.1, 0.5], mic: [0.3, 0.6] })
    );

    const record: RecordingRecord = {
      id: 'abc12345',
      title: 'Weekly Sync',
      source: 'google-meet',
      meetingCode: 'abc-defg-hij',
      startedAt: 1734230000000,
      endedAt: 1734230600000,
      durationSec: 600,
      folderPath: folder,
      files: {},
      peaks: storage.loadPeaks(folder),
    };
    storage.saveRecording(record);

    const listed = storage.listRecordings();
    expect(listed).toHaveLength(1);
    expect(listed[0].title).toBe('Weekly Sync');
    expect(listed[0].files.mixed).toBe(path.join(folder, 'mixed.wav'));
    expect(listed[0].peaks.all).toEqual([0.2, 0.8]);

    const renamed = storage.renameRecording('abc12345', 'Q1 Roadmap Sync');
    expect(renamed?.title).toBe('Q1 Roadmap Sync');
    expect(storage.findRecordingById('abc12345')?.title).toBe('Q1 Roadmap Sync');

    const withNotes = storage.saveNotes(
      'abc12345',
      '## Summary\n- Shipped v1 [01:12]\n- [ ] Follow up with team',
      'Antigravity'
    );
    expect(withNotes?.notes?.markdown).toContain('Shipped v1 [01:12]');
    expect(fs.existsSync(path.join(folder, 'notes.md'))).toBe(true);
    expect(storage.findRecordingById('abc12345')?.notes?.markdown).toContain('Follow up');
  });

  it('recovers an interrupted recording on the next launch, but not a live one', () => {
    const { storage, userData } = makeStorage();
    const folder = storage.createRecordingFolder('crash123', 'Design / Review "Q1"', 1734230000000);
    fs.writeFileSync(path.join(folder, 'mic.wav'), staleWav(3));
    fs.writeFileSync(path.join(folder, 'mixed.wav'), staleWav(1));
    age(folder);
    expect(storage.listRecordings()).toHaveLength(0);

    const [recovered] = new LocalStorage(userData).listRecordings();
    expect(recovered).toMatchObject({ id: 'crash123', title: 'Design / Review "Q1"', durationSec: 3 });
    expect(recovered.files.mic).toBeTruthy();
    expect(recovered.files.mixed).toBeUndefined();
    expect(fs.readFileSync(path.join(folder, 'mic.wav')).readUInt32LE(40)).toBe(96000);
  });

  it('rebuilds corrupt metadata and ignores unrelated or empty folders', () => {
    const { storage, userData, recDir } = makeStorage();
    const folder = storage.createRecordingFolder('bad12345', 'Weekly Sync', 1734230000000);
    fs.writeFileSync(path.join(folder, 'system.wav'), staleWav(2));
    fs.writeFileSync(path.join(folder, 'meta.json'), '{"id": "bad');
    age(folder);
    const empty = storage.createRecordingFolder('empty123', 'Empty', 1734230000000);
    fs.writeFileSync(path.join(empty, 'mic.wav'), staleWav(0));
    age(empty);
    fs.mkdirSync(path.join(recDir, 'my own stuff'));

    const listed = new LocalStorage(userData).listRecordings();
    expect(listed.map((r) => r.title)).toEqual(['Weekly Sync']);
    expect(fs.existsSync(path.join(folder, 'meta.json.corrupt'))).toBe(true);
  });

  it('keeps valid settings when one is malformed', () => {
    const { storage, recDir } = makeStorage({ countdownSeconds: null, sarvamApiKey: 'k' });
    expect(storage.getSettings()).toMatchObject({
      recordingsDir: recDir,
      countdownSeconds: 5,
      sarvamApiKey: 'k',
      autoGenerateNotes: true,
    });
  });

  it('does not change settings when the new folder cannot be created', () => {
    const { storage, recDir, settingsPath } = makeStorage();
    expect(() => storage.updateSettings({ recordingsDir: path.join(settingsPath, 'nope') })).toThrow();
    expect(storage.getSettings().recordingsDir).toBe(recDir);
  });

  it('survives corrupt settings and an unavailable folder without forgetting them', () => {
    const { userData, settingsPath } = makeStorage();
    const realHome = process.env.HOME;
    process.env.HOME = makeTempDir();
    try {
      const fallback = path.join(process.env.HOME, 'Documents', 'Oatmeal');
      const unplugged = path.join(settingsPath, 'Drive');
      fs.writeFileSync(settingsPath, JSON.stringify({ recordingsDir: unplugged }));
      const offline = new LocalStorage(userData);
      expect(offline.getSettings().recordingsDir).toBe(fallback);
      offline.updateSettings({ countdownSeconds: 9 });
      expect(JSON.parse(fs.readFileSync(settingsPath, 'utf-8')).recordingsDir).toBe(unplugged);

      fs.writeFileSync(settingsPath, '{"sarvamApiKey": "k');
      expect(new LocalStorage(userData).getSettings().countdownSeconds).toBe(5);
      expect(fs.readFileSync(`${settingsPath}.corrupt`, 'utf-8')).toContain('sarvamApiKey');
    } finally {
      process.env.HOME = realHome;
    }
  });

  it('makes safe folder names', () => {
    expect(slugify('../../Résumé: review')).toBe('resume-review');
    expect(slugify('会议')).toBe('meeting');
  });
});

describe('NativeRecorder', () => {
  const started = `echo '{"type":"started","micActive":true}'`;

  it('reports saved audio when the helper dies mid-recording', async () => {
    const outDir = makeTempDir();
    fs.writeFileSync(path.join(outDir, 'mic.wav'), staleWav(2));
    const recorder = new NativeRecorder(makeHelper(`${started}; sleep 0.1; exit 1`));
    const died = new Promise((resolve) => recorder.once('unexpected-exit', resolve));
    await recorder.start(outDir);
    await died;
    expect(recorder.isRunning()).toBe(false);
    expect(await recorder.stop()).toMatchObject({ durationSec: 2, hasMic: true, hasMixed: false });
    expect(inspectWav(path.join(outDir, 'mic.wav'))).toBe(2);
  });

  it('returns the helper result and allows an immediate restart', async () => {
    const recorder = new NativeRecorder(
      makeHelper(`${started}; read x; echo '{"type":"stopped","durationSec":7,"hasMixed":true}'`)
    );
    await recorder.start(makeTempDir());
    expect(await recorder.stop()).toMatchObject({ durationSec: 7, hasMixed: true });
    await recorder.start(makeTempDir());
    await recorder.stop();
  });
});
