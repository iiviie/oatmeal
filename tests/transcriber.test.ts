import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  cleanTranscriptText,
  hasAudibleEnergy,
  mergeDualStemTranscripts,
  parseWhisperJson,
} from '../electron/transcriber';
import { LocalStorage } from '../electron/storage';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-stt-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('transcriber utilities', () => {
  it('filters common Whisper silence hallucinations while keeping real Hinglish speech', () => {
    expect(cleanTranscriptText('[BLANK_AUDIO]')).toBe('');
    expect(cleanTranscriptText('(music)')).toBe('');
    expect(cleanTranscriptText('Thank you.')).toBe('');
    expect(cleanTranscriptText('Haan, kal subah deploy kar denge API ko.')).toBe(
      'Haan, kal subah deploy kar denge API ko.'
    );
  });

  it('merges mic (You) and system (Them) stems chronologically and coalesces close turns', () => {
    const merged = mergeDualStemTranscripts(
      [
        { id: 'm1', speaker: 'you', startSec: 1.0, endSec: 2.5, text: 'Hey, आवाज आ रही है?' },
        { id: 'm2', speaker: 'you', startSec: 3.0, endSec: 4.2, text: 'Can you hear me clearly?' },
        { id: 'm3', speaker: 'you', startSec: 10.0, endSec: 12.0, text: 'Great, let us start.' },
      ],
      [
        { id: 's1', speaker: 'them', startSec: 5.0, endSec: 8.5, text: 'Haan bilkul clear hai!' },
      ]
    );

    expect(merged).toHaveLength(3);
    expect(merged[0].speaker).toBe('you');
    expect(merged[0].text).toBe('Hey, आवाज आ रही है? Can you hear me clearly?');
    expect(merged[1].speaker).toBe('them');
    expect(merged[1].text).toBe('Haan bilkul clear hai!');
    expect(merged[2].speaker).toBe('you');
    expect(merged[2].text).toBe('Great, let us start.');
  });

  it('suppresses speaker-to-mic bleed duplicates when user is not wearing headphones', () => {
    const merged = mergeDualStemTranscripts(
      [
        // Remote audio faintly leaked into the laptop microphone at the exact same timestamp
        {
          id: 'm-bleed',
          speaker: 'you',
          startSec: 4.1,
          endSec: 7.0,
          text: 'Kal release schedule confirm kar lete hain',
        },
        {
          id: 'm-real',
          speaker: 'you',
          startSec: 7.5,
          endSec: 9.0,
          text: 'Sounds good, I will share the PR',
        },
      ],
      [
        {
          id: 's-orig',
          speaker: 'them',
          startSec: 4.0,
          endSec: 7.1,
          text: 'Kal release schedule confirm kar lete hain.',
        },
      ]
    );

    expect(merged).toHaveLength(2);
    expect(merged[0].speaker).toBe('them');
    expect(merged[1].speaker).toBe('you');
    expect(merged[1].text).toBe('Sounds good, I will share the PR');
  });

  it('parses whisper-cli JSON timestamps accurately', () => {
    const dir = makeTempDir();
    const jsonFile = path.join(dir, 'sample.json');
    fs.writeFileSync(
      jsonFile,
      JSON.stringify({
        transcription: [
          { offsets: { from: 1250, to: 3400 }, text: '  Hello टीम, ready?  ' },
          { offsets: { from: 4000, to: 5000 }, text: '[BLANK_AUDIO]' },
        ],
      })
    );

    const parsed = parseWhisperJson(jsonFile, 'you');
    expect(parsed).toHaveLength(1);
    expect(parsed[0].speaker).toBe('you');
    expect(parsed[0].startSec).toBe(1.25);
    expect(parsed[0].endSec).toBe(3.4);
    expect(parsed[0].text).toBe('Hello टीम, ready?');
  });

  it('detects silent vs audible WAV files accurately', () => {
    const dir = makeTempDir();
    const silentWav = path.join(dir, 'silent.wav');
    const loudWav = path.join(dir, 'loud.wav');

    // 8KB zeroed PCM buffer -> silent
    fs.writeFileSync(silentWav, Buffer.alloc(8192));

    // 8KB PCM buffer with signal amplitude -> audible
    const loud = Buffer.alloc(8192);
    for (let i = 44; i + 1 < loud.length; i += 2) {
      loud.writeInt16LE(4000, i);
    }
    fs.writeFileSync(loudWav, loud);

    expect(hasAudibleEnergy(silentWav)).toBe(false);
    expect(hasAudibleEnergy(loudWav)).toBe(true);
  });

  it('persists and reloads transcript.json via LocalStorage', () => {
    const userData = makeTempDir();
    const recDir = path.join(makeTempDir(), 'Oatmeal');
    const storage = new LocalStorage(userData);
    storage.updateSettings({ recordingsDir: recDir });

    const folder = storage.createRecordingFolder('rec-1', 'Hinglish Sync', Date.now());
    storage.saveRecording({
      id: 'rec-1',
      title: 'Hinglish Sync',
      source: 'google-meet',
      startedAt: Date.now() - 60000,
      endedAt: Date.now(),
      durationSec: 60,
      folderPath: folder,
      files: {},
      peaks: { all: [0.2], system: [0.2], mic: [0.2] },
    });

    storage.saveTranscript('rec-1', {
      segments: [
        { id: 't1', speaker: 'you', startSec: 0, endSec: 2, text: 'Namaste everyone' },
        { id: 't2', speaker: 'them', startSec: 2.5, endSec: 5, text: 'Hey, let us begin' },
      ],
      provider: 'local-whisper',
      language: 'hinglish',
      modelLabel: 'Whisper Large v3 Turbo (Local)',
      createdAt: Date.now(),
    });

    const reloaded = storage.findRecordingById('rec-1');
    expect(reloaded?.transcript?.segments).toHaveLength(2);
    expect(reloaded?.transcript?.segments[0].speaker).toBe('you');
    expect(reloaded?.transcript?.segments[1].speaker).toBe('them');
  });
});
