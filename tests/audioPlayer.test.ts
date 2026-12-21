import { describe, expect, it } from 'vitest';
import { clampSeek, resamplePeaks } from '../src/components/AudioPlayerCard';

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
