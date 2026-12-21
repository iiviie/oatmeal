import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inspectWav } from '../electron/storage';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-wav-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function wav(dataSize: number, audio: Buffer, tail = Buffer.alloc(0)): string {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + dataSize + tail.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(dataSize, 40);
  const p = path.join(dir, 'a.wav');
  fs.writeFileSync(p, Buffer.concat([h, audio, tail]));
  return p;
}

describe('WAV header repair', () => {
  it('leaves a finished file with a trailing chunk untouched', () => {
    const tail = Buffer.from('LIST\x04\x00\x00\x00INFO', 'latin1');
    const p = wav(32000, Buffer.alloc(32000, 1), tail);
    const before = fs.readFileSync(p);
    expect(inspectWav(p, true)).toBe(1);
    expect(fs.readFileSync(p).equals(before)).toBe(true);
  });

  it('still counts audio in a read-only file', () => {
    const p = wav(32000, Buffer.alloc(32000, 1));
    fs.chmodSync(p, 0o444);
    expect(inspectWav(p, true)).toBe(1);
  });

  it('still repairs zero and stale sizes', () => {
    for (const stale of [0, 32000]) {
      const p = wav(stale, Buffer.alloc(64000, 1));
      expect(inspectWav(p, true)).toBe(2);
      expect(fs.readFileSync(p).readUInt32LE(40)).toBe(64000);
    }
  });
});
