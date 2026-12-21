import { describe, expect, it } from 'vitest';
import { RecordingRecord } from '@shared/types';
import {
  filterRecordings,
  formatClock,
  formatDurationShort,
  formatSidebarTime,
  reconcileSelection,
} from '../src/utils/format';

const rec = (id: string, extra: Partial<RecordingRecord> = {}) =>
  ({ id, title: id, source: 'manual', ...extra }) as RecordingRecord;

describe('sidebar helpers', () => {
  it('searches title, notes and transcript, and needs every word', () => {
    const list = [
      rec('Weekly sync'),
      rec('b', { notes: { markdown: 'Budget approved', updatedAt: 0 } }),
      rec('c', { transcript: { segments: [{ text: 'ship the budget' }] } as never }),
    ];
    expect(filterRecordings(list, ' WEEKLY ').map((r) => r.id)).toEqual(['Weekly sync']);
    expect(filterRecordings(list, 'budget').map((r) => r.id)).toEqual(['b', 'c']);
    expect(filterRecordings(list, 'budget ship').map((r) => r.id)).toEqual(['c']);
    expect(filterRecordings(list, '  ')).toBe(list);
  });

  it('moves to the neighbour when the selected recording disappears', () => {
    expect(reconcileSelection('b', ['a', 'b', 'c'], ['a', 'c'])).toBe('c');
    expect(reconcileSelection('c', ['a', 'b', 'c'], ['a', 'b'])).toBe('b');
    expect(reconcileSelection('a', ['a'], [])).toBeNull();
    expect(reconcileSelection('live', ['a'], ['a'])).toBe('live');
  });

  it('handles broken durations and shows the year for older dates', () => {
    expect(formatDurationShort(NaN)).toBe('0s');
    expect(formatClock(Infinity)).toBe('00:00');
    expect(formatSidebarTime(new Date(2019, 4, 2).getTime())).toContain('2019');
  });
});
