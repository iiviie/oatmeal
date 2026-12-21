import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  isInsideDir,
  parseByteRange,
  resolveMediaFile,
  sanitizeSettingsPatch,
} from '../electron/ipcGuards';

const mediaUrl = (p: string) => `oatmeal-media://audio?path=${encodeURIComponent(p)}`;

describe('resolveMediaFile', () => {
  let root: string;
  let dir: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-guards-'));
    dir = path.join(root, '100%25 calls');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'mixed.wav'), 'abcd');
    fs.writeFileSync(path.join(dir, 'meta.json'), '{}');
    fs.writeFileSync(path.join(root, 'secret.wav'), 'no');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('serves audio from folders with percent signs', () => {
    expect(resolveMediaFile(mediaUrl(path.join(dir, 'mixed.wav')), dir)).toMatchObject({
      size: 4,
      contentType: 'audio/wav',
    });
  });

  it('rejects traversal, symlink escapes, siblings and non-audio', () => {
    fs.symlinkSync(path.join(root, 'secret.wav'), path.join(dir, 'link.wav'));
    for (const p of [`${dir}/../secret.wav`, `${dir}/link.wav`, `${dir}/meta.json`, dir, '']) {
      expect(resolveMediaFile(mediaUrl(p), dir)).toBeNull();
    }
    expect(isInsideDir(dir, `${dir}-other/mixed.wav`)).toBe(false);
  });
});

describe('parseByteRange', () => {
  it('handles open, closed, suffix and out-of-bounds ranges', () => {
    expect(parseByteRange('bytes=0-', 100)).toEqual({ start: 0, end: 99 });
    expect(parseByteRange('bytes=10-500', 100)).toEqual({ start: 10, end: 99 });
    expect(parseByteRange('bytes=-20', 100)).toEqual({ start: 80, end: 99 });
    expect(parseByteRange('bytes=100-', 100)).toBe('unsatisfiable');
    expect(parseByteRange('bytes=9-2', 100)).toBeNull();
    expect(parseByteRange(null, 100)).toBeNull();
  });
});

describe('sanitizeSettingsPatch', () => {
  it('keeps valid values and drops the rest', () => {
    expect(
      sanitizeSettingsPatch({
        watcherEnabled: false,
        openAtLogin: 'yes',
        notesAgentProvider: 'rm',
        transcriptionLanguage: 'en',
        countdownSeconds: 1,
        recordingsDir: 'relative',
        nope: 1,
      })
    ).toEqual({ watcherEnabled: false, transcriptionLanguage: 'en', countdownSeconds: 3 });
    expect(sanitizeSettingsPatch(null)).toEqual({});
  });
});
