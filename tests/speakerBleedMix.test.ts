import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, expect, it } from 'vitest';

const helper = path.join(__dirname, '..', 'native', 'bin', 'oatmeal-helper');
const RATE = 48000;
const SEC = 24;
const DELAY = Math.round(RATE * 0.09);
let dir: string;

function writeWav(file: string, x: Float32Array, channels: number) {
  const data = Buffer.alloc(x.length * 2 * channels);
  x.forEach((v, i) => {
    for (let c = 0; c < channels; c++) data.writeInt16LE(Math.round(v * 32767), (i * channels + c) * 2);
  });
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2 * channels, 28);
  h.writeUInt16LE(2 * channels, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
}

/** Noise bursts, half a second on and half a second off, before `until`. */
function bursts(seed: number, level: number, from: number, until: number) {
  const x = new Float32Array(RATE * SEC);
  let r = seed;
  for (let i = 0; i < x.length; i++) {
    r = (r * 1664525 + 1013904223) >>> 0;
    const t = i / RATE;
    if (t >= from && t < until && t % 1 < 0.5) x[i] = (r / 2 ** 31 - 1) * level;
  }
  return x;
}

/** What the mix adds on top of the call track, in RMS. */
function micPart(name: string, call: Float32Array, mic: Float32Array, from: number, to: number) {
  const folder = path.join(dir, name);
  fs.mkdirSync(folder);
  writeWav(path.join(folder, 'system.wav'), call, 2);
  writeWav(path.join(folder, 'mic.wav'), mic, 1);
  execFileSync(helper, ['mix', '--dir', folder], { stdio: 'pipe' });
  const wav = fs.readFileSync(path.join(folder, 'mixed.wav'));
  const start = wav.indexOf('data') + 8;
  let sum = 0;
  for (let i = from * RATE; i < to * RATE; i++) {
    sum += (Math.atanh(wav.readInt16LE(start + i * 4) / 32768) / 0.92 - call[i]) ** 2;
  }
  return Math.sqrt(sum / ((to - from) * RATE));
}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-mix-'));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

// The helper is a build product, so a fresh checkout has none yet
it.runIf(fs.existsSync(helper))('plays the call once when the mic also heard it', () => {
  const call = bursts(1, 0.3, 0, 16);
  const own = bursts(2, 0.1, 17, SEC);
  // The mic hears the call 90 ms before the call's own track, at half the level
  const mic = own.map((v, i) => v + (call[i + DELAY] ?? 0) * 0.5);

  const leak = 0.3 * 0.5 * Math.sqrt(1 / 6);
  expect(micPart('call', call, mic, 2, 15)).toBeLessThan(leak / 8);
  const voice = 0.1 * Math.sqrt(1 / 6);
  expect(micPart('voice', call, mic, 18, 23)).toBeGreaterThan(voice * 0.9);
}, 30_000);

it.runIf(fs.existsSync(helper))('leaves the mic alone when it did not hear the call', () => {
  const call = bursts(1, 0.3, 0, SEC);
  const own = bursts(2, 0.1, 0, SEC);
  const level = micPart('headphones', call, own, 1, 23);
  expect(level / (0.1 * Math.sqrt(1 / 6))).toBeCloseTo(1, 1);
}, 30_000);
