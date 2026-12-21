import React, { useEffect, useMemo, useState } from 'react';
import { Settings, Square } from 'lucide-react';
import { ActiveRecordingState, RecordingRecord, WatcherStatus } from '@shared/types';
import {
  formatClock,
  formatDurationShort,
  formatSidebarTime,
  getSourceLabel,
  groupRecordingsByDate,
} from '../utils/format';

const RecordingRow = React.memo<{
  rec: RecordingRecord;
  selected: boolean;
  dayKey: string;
  onSelect: (id: string) => void;
}>(
  ({ rec, selected, onSelect }) => (
    <button
      type="button"
      className={`meeting-row ${selected ? 'selected' : ''}`}
      aria-current={selected || undefined}
      title={`${getSourceLabel(rec.source)} · ${formatDurationShort(rec.durationSec)}`}
      onClick={() => onSelect(rec.id)}
    >
      <span className="meeting-row-title">{rec.title || 'Untitled meeting'}</span>
      <span className="meeting-row-time tabular">{formatSidebarTime(rec.startedAt)}</span>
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
  onToggleRecord: () => void;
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
  watcher,
  settingsOpen,
  onToggleSettings,
  query,
  onQueryChange,
  showSearch,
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
  }, [selectedId]);

  const groups = useMemo(() => groupRecordingsByDate(recordings), [recordings, dayKey]);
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
            onToggleRecord();
          }}
          title={activeRecording ? 'Stop recording (⌘R)' : 'Start recording (⌘R)'}
        >
          {activeRecording ? (
            <Square size={10} fill="currentColor" strokeWidth={0} />
          ) : (
            <span className="record-dot" />
          )}
          {activeRecording ? 'Stop' : 'Record'}
        </button>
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
        </div>
      )}

      <div className="sidebar-list">
        {activeRecording && !hasTodayGroup && (
          <>
            <div className="group-label">Today</div>
            {liveRow}
          </>
        )}

        {groups.map((group) => (
              <React.Fragment key={group.label}>
                <div className="group-label">{group.label}</div>

                {group.label === 'Today' && liveRow}
                {group.items.map((rec) => (
                  <RecordingRow
                    key={rec.id}
                    rec={rec}
                    selected={selectedId === rec.id}
                    dayKey={dayKey}
                    onSelect={onSelect}
                  />
                ))}
              </React.Fragment>
            ))}
        {recordings.length === 0 && (showSearch || !activeRecording) && (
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
