import { MeetingSource, RecordingRecord } from '@shared/types';

export function formatDurationShort(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  if (total < 60) return total < 1 ? '0s' : `${total}s`;
  const mins = Math.floor(total / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  return remM > 0 ? `${hrs}h ${remM}m` : `${hrs}h`;
}

export function formatDurationLong(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (hrs > 0) return `${hrs}h ${mins}m ${s}s`;
  if (mins > 0) return `${mins}m ${s}s`;
  return `${s}s`;
}

export function formatClock(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) return `${hrs}:${pad(mins)}:${pad(s)}`;
  return `${pad(mins)}:${pad(s)}`;
}

export function formatTimeOfDay(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatDateRange(startedAt: number, endedAt: number): string {
  const start = new Date(startedAt);
  const now = new Date();
  const dayLabel = isSameDay(start, now)
    ? 'Today'
    : isYesterday(start, now)
      ? 'Yesterday'
      : start.toLocaleDateString([], { month: 'short', day: 'numeric' });

  const startStr = formatTimeOfDay(startedAt);
  const endStr = formatTimeOfDay(endedAt);
  return `${dayLabel}, ${startStr} – ${endStr}`;
}

export function formatSidebarTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (isSameDay(d, now) || isYesterday(d, now)) {
    return formatTimeOfDay(ts);
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function isYesterday(date: Date, now: Date): boolean {
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  return isSameDay(date, y);
}

export type DateBucket = 'Today' | 'Yesterday' | 'Earlier';

export function groupRecordingsByDate(
  recordings: RecordingRecord[]
): Array<{ label: DateBucket; items: RecordingRecord[] }> {
  const now = new Date();
  const buckets: Record<DateBucket, RecordingRecord[]> = {
    Today: [],
    Yesterday: [],
    Earlier: [],
  };

  for (const r of recordings) {
    const d = new Date(r.startedAt);
    if (isSameDay(d, now)) buckets.Today.push(r);
    else if (isYesterday(d, now)) buckets.Yesterday.push(r);
    else buckets.Earlier.push(r);
  }

  return (['Today', 'Yesterday', 'Earlier'] as DateBucket[])
    .filter((label) => buckets[label].length > 0)
    .map((label) => ({ label, items: buckets[label] }));
}

export function getSourceLabel(source: MeetingSource, compact = false): string {
  switch (source) {
    case 'google-meet':
      return compact ? 'Meet' : 'Google Meet';
    case 'slack-huddle':
      return compact ? 'Huddle' : 'Slack Huddle';
    case 'manual':
      return 'Manual';
  }
}

export function buildMediaUrl(filePath?: string): string | null {
  if (!filePath) return null;
  return `oatmeal-media://audio?path=${encodeURIComponent(filePath)}`;
}
