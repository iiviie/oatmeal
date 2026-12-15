import React from 'react';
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

interface SidebarProps {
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
}) => {
  const groups = groupRecordingsByDate(recordings);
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

      <div className="sidebar-list">
        {recordings.length === 0 && !activeRecording ? (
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
                  <button
                    key={rec.id}
                    type="button"
                    className={`meeting-row ${selectedId === rec.id ? 'selected' : ''}`}
                    onClick={() => onSelect(rec.id)}
                  >
                    <div className="meeting-row-title">
                      <span className="meeting-row-title-text">{rec.title}</span>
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
                ))}
              </React.Fragment>
            ))}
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
