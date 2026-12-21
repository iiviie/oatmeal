import React, { useEffect, useMemo, useState } from 'react';
import { Headphones, Settings, Square, Users } from 'lucide-react';
import { ActiveRecordingState, RecordingRecord, WatcherStatus } from '@shared/types';
import { ActionMenu } from './ActionMenu';
import { DayHeading, useDayFilter } from './Calendar';
import {
  formatClock,
  formatDurationShort,
  formatSidebarTime,
  formatTimeOfDay,
  getSourceLabel,
  groupRecordingsByDate,
} from '../utils/format';

export const ROOM_HINT = 'Everyone in the room, told apart by voice';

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
  activeRecording: ActiveRecordingState | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onToggleRecord: (inPerson?: boolean) => void;
  canRecordRoom?: boolean;
  watcher: WatcherStatus;
  settingsOpen: boolean;
  onToggleSettings: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  recordings,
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
}) => {
  const [recordMenuOpen, setRecordMenuOpen] = useState(false);

  const days = useDayFilter({
    recordings,
    selectedId,
    activeRecording,
    searching: query.trim() !== '',
    settingsOpen,
    onSelect,
  });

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
    <aside className="sidebar">
      <div className="sidebar-top">
        <button
          type="button"
          className="btn"
          onClick={(e) => {
            e.currentTarget.blur();
            if (activeRecording || !canRecordRoom) onToggleRecord();
            else setRecordMenuOpen(true);
          }}
          title={activeRecording ? 'Stop recording (⌘R)' : 'Record'}
          aria-haspopup={!activeRecording && canRecordRoom ? 'menu' : undefined}
          aria-expanded={!activeRecording && canRecordRoom ? recordMenuOpen : undefined}
        >
          {activeRecording ? (
            <Square size={10} fill="currentColor" strokeWidth={0} />
          ) : (
            <span className="record-dot" />
          )}
          {activeRecording ? 'Stop' : 'Record'}
        </button>
      </div>

      {recordMenuOpen && !activeRecording && (
        <ActionMenu
          label="Record"
          anchorClassName="record-menu-anchor"
          onClose={() => setRecordMenuOpen(false)}
          items={[
            {
              label: 'Call',
              hint: 'Your mic and the call (⌘R)',
              icon: Headphones,
              run: () => onToggleRecord(),
            },
            { label: 'In person', hint: ROOM_HINT, icon: Users, run: () => onToggleRecord(true) },
          ]}
        />
      )}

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
