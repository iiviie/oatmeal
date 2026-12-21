import { describe, expect, it } from 'vitest';
import { clampSeek, resamplePeaks, voiceRuns } from '../src/components/AudioPlayerCard';

describe('clampSeek', () => {
  it('keeps seeks inside the file', () => {
    expect(clampSeek(-5, 60)).toBe(0);
    expect(clampSeek(75, 60)).toBe(60);
    expect(clampSeek(12, 60)).toBe(12);
  });

  it('never returns NaN or Infinity', () => {
    expect(clampSeek(NaN, 60)).toBe(0);
    expect(clampSeek(Infinity, 60)).toBe(0);
    expect(clampSeek(12, NaN)).toBe(12);
    expect(clampSeek(12, Infinity)).toBe(12);
  });
});

describe('resamplePeaks', () => {
  it('keeps the loudest peak in each bucket', () => {
    expect(resamplePeaks([0.1, 0.9, 0.2, 0.3], 2)).toEqual([0.9, 0.3]);
  });

  it('handles missing, broken and out-of-range peaks', () => {
    expect(resamplePeaks([], 3)).toEqual([0.08, 0.08, 0.08]);
    expect(resamplePeaks([NaN, 2, -1], 3)).toEqual([0, 1, 0]);
  });
});

describe('voiceRuns', () => {
  const seg = (speaker: string, startSec: number, endSec: number) =>
    ({ id: `${startSec}`, speaker, startSec, endSec, text: '' }) as never;

  it('gives each bar to whoever speaks most, and leaves pauses empty', () => {
    const runs = voiceRuns([seg('you', 0, 24), seg('them', 24, 40), seg('you', 70, 100)], 100, 10);
    expect(runs).toEqual([
      ['you', 0, 2],
      ['them', 2, 2],
      ['you', 7, 3],
    ]);
  });

  it('survives broken times and an unknown length', () => {
    expect(voiceRuns([seg('you', NaN, 5), seg('you', 90, 500)], 100, 10)).toEqual([['you', 9, 1]]);
    expect(voiceRuns([seg('you', 0, 5)], NaN, 10)).toEqual([]);
  });
});
