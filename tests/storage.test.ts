import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalStorage } from '../electron/storage';
import { RecordingRecord } from '../shared/types';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('LocalStorage', () => {
  it('persists settings and manages recording records cleanly', () => {
    const userData = makeTempDir();
    const recDir = path.join(makeTempDir(), 'Oatmeal');
    const storage = new LocalStorage(userData);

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
});
