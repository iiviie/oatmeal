import React, { useEffect, useMemo, useState } from 'react';
import { Settings } from 'lucide-react';
import { ActiveRecordingState, RecordingRecord, WatcherStatus } from '@shared/types';
import { DayHeading, type DayFilter } from './Calendar';
import { RecordButton } from './RecordButton';
import {
  formatClock,
  formatDurationShort,
  formatSidebarTime,
  formatTimeOfDay,
  getSourceLabel,
  groupRecordingsByDate,
} from '../utils/format';

const RecordingRow = React.memo<{
  rec: RecordingRecord;
  selected: boolean;
  dayKey: string;
  timeOnly: boolean;
  onSelect: (id: string) => void;
}>(
  ({ rec, selected, timeOnly, onSelect }) => (
    <button
      type="button"
      className={`meeting-row ${selected ? 'selected' : ''}`}
      aria-current={selected || undefined}
      title={`${getSourceLabel(rec.source)} · ${formatDurationShort(rec.durationSec)}`}
      onClick={() => onSelect(rec.id)}
    >
      <span className="meeting-row-title">{rec.title || 'Untitled meeting'}</span>
      <span className="meeting-row-time tabular">
        {timeOnly ? formatTimeOfDay(rec.startedAt) : formatSidebarTime(rec.startedAt)}
      </span>
    </button>
  ),
  // Every state broadcast delivers fresh copies, so compare what the row shows.
  (a, b) =>
    a.rec.id === b.rec.id &&
    a.rec.title === b.rec.title &&
    a.rec.source === b.rec.source &&
    a.rec.startedAt === b.rec.startedAt &&
    a.rec.durationSec === b.rec.durationSec &&
    a.selected === b.selected &&
    a.dayKey === b.dayKey &&
    a.timeOnly === b.timeOnly &&
    a.onSelect === b.onSelect
);

interface SidebarProps {
  query: string;
  onQueryChange: (query: string) => void;
  showSearch: boolean;
  recordings: RecordingRecord[];
  days: DayFilter;
  activeRecording: ActiveRecordingState | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onToggleRecord: (inPerson?: boolean) => void;
  canRecordRoom?: boolean;
  watcher: WatcherStatus;
  settingsOpen: boolean;
  onToggleSettings: () => void;
  hidden?: boolean;
  /** The drag edge */
  resizer?: React.ReactNode;
}

export const Sidebar: React.FC<SidebarProps> = ({
  recordings,
  days,
  activeRecording,
  selectedId,
  onSelect,
  onToggleRecord,
  canRecordRoom = false,
  watcher,
  settingsOpen,
  onToggleSettings,
  query,
  onQueryChange,
  showSearch,
  hidden = false,
  resizer,
}) => {
  // Re-render after midnight so "Today" does not go stale in an idle window.
  const [dayKey, setDayKey] = useState(() => new Date().toDateString());
  useEffect(() => {
    const timer = setInterval(() => setDayKey(new Date().toDateString()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    document.querySelector('.sidebar-list .meeting-row.selected')?.scrollIntoView?.({
      block: 'nearest',
    });
  }, [selectedId, days.day]);

  const groups = useMemo(
    () =>
      days.heading
        ? [{ label: days.heading, items: days.shown }]
        : groupRecordingsByDate(recordings),
    [recordings, dayKey, days.heading, days.shown]
  );
  const hasTodayGroup = groups.some((g) => g.label === 'Today');

  const status =
    watcher.state === 'needs-permission'
      ? { label: 'Needs permission', attention: true }
      : watcher.state === 'paused'
        ? { label: 'Detection off', attention: false }
        : null;

  const liveRow = activeRecording && (
    <button
      type="button"
      className={`meeting-row ${selectedId === activeRecording.id ? 'selected' : ''}`}
      onClick={() => onSelect(activeRecording.id)}
    >
      <span className="record-dot pulsing" />
      <span className="meeting-row-title">{activeRecording.title || 'Untitled recording'}</span>
      <span className="meeting-row-time tabular">{formatClock(activeRecording.elapsedSec)}</span>
    </button>
  );

  return (
    <aside className="sidebar" inert={hidden}>
      {resizer}
      <div className="sidebar-top">
        <RecordButton
          recording={Boolean(activeRecording)}
          canRecordRoom={canRecordRoom}
          anchorClassName="record-menu-anchor"
          onToggleRecord={onToggleRecord}
        />
      </div>

      {showSearch && (
        <div className="sidebar-search">
          <input
            id="recording-search"
            className="field"
            type="search"
            value={query}
            placeholder="Search"
            aria-label="Search titles, notes and transcripts"
            title="Search titles, notes and transcripts (⌘F)"
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                if (query) onQueryChange('');
                else e.currentTarget.blur();
              }
            }}
          />
          {days.toggle}
        </div>
      )}
      {showSearch && days.calendar}

      <div className="sidebar-list">
        {activeRecording && !hasTodayGroup && (
          <>
            <div className="group-label">Today</div>
            {liveRow}
          </>
        )}

        {groups.map((group) => (
              <React.Fragment key={group.label}>
                {days.day ? (
                  <DayHeading label={group.label} onClear={days.clear} />
                ) : (
                  <div className="group-label">{group.label}</div>
                )}

                {group.label === 'Today' && liveRow}
                {group.items.map((rec) => (
                  <RecordingRow
                    key={rec.id}
                    rec={rec}
                    selected={selectedId === rec.id}
                    dayKey={dayKey}
                    timeOnly={days.day !== null}
                    onSelect={onSelect}
                  />
                ))}
              </React.Fragment>
            ))}
        {days.shown.length === 0 && (showSearch || !activeRecording) && (
          <div className={showSearch ? 'group-label' : 'sr-only'} role="status">
            {showSearch ? 'No matches' : 'No recordings yet'}
          </div>
        )}
      </div>

      <div className="sidebar-footer">
        <button
          type="button"
          className={`settings-btn ${settingsOpen ? 'open' : ''}`}
          onClick={(e) => {
            e.currentTarget.blur();
            onToggleSettings();
          }}
          title="Settings (⌘,)"
        >
          <Settings size={15} strokeWidth={1.75} />
          <span>Settings</span>
          {status && (
            <span className={`settings-status ${status.attention ? 'attention' : ''}`}>
              {status.label}
            </span>
          )}
        </button>
      </div>
    </aside>
  );
};
