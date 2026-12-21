import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildNotesPromptForCopy } from '../electron/notesGenerator';
import { LocalStorage } from '../electron/storage';
import { assignSpeakers, buildRoomTranscript, cutWav16kMono } from '../electron/transcriber';
import { speakerLabel } from '../shared/speakers';
import { RecordingRecord, SpeakerRole, TranscriptSegment } from '../shared/types';

const seg = (speaker: SpeakerRole, startSec: number, endSec: number, text: string): TranscriptSegment => ({
  id: `${startSec}`,
  speaker,
  startSec,
  endSec,
  text,
});

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-room-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function saveRoom(storage: LocalStorage, notes?: string): RecordingRecord {
  const record: RecordingRecord = {
    id: 'room',
    title: 'In-person meeting',
    source: 'in-person',
    startedAt: Date.now(),
    endedAt: Date.now(),
    durationSec: 60,
    folderPath: storage.createRecordingFolder('room', 'In-person meeting', Date.now()),
    files: {},
    peaks: { all: [], system: [], mic: [] },
  };
  storage.saveRecording(record);
  storage.saveTranscript('room', {
    segments: [seg('person-1', 0, 2, 'We ship on Friday.'), seg('person-2', 3, 4, 'I will write the notes.')],
    provider: 'local-rumble',
    language: 'en',
    modelLabel: 'test',
    createdAt: 1,
  });
  if (notes) storage.saveNotes('room', notes);
  return record;
}

const openStorage = () => {
  const storage = new LocalStorage(path.join(dir, 'data'));
  storage.updateSettings({ recordingsDir: path.join(dir, 'rec') });
  return storage;
};

describe('meeting in one room', () => {
  it('gives each segment the person who spoke most of it', () => {
    const turns = [
      { speaker: 'person-1' as const, startSec: 0, endSec: 5 },
      { speaker: 'person-2' as const, startSec: 5, endSec: 9 },
    ];
    const out = assignSpeakers(
      [seg('you', 1, 4, 'a'), seg('you', 4, 8, 'b'), seg('you', 9.5, 10, 'after everyone')],
      turns
    );
    expect(out.map((s) => s.speaker)).toEqual(['person-1', 'person-2', 'person-2']);
    expect(assignSpeakers([seg('you', 0, 1, 'a')], [])[0].speaker).toBe('person-1');
  });

  it('joins one person’s short turns but never two people', () => {
    const out = buildRoomTranscript([
      seg('person-2', 4, 5, 'No.'),
      seg('person-1', 0, 1, 'So'),
      seg('person-1', 1.5, 3, 'we agree?'),
    ]);
    expect(out.map((s) => [s.speaker, s.text])).toEqual([
      ['person-1', 'So we agree?'],
      ['person-2', 'No.'],
    ]);
  });

  it('cuts one turn out of the recording', () => {
    const input = path.join(dir, 'in.wav');
    const pcm = Buffer.alloc(16000 * 2 * 3);
    for (let i = 0; i < 16000 * 3; i++) pcm.writeInt16LE(Math.floor(i / 16000) + 1, i * 2);
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16);
    header.write('data', 36);
    header.writeUInt32LE(pcm.length, 40);
    fs.writeFileSync(input, Buffer.concat([header, pcm]));
    const out = path.join(dir, 'out.wav');
    cutWav16kMono(input, out, 1, 2);
    const cut = fs.readFileSync(out).subarray(44);
    expect(cut.length).toBe(32000);
    expect([cut.readInt16LE(0), cut.readInt16LE(31998)]).toEqual([2, 2]);
    // A turn that runs past the end keeps what there is
    cutWav16kMono(input, out, 2.5, 9);
    expect(fs.statSync(out).size).toBe(44 + 16000);
  });

  it('remembers names, uses them in notes, and can undo them', () => {
    const storage = openStorage();
    saveRoom(storage, '- [ ] **Person 1:** ship it\n- [ ] **Person 12:** other');
    storage.renameSpeaker('room', 'person-1', '  Asha $& ');
    const named = openStorage().findRecordingById('room')!;
    expect(speakerLabel('person-1', named.speakerNames)).toBe('Asha $&');
    expect(speakerLabel('person-2', named.speakerNames)).toBe('Person 2');
    expect(named.notes!.markdown).toBe('- [ ] **Asha $&:** ship it\n- [ ] **Person 12:** other');
    expect(buildNotesPromptForCopy(named)).toContain('Asha $&: We ship on Friday.');

    storage.renameSpeaker('room', 'person-1', '');
    expect(storage.findRecordingById('room')!.speakerNames).toEqual({});
    expect(storage.renameSpeaker('room', 'you', 'x')).toBeNull();
  });
});
