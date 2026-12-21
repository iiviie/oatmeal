import { describe, expect, it } from 'vitest';
import { fitBounds } from '../electron/windowState';
import { RecordingRecord } from '@shared/types';
import { groupRecordingsByDate } from '../src/utils/format';
import { DEFAULT_LAYOUT, dragSize, parseLayout, snapPlayerHeight, stepTextSize } from '../src/utils/layout';

describe('remembered layout', () => {
  it('survives missing, damaged and out-of-range values', () => {
    expect(parseLayout(null)).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout('{oops')).toEqual(DEFAULT_LAYOUT);
    expect(
      parseLayout('{"sidebarWidth":9999,"playerHeight":"x","textSize":3,"sidebarHidden":1}')
    ).toEqual({ ...DEFAULT_LAYOUT, sidebarWidth: 420 });
    expect(parseLayout('{"playerHidden":true,"textSize":16,"look":"pink"}')).toMatchObject({
      playerHidden: true,
      textSize: 16,
      look: 'oat',
    });
  });

  it('stops at the edges while dragging and hides only when pulled well past them', () => {
    expect(dragSize(300, 212, 420)).toBe(300);
    expect(dragSize(180, 212, 420)).toBe(212);
    expect(dragSize(100, 212, 420)).toBeNull();
    expect(dragSize(900, 212, 420)).toBe(420);
  });

  it('never leaves the player between one row and two', () => {
    expect([60, 80, 100, 130].map(snapPlayerHeight)).toEqual([60, 72, 116, 130]);
  });

  it('steps the text size and returns to the default', () => {
    expect(stepTextSize(15, 1)).toBe(16);
    expect(stepTextSize(13, -1)).toBe(13);
    expect(stepTextSize(20, 1)).toBe(20);
    expect(stepTextSize(18, 0)).toBe(15);
  });
});

describe('remembered window', () => {
  const screens = [{ x: 0, y: 25, width: 1440, height: 875 }];
  it('reopens where it was, and falls back when that screen is gone', () => {
    const b = { x: 100, y: 80, width: 1100, height: 700 };
    expect(fitBounds(b, screens)).toEqual(b);
    expect(fitBounds({ ...b, x: 2000 }, screens)).toBeNull();
    expect(fitBounds({ ...b, y: 890 }, screens)).toBeNull();
    expect(fitBounds({ ...b, width: 3000 }, screens)?.width).toBe(1440);
    expect(fitBounds({ ...b, x: 1000, width: 1400 }, screens)?.x).toBe(40);
    expect(fitBounds({ x: 'a' }, screens)).toBeNull();
  });
});

describe('sidebar groups', () => {
  it('sorts newest first and splits older meetings by month', () => {
    const day = (n: number) => new Date(new Date().setHours(12, 0, 0, 0) - n * 86_400_000).getTime();
    const at = (id: string, startedAt: number) => ({ id, startedAt }) as RecordingRecord;
    const old = new Date(2019, 4, 2).getTime();
    const older = new Date(2019, 3, 2).getTime();
    const groups = groupRecordingsByDate([at('old', old), at('w', day(4)), at('older', older), at('y', day(1))]);
    expect(groups.map((g) => g.items[0].id)).toEqual(['y', 'w', 'old', 'older']);
    expect(groups.slice(0, 2).map((g) => g.label)).toEqual(['Yesterday', 'Last 7 days']);
    expect(groups[2].label).toContain('2019');
  });
});
