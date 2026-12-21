/**
 * Days are local calendar dates written as YYYY-MM-DD and months as YYYY-MM, so they
 * compare as strings. Arithmetic runs on UTC dates, where every day has 24 hours.
 */
const DAY_MS = 86_400_000;
const pad = (n: number, width = 2) => String(n).padStart(width, '0');

const toUtc = (day: string): Date => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};

const fromUtc = (date: Date): string =>
  `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;

/** The local date a timestamp falls on. */
export function toDayKey(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const monthOf = (day: string): string => day.slice(0, 7);

export function addDays(day: string, count: number): string {
  return fromUtc(new Date(toUtc(day).getTime() + count * DAY_MS));
}

function daysInMonth(month: string): number {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** The same day in another month, or that month's last day when it is shorter. */
export function addMonths(day: string, count: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const month = fromUtc(new Date(Date.UTC(y, m - 1 + count, 1))).slice(0, 7);
  return `${month}-${pad(Math.min(d, daysInMonth(month)))}`;
}

export function clampDay(day: string, min: string, max: string): string {
  if (day > max) return max;
  return day < min ? min : day;
}

export function countByDay(recordings: Array<{ startedAt: number }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of recordings) {
    const day = toDayKey(r.startedAt);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return counts;
}

/** Weekday of a day, 0 = Sunday. */
export const weekdayOf = (day: string): number => toUtc(day).getUTCDay();

const SUNDAY_REGIONS = 'US CA MX BR AR CO PE VE IN JP KR TW HK IL ZA PH TH ID SG PK BD SA'.split(' ');
const SATURDAY_REGIONS = 'AE AF BH DZ EG IQ IR JO KW LY OM QA SD SY'.split(' ');

/** First weekday for a locale, 0 = Sunday. */
export function firstWeekday(locale: string): number {
  try {
    const loc = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const info = loc.getWeekInfo?.() ?? loc.weekInfo;
    if (info) return info.firstDay % 7;
    const region = loc.maximize().region ?? '';
    if (SUNDAY_REGIONS.includes(region)) return 0;
    return SATURDAY_REGIONS.includes(region) ? 6 : 1;
  } catch {
    return 1;
  }
}

/** The weeks of a month, with null where a cell belongs to the month before or after. */
export function monthGrid(month: string, firstDay: number): Array<Array<string | null>> {
  const lead = (weekdayOf(`${month}-01`) - firstDay + 7) % 7;
  const total = daysInMonth(month);
  const weeks: Array<Array<string | null>> = [];
  for (let start = 1 - lead; start <= total; start += 7) {
    weeks.push(
      Array.from({ length: 7 }, (_, i) =>
        start + i >= 1 && start + i <= total ? `${month}-${pad(start + i)}` : null
      )
    );
  }
  return weeks;
}

export function weekdayNames(locale: string, firstDay: number): Array<{ short: string; long: string }> {
  const name = (day: number, weekday: 'narrow' | 'long') =>
    // 4 January 1970 was a Sunday.
    new Date((3 + day) * DAY_MS).toLocaleDateString(locale, { weekday, timeZone: 'UTC' });
  return Array.from({ length: 7 }, (_, i) => {
    const day = (firstDay + i) % 7;
    return { short: name(day, 'narrow'), long: name(day, 'long') };
  });
}

export function formatMonth(month: string, locale: string): string {
  return toUtc(`${month}-01`).toLocaleDateString(locale, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Spoken label for a day: "20 December, 3 meetings". */
export function describeDay(day: string, count: number, locale: string): string {
  const date = toUtc(day).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
  return `${date}, ${count === 0 ? 'no meetings' : count === 1 ? '1 meeting' : `${count} meetings`}`;
}

/** List heading for a day: "Today", "Yesterday" or "Sun, Dec 20". */
export function formatDayHeading(day: string, today: string, locale: string): string {
  if (day === today) return 'Today';
  if (day === addDays(today, -1)) return 'Yesterday';
  return toUtc(day).toLocaleDateString(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' as const }),
    timeZone: 'UTC',
  });
}
