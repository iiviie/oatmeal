import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { ActiveRecordingState, RecordingRecord } from '@shared/types';
import {
  addDays,
  addMonths,
  clampDay,
  countByDay,
  describeDay,
  firstWeekday,
  formatDayHeading,
  formatMonth,
  monthGrid,
  monthOf,
  toDayKey,
  weekdayNames,
  weekdayOf,
} from '../utils/calendar';
import '../styles/calendar.css';

const userLocale = () => Intl.DateTimeFormat().resolvedOptions().locale;

interface CalendarProps {
  /** The meetings to mark; pass the search results so the dots follow the search. */
  recordings: Array<{ startedAt: number }>;
  selectedDay: string | null;
  /** Called with null when the picked day is clicked again. */
  onSelectDay: (day: string | null) => void;
  /** Day of the meeting that is open. */
  currentRecordingDay: string | null;
}

export const Calendar: React.FC<CalendarProps> = ({
  recordings,
  selectedDay,
  onSelectDay,
  currentRecordingDay,
}) => {
  const locale = userLocale();
  const firstDay = firstWeekday(locale);
  const today = toDayKey(Date.now());
  const counts = useMemo(() => countByDay(recordings), [recordings]);

  // The day the keyboard is on. Its month is the month on screen.
  const [cursorDay, setCursor] = useState(selectedDay ?? currentRecordingDay ?? today);
  const cursor = cursorDay > today ? today : cursorDay;
  const month = monthOf(cursor);
  const gridRef = useRef<HTMLDivElement>(null);
  const focusCursor = useRef(true);

  // A search can narrow the range, but never pulls the month on screen away.
  const oldest = [...counts.keys()].reduce((a, b) => (b < a ? b : a), cursor);
  const minDay = `${monthOf(oldest)}-01`;
  const canGoBack = month > monthOf(minDay);
  const canGoForward = month < monthOf(today);

  const followed = selectedDay ?? currentRecordingDay;
  useEffect(() => {
    if (followed) setCursor(followed);
  }, [followed]);

  useLayoutEffect(() => {
    if (!focusCursor.current) return;
    focusCursor.current = false;
    gridRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, [cursor]);

  const move = (to: string, focus = false) => {
    const next = clampDay(to, minDay, today);
    if (next === cursor) return;
    focusCursor.current = focus;
    setCursor(next);
  };

  const pick = (day: string) => {
    if (day === selectedDay) onSelectDay(null);
    else if (counts.has(day)) onSelectDay(day);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      pick(cursor);
      return;
    }
    const column = (weekdayOf(cursor) - firstDay + 7) % 7;
    const target = {
      ArrowLeft: () => addDays(cursor, -1),
      ArrowRight: () => addDays(cursor, 1),
      ArrowUp: () => addDays(cursor, -7),
      ArrowDown: () => addDays(cursor, 7),
      Home: () => addDays(cursor, -column),
      End: () => addDays(cursor, 6 - column),
      PageUp: () => addMonths(cursor, -1),
      PageDown: () => addMonths(cursor, 1),
    }[e.key];
    if (!target) return;
    e.preventDefault();
    move(target(), true);
  };

  const title = formatMonth(month, locale);

  return (
    <div className="calendar">
      <div className="calendar-head">
        <button
          type="button"
          className="calendar-month"
          title="Go to today"
          onClick={() => move(today)}
        >
          <span aria-live="polite">{title}</span>
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Previous month"
          disabled={!canGoBack}
          onClick={() => move(addMonths(cursor, -1))}
        >
          <ChevronLeft size={15} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Next month"
          disabled={!canGoForward}
          onClick={() => move(addMonths(cursor, 1))}
        >
          <ChevronRight size={15} strokeWidth={1.75} />
        </button>
      </div>

      <div ref={gridRef} role="grid" aria-label={title} onKeyDown={onKeyDown}>
        <div role="row" className="calendar-week">
          {weekdayNames(locale, firstDay).map((name) => (
            <span key={name.long} role="columnheader" aria-label={name.long} className="calendar-weekday">
              {name.short}
            </span>
          ))}
        </div>
        {monthGrid(month, firstDay).map((week, i) => (
          <div key={i} role="row" className="calendar-week">
            {week.map((day, j) => {
              if (!day) return <span key={j} role="gridcell" />;
              const count = counts.get(day) ?? 0;
              return (
                <button
                  key={day}
                  type="button"
                  role="gridcell"
                  className={`calendar-day tabular ${day === currentRecordingDay ? 'open' : ''}`}
                  tabIndex={day === cursor ? 0 : -1}
                  aria-label={describeDay(day, count, locale)}
                  aria-selected={day === selectedDay}
                  aria-current={day === today ? 'date' : undefined}
                  aria-disabled={(count === 0 && day !== selectedDay) || undefined}
                  onClick={() => pick(day)}
                >
                  {Number(day.slice(8))}
                  <span className="calendar-dots" aria-hidden="true">
                    {Array.from({ length: Math.min(count, 3) }, (_, n) => (
                      <i key={n} />
                    ))}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
};

export type DayFilter = ReturnType<typeof useDayFilter>;

/** Calendar state for a list of meetings: whether it is open, and the day the list is narrowed to. */
export function useDayFilter({
  recordings,
  selectedId,
  activeRecording,
  searching,
  settingsOpen,
  onSelect,
}: {
  recordings: RecordingRecord[];
  selectedId: string | null;
  activeRecording: ActiveRecordingState | null;
  searching: boolean;
  settingsOpen: boolean;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState<string | null>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  const shown = useMemo(
    () => (day ? recordings.filter((r) => toDayKey(r.startedAt) === day) : recordings),
    [recordings, day]
  );

  const current =
    activeRecording?.id === selectedId
      ? activeRecording
      : recordings.find((r) => r.id === selectedId);
  const currentDay = current ? toDayKey(current.startedAt) : null;

  const pick = (next: string | null) => {
    setDay(next);
    const latest = recordings
      .filter((r) => toDayKey(r.startedAt) === next)
      .reduce<RecordingRecord | null>((a, b) => (a && a.startedAt >= b.startedAt ? a : b), null);
    if (latest) onSelect(latest.id);
  };

  // Never leave the open meeting, or the last one, hidden behind the filter.
  useEffect(() => {
    if (day && currentDay && currentDay !== day) setDay(null);
  }, [selectedId]);
  const emptied = day !== null && !searching && shown.length === 0;
  useEffect(() => {
    if (emptied) setDay(null);
  }, [emptied]);

  useEffect(() => {
    if ((!day && !open) || settingsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const target = e.target as HTMLElement;
      if (target !== document.body && !target.closest('.sidebar')) return;
      if (day) {
        setDay(null);
      } else if (target.closest('.calendar')) {
        setOpen(false);
        toggleRef.current?.focus();
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [day, open, settingsOpen]);

  return {
    day,
    shown,
    heading: day && formatDayHeading(day, toDayKey(Date.now()), userLocale()),
    clear: () => setDay(null),
    setOpen,
    toggle: (
      <button
        ref={toggleRef}
        type="button"
        className={`icon-btn calendar-toggle ${day ? 'filtering' : ''}`}
        aria-label="Calendar"
        title="Calendar (⌘D)"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <CalendarDays size={15} strokeWidth={1.75} />
      </button>
    ),
    calendar: open && (
      <Calendar
        recordings={recordings}
        selectedDay={day}
        onSelectDay={pick}
        currentRecordingDay={currentDay}
      />
    ),
  };
}

export const DayHeading: React.FC<{ label: string; onClear: () => void }> = ({ label, onClear }) => (
  <div className="group-label day-heading">
    <span>{label}</span>
    <button type="button" aria-label="Show all days" title="Show all days" onClick={onClear}>
      <X size={13} strokeWidth={2} />
    </button>
  </div>
);
