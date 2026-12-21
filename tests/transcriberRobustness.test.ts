import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanTranscriptText,
  hasAudibleEnergy,
  mergeDualStemTranscripts,
  postToSarvam,
  rumbleBlocker,
  splitAtPauses,
  TranscriberService,
} from '../electron/transcriber';
import type { AppSettings, RecordingRecord, SpeakerRole } from '../shared/types';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-stt-robust-'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

const seg = (speaker: SpeakerRole, startSec: number, endSec: number, text: string) => ({
  id: `${speaker}-${startSec}`,
  speaker,
  startSec,
  endSec,
  text,
});

describe('mic bleed dedupe', () => {
  it('keeps a long mic turn when the remote side only says a word it contains', () => {
    const long = 'okay so the plan is that we ship the new API on Monday morning';
    const merged = mergeDualStemTranscripts([seg('you', 0, 8, long)], [seg('them', 3, 3.5, 'Okay')]);
    expect(merged.map((s) => s.text)).toEqual([long, 'Okay']);
  });

  it('keeps a short reply whose word also appears in a long remote turn', () => {
    const merged = mergeDualStemTranscripts(
      [seg('you', 4, 4.5, 'Haan')],
      [seg('them', 0, 8, 'haan toh kal release karna hai na')]
    );
    expect(merged.some((s) => s.speaker === 'you')).toBe(true);
  });

  it('still drops partial and one-word bleed', () => {
    const merged = mergeDualStemTranscripts(
      [seg('you', 1, 3, 'kal release karna hai'), seg('you', 20.1, 20.6, 'yes')],
      [seg('them', 0, 8, 'haan toh kal release karna hai na team ke saath'), seg('them', 20, 20.5, 'Yes.')]
    );
    expect(merged.every((s) => s.speaker === 'them')).toBe(true);
  });
});

it('keeps speech between two bracketed noise tags', () => {
  expect(cleanTranscriptText('[music] hello team [music]')).toBe('[music] hello team [music]');
  expect(cleanTranscriptText('[music]')).toBe('');
});

it('hears a brief remark in a long, otherwise silent recording', () => {
  const rate = 16000;
  const data = Buffer.alloc(rate * 2 * 600);
  for (let i = rate * 2 * 301; i < rate * 2 * 302; i += 2) data.writeInt16LE(4000, i);
  const header = Buffer.alloc(44);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt16LE(16, 34);
  const wav = path.join(dir, 'long.wav');
  fs.writeFileSync(wav, Buffer.concat([header, data]));
  expect(hasAudibleEnergy(wav)).toBe(true);
});

it('does not treat a venv without its packages as ready', () => {
  const service = new TranscriberService(dir);
  const venv = path.join(dir, 'rumble-venv');
  fs.mkdirSync(path.join(venv, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(venv, 'bin', 'python'), '');
  expect(service.getLocalModelStatus().rumbleVenvReady).toBe(false);
  const site = path.join(venv, 'lib', 'python3.12', 'site-packages');
  fs.mkdirSync(path.join(site, 'mlx_audio'), { recursive: true });
  fs.writeFileSync(path.join(site, 'soundfile.py'), '');
  expect(service.getLocalModelStatus().rumbleVenvReady).toBe(true);
});

it(
  'fails instead of returning an empty transcript when the audio is gone',
  async () => {
    const recording = { id: 'r', files: { mic: path.join(dir, 'gone.wav') } } as RecordingRecord;
    await expect(
      new TranscriberService(dir).transcribeRecording(recording, {} as AppSettings, () => {})
    ).rejects.toThrow(/could not be found/);
  }
);

describe('Sarvam requests', () => {
  it('retries rate limits and network errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('slow down', { status: 429 }))
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ transcript: 'hi' })));
    vi.stubGlobal('fetch', fetchMock);
    await expect(postToSarvam(new FormData(), 'k', 1)).resolves.toEqual({ transcript: 'hi' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('fails at once with a clear message on a bad key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('no', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(postToSarvam(new FormData(), 'k', 1)).rejects.toThrow(/API key/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

it('splits a chunk at pauses, and keeps it whole when the timed words do not match', () => {
  const timing = { words: ['hello', 'team', 'bye'], start_time_seconds: [0, 0.5, 9], end_time_seconds: [0.4, 1, 9.5] };
  expect(splitAtPauses('Hello team, bye', timing, 25)).toEqual([
    { startSec: 0, endSec: 1, text: 'Hello team,' },
    { startSec: 9, endSec: 9.5, text: 'bye' },
  ]);
  expect(splitAtPauses('something else', timing, 25)).toEqual([
    { startSec: 0, endSec: 9.5, text: 'something else' },
  ]);
  expect(splitAtPauses('hi', null, 25)).toEqual([{ startSec: 0, endSec: 25, text: 'hi' }]);
});

it.runIf(rumbleBlocker() === null)(
  'reports why the local model process failed',
  async () => {
    vi.stubEnv('HOME', dir);
    const snap = path.join(
      dir,
      '.cache/huggingface/hub/models--cagataydev--rumble-2-flash-mlx-8bit/snapshots/abc'
    );
    fs.mkdirSync(snap, { recursive: true });
    fs.writeFileSync(path.join(snap, 'model.safetensors'), '');
    const venv = path.join(dir, 'rumble-venv');
    const site = path.join(venv, 'lib', 'python3.12', 'site-packages');
    fs.mkdirSync(path.join(venv, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(site, 'mlx_audio'), { recursive: true });
    fs.writeFileSync(path.join(site, 'soundfile.py'), '');
    fs.writeFileSync(path.join(venv, 'bin', 'python'), '#!/bin/sh\necho "out of memory" >&2\nexit 3\n', {
      mode: 0o755,
    });
    const data = Buffer.alloc(16000 * 2);
    for (let i = 0; i < data.length; i += 2) data.writeInt16LE(i % 8 ? 4000 : -4000, i);
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + data.length, 4);
    header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(16000, 24);
    header.writeUInt32LE(32000, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(data.length, 40);
    const mic = path.join(dir, 'mic.wav');
    fs.writeFileSync(mic, Buffer.concat([header, data]));
    await expect(
      new TranscriberService(dir).transcribeRecording(
        { id: 'r', files: { mic } } as RecordingRecord,
        { transcriptionProvider: 'local-rumble', transcriptionLanguage: 'hinglish' } as AppSettings,
        () => {}
      )
    ).rejects.toThrow(/exited \(3\): out of memory/);
  }
);
