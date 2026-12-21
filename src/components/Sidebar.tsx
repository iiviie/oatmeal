import React, { useEffect, useMemo, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { ActiveRecordingState, RecordingRecord, WatcherStatus } from '@shared/types';
import {
  formatClock,
  formatDurationShort,
  formatSidebarTime,
  getSourceLabel,
  groupRecordingsByDate,
} from '../utils/format';
import { SourceIcon } from './SourceIcon';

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
      onClick={() => onSelect(rec.id)}
    >
      <div className="meeting-row-title">
        <span className="meeting-row-title-text">{rec.title || 'Untitled meeting'}</span>
      </div>
      <div className="meeting-row-meta">
        <SourceIcon source={rec.source} size={12} />
        <span>{getSourceLabel(rec.source, true)}</span>
        <span className="meta-sep">·</span>
        <span className="tabular">{formatSidebarTime(rec.startedAt)}</span>
        <span className="meta-sep">·</span>
        <span className="tabular">{formatDurationShort(rec.durationSec)}</span>
      </div>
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

  const statusMeta = (() => {
    if (watcher.state === 'recording') {
      return { dot: 'crimson', label: 'Recording audio…', cls: 'recording' };
    }
    if (watcher.state === 'needs-permission') {
      return { dot: 'amber', label: 'Permissions needed', cls: 'attention' };
    }
    if (watcher.state === 'paused') {
      return { dot: 'muted', label: 'Auto-detect paused', cls: '' };
    }
    return { dot: 'sage', label: 'Listening for Meet & Huddles', cls: '' };
  })();

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <button
          type="button"
          className={`record-pill ${activeRecording ? 'is-recording' : ''}`}
          onClick={(e) => {
            e.currentTarget.blur();
            onToggleRecord();
          }}
          title={activeRecording ? 'Stop recording (⌘R)' : 'Start manual recording (⌘R)'}
        >
          <span className={`record-dot ${activeRecording ? 'pulsing' : ''}`} />
          {activeRecording ? (
            <>
              <span className="tabular">{formatClock(activeRecording.elapsedSec)}</span>
              <span>Stop</span>
            </>
          ) : (
            <span>Record</span>
          )}
        </button>
      </div>

      {showSearch && (
        <div className="sidebar-search">
          <input
            id="recording-search"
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
        {recordings.length === 0 && !activeRecording && showSearch ? (
          <div className="sidebar-empty" role="status">
            No matches
          </div>
        ) : recordings.length === 0 && !activeRecording ? (
          <div className="sidebar-empty">No recordings yet</div>
        ) : (
          <>
            {activeRecording && !hasTodayGroup && (
              <>
                <div className="group-label">Today</div>
                <button
                  type="button"
                  className={`meeting-row live-row ${selectedId === activeRecording.id ? 'selected' : ''}`}
                  onClick={() => onSelect(activeRecording.id)}
                >
                  <div className="meeting-row-title">
                    <span className="record-dot pulsing" />
                    <span className="meeting-row-title-text">
                      {activeRecording.title || 'Untitled recording'}
                    </span>
                  </div>
                  <div className="meeting-row-meta">
                    <SourceIcon source={activeRecording.source} size={12} />
                    <span>{getSourceLabel(activeRecording.source, true)}</span>
                    <span className="meta-sep">·</span>
                    <span className="live-meta tabular">
                      Recording · {formatClock(activeRecording.elapsedSec)}
                    </span>
                  </div>
                </button>
              </>
            )}

            {groups.map((group) => (
              <React.Fragment key={group.label}>
                <div className="group-label">{group.label}</div>

                {group.label === 'Today' && activeRecording && (
                  <button
                    type="button"
                    className={`meeting-row live-row ${selectedId === activeRecording.id ? 'selected' : ''}`}
                    onClick={() => onSelect(activeRecording.id)}
                  >
                    <div className="meeting-row-title">
                      <span className="record-dot pulsing" />
                      <span className="meeting-row-title-text">
                        {activeRecording.title || 'Untitled recording'}
                      </span>
                    </div>
                    <div className="meeting-row-meta">
                      <SourceIcon source={activeRecording.source} size={12} />
                      <span>{getSourceLabel(activeRecording.source, true)}</span>
                      <span className="meta-sep">·</span>
                      <span className="live-meta tabular">
                        Recording · {formatClock(activeRecording.elapsedSec)}
                      </span>
                    </div>
                  </button>
                )}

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
            {recordings.length === 0 && showSearch && (
              <div className="group-label" role="status">
                No matches
              </div>
            )}
          </>
        )}
      </div>

      <div className="sidebar-footer">
        <button
          type="button"
          className={`watcher-trigger ${settingsOpen ? 'open' : ''}`}
          onClick={(e) => {
            e.currentTarget.blur();
            onToggleSettings();
          }}
          title="Detection & Permissions (⌘,)"
        >
          <span className="watcher-left">
            <span className={`status-dot ${statusMeta.dot}`} />
            <span className={`watcher-label ${statusMeta.cls}`}>{statusMeta.label}</span>
          </span>
          <SlidersHorizontal size={13.5} strokeWidth={1.75} className="watcher-gear" />
        </button>
      </div>
    </aside>
  );
};
