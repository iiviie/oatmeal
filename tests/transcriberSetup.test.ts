import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeSegmentRMS16kMono,
  convertTo16kMonoWav,
  describeSetupError,
  hasAudibleEnergy,
  rumbleBlocker,
  splitWav16kMono,
  TranscriberService,
  verifySha256,
} from '../electron/transcriber';
import type { TranscriptionSetup } from '../shared/types';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-setup-test-'));
  vi.stubEnv('HOME', dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 48 kHz stereo: one second of silence, then a tone at 0.25 amplitude. */
function writeStereoWav(file: string, seconds: number): void {
  const rate = 48000;
  const data = Buffer.alloc(rate * 4 * seconds);
  for (let f = rate; f < rate * seconds; f++) {
    const v = Math.round(8192 * Math.sin((2 * Math.PI * 440 * f) / rate));
    data.writeInt16LE(v, f * 4);
    data.writeInt16LE(v, f * 4 + 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(2, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 4, 28);
  h.writeUInt16LE(4, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
}

it.runIf(fs.existsSync('/usr/bin/afconvert'))(
  'converts without ffmpeg, keeping level, timing and length',
  async () => {
    const input = path.join(dir, 'in.wav');
    const out = path.join(dir, 'out.wav');
    writeStereoWav(input, 6);
    await convertTo16kMonoWav(null, input, out);

    expect(hasAudibleEnergy(out)).toBe(true);
    expect(computeSegmentRMS16kMono(out, 0, 0.95)).toBeLessThan(0.001);
    expect(computeSegmentRMS16kMono(out, 1.1, 5.9)).toBeCloseTo(0.25 / Math.SQRT2, 2);

    const chunks = splitWav16kMono(out, dir, 4);
    const audio = chunks.map((c) => fs.statSync(path.join(dir, c)).size - 44);
    expect(audio).toHaveLength(2);
    expect(audio[0]).toBe(4 * 32000);
    expect(Math.abs(audio[1] - 2 * 32000)).toBeLessThan(640);
  }
);

it.runIf(fs.existsSync('/usr/bin/afconvert'))('converts a mono recording without ffmpeg', async () => {
  const input = path.join(dir, 'mono.wav');
  const out = path.join(dir, 'mono-out.wav');
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + 32000, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(32000, 40);
  fs.writeFileSync(input, Buffer.concat([h, Buffer.alloc(32000)]));
  await convertTo16kMonoWav(null, input, out);
  expect(fs.statSync(out).size).toBeGreaterThan(32000);
});

it('deletes a download whose checksum does not match', async () => {
  const file = path.join(dir, 'f');
  fs.writeFileSync(file, 'hello');
  await verifySha256(file, crypto.createHash('sha256').update('hello').digest('hex'));
  expect(fs.existsSync(file)).toBe(true);
  await expect(verifySha256(file, 'bad')).rejects.toThrow(/checksum/);
  expect(fs.existsSync(file)).toBe(false);
});

it('pins the same uv version and checksum in the app and the setup script', () => {
  const read = (f: string) => fs.readFileSync(path.join(__dirname, '..', f), 'utf-8');
  const app = read('electron/transcriber.ts');
  const script = read('scripts/setup-rumble-env.sh');
  expect(script).toContain(app.match(/UV_SHA256 = '([0-9a-f]{64})'/)![1]);
  expect(script).toContain(`UV_VERSION="${app.match(/UV_VERSION = '([^']+)'/)![1]}"`);
});

it('explains unsupported Macs and common failures in plain words', () => {
  expect(rumbleBlocker('Intel(R) Core(TM) i7', 24)).toMatch(/Whisper or Sarvam/);
  expect(rumbleBlocker('Apple M1', 22)).toMatch(/macOS 14/);
  expect(rumbleBlocker('Apple M1', 24)).toBeNull();
  expect(describeSetupError(new Error('getaddrinfo ENOTFOUND github.com'))).toMatch(/internet/);
  expect(
    describeSetupError(new Error('error sending request: invalid peer certificate: UnknownIssuer'))
  ).toMatch(/network is blocking/);
  expect(describeSetupError(new Error('Protocol "http:" not supported'))).toMatch(/blocking/);
  expect(describeSetupError(new Error('No space left on device'))).toMatch(/disk space/);
});

describe.runIf(rumbleBlocker() === null)('prepare', () => {
  function fakeRuntime(script: string): void {
    const venv = path.join(dir, 'rumble-venv');
    const site = path.join(venv, 'lib', 'python3.12', 'site-packages');
    fs.mkdirSync(path.join(venv, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(site, 'mlx_audio'), { recursive: true });
    fs.writeFileSync(path.join(site, 'soundfile.py'), '');
    fs.writeFileSync(path.join(venv, 'bin', 'python'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }

  it('shares one install between callers and is instant afterwards', async () => {
    const snap = path.join(
      dir,
      '.cache/huggingface/hub/models--cagataydev--rumble-2-flash-mlx-8bit/snapshots/abc'
    );
    fakeRuntime(`echo run >> "${dir}/runs"; mkdir -p "${snap}"; touch "${snap}/model.safetensors"`);
    const service = new TranscriberService(dir);
    vi.spyOn(service as unknown as { getFreeDiskGB: () => number }, 'getFreeDiskGB').mockReturnValue(50);
    const a: TranscriptionSetup[] = [];
    const b: TranscriptionSetup[] = [];
    await Promise.all([service.prepare((s) => a.push(s)), service.prepare((s) => b.push(s))]);
    expect(a[0].stage).toBe('downloading-model');
    expect(a.at(-1)?.stage).toBe('ready');
    expect(b.at(-1)?.stage).toBe('ready');
    await service.prepare(() => {});
    expect(fs.readFileSync(path.join(dir, 'runs'), 'utf-8')).toBe('run\n');
  });

  it('reports low disk space before downloading, and can be retried', async () => {
    fakeRuntime('exit 1');
    const service = new TranscriberService(dir);
    const disk = vi.spyOn(service as unknown as { getFreeDiskGB: () => number }, 'getFreeDiskGB');
    disk.mockReturnValue(0.4);
    const seen: TranscriptionSetup[] = [];
    await expect(service.prepare((s) => seen.push(s))).rejects.toThrow(/free disk space/);
    expect(seen.at(-1)?.stage).toBe('error');
    disk.mockReturnValue(50);
    await expect(service.prepare(() => {})).rejects.toThrow(/Speech model download failed/);
  });
});
