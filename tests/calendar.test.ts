import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Calendar } from '../src/components/Calendar';
import {
  addDays,
  addMonths,
  clampDay,
  countByDay,
  describeDay,
  firstWeekday,
  formatDayHeading,
  monthGrid,
  toDayKey,
  weekdayNames,
} from '../src/utils/calendar';

const zone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = 'America/New_York';
});
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

describe('day keys', () => {
  it('keeps a late-night meeting on its local day', () => {
    // 23:59 in New York is already the next day in UTC.
    expect(toDayKey(Date.UTC(2026, 11, 21, 4, 59))).toBe('2026-12-20');
    expect(toDayKey(Date.UTC(2026, 11, 21, 5, 0))).toBe('2026-12-21');
  });

  it('steps one day at a time across both clock changes', () => {
    expect(addDays('2026-03-07', 1)).toBe('2026-03-08');
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09');
    expect(addDays('2026-11-01', 1)).toBe('2026-11-02');
    expect(addDays('2026-11-02', -1)).toBe('2026-11-01');
    // The first and last minutes of the 23-hour day.
    expect(toDayKey(Date.UTC(2026, 2, 8, 5, 0))).toBe('2026-03-08');
    expect(toDayKey(Date.UTC(2026, 2, 9, 3, 59))).toBe('2026-03-08');
  });

  it('crosses years and shortens to the last day of a month', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addMonths('2027-01-15', -1)).toBe('2026-12-15');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
  });

  it('clamps to the range', () => {
    expect(clampDay('2027-01-02', '2026-11-01', '2026-12-22')).toBe('2026-12-22');
    expect(clampDay('2026-10-31', '2026-11-01', '2026-12-22')).toBe('2026-11-01');
  });

  it('counts meetings per local day', () => {
    const counts = countByDay([
      { startedAt: Date.UTC(2026, 11, 20, 15) },
      { startedAt: Date.UTC(2026, 11, 21, 4, 59) },
      { startedAt: Date.UTC(2026, 11, 21, 15) },
    ]);
    expect([...counts]).toEqual([['2026-12-20', 2], ['2026-12-21', 1]]);
  });
});

describe('locale', () => {
  it('starts the week where the locale does', () => {
    expect(firstWeekday('en-US')).toBe(0);
    expect(firstWeekday('en-GB')).toBe(1);
    expect(firstWeekday('ar-EG')).toBe(6);
    expect(firstWeekday('not a locale')).toBe(1);
    expect(weekdayNames('en-GB', 1).map((n) => n.long)[0]).toBe('Monday');
    expect(weekdayNames('en-US', 0).map((n) => n.short).join('')).toBe('SMTWTFS');
  });

  it('falls back to the region when week info is missing', () => {
    const proto = Intl.Locale.prototype as unknown as Record<string, unknown>;
    const saved = ['getWeekInfo', 'weekInfo'].map(
      (key) => [key, Object.getOwnPropertyDescriptor(proto, key)] as const
    );
    for (const [key, descriptor] of saved) if (descriptor) delete proto[key];
    try {
      expect(['en-US', 'en', 'de-DE', 'ar-EG'].map(firstWeekday)).toEqual([0, 0, 1, 6]);
    } finally {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(proto, key, descriptor);
      }
    }
  });

  it('words days for screen readers and headings', () => {
    expect(describeDay('2026-12-20', 3, 'en-GB')).toBe('20 December, 3 meetings');
    expect(describeDay('2026-12-20', 1, 'en-US')).toBe('December 20, 1 meeting');
    expect(describeDay('2026-12-20', 0, 'en-GB')).toBe('20 December, no meetings');
    expect(formatDayHeading('2026-12-22', '2026-12-22', 'en-US')).toBe('Today');
    expect(formatDayHeading('2026-12-31', '2027-01-01', 'en-US')).toBe('Yesterday');
    expect(formatDayHeading('2026-12-20', '2026-12-22', 'en-US')).toBe('Sun, Dec 20');
    expect(formatDayHeading('2025-12-20', '2026-12-22', 'en-US')).toContain('2025');
  });
});

describe('monthGrid', () => {
  it('lays out weeks from the chosen weekday', () => {
    // 1 December 2026 is a Tuesday.
    const sunday = monthGrid('2026-12', 0);
    expect(sunday[0].slice(0, 3)).toEqual([null, null, '2026-12-01']);
    expect(monthGrid('2026-12', 1)[0].slice(0, 2)).toEqual([null, '2026-12-01']);
    expect(sunday.flat().filter(Boolean)).toHaveLength(31);
    expect(sunday.every((w) => w.length === 7)).toBe(true);
    // February 2026 starts on a Sunday and fills four weeks exactly.
    expect(monthGrid('2026-02', 0)).toHaveLength(4);
  });
});

describe('Calendar', () => {
  it('marks today, the picked day and the busy days', () => {
    const now = Date.now();
    const day = toDayKey(now);
    const html = renderToStaticMarkup(
      createElement(Calendar, {
        recordings: Array.from({ length: 5 }, () => ({ startedAt: now })),
        selectedDay: day,
        currentRecordingDay: day,
        onSelectDay: () => undefined,
      })
    );
    expect(html).toContain('role="grid"');
    expect(html).toContain('5 meetings" aria-selected="true" aria-current="date"');
    expect(html.match(/<i>/g)).toHaveLength(3);
    expect(html.match(/tabindex="0"/gi)).toHaveLength(1);
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  });
});
