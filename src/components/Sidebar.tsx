import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, Pencil, Settings, Trash2, X } from 'lucide-react';
import { ActiveRecordingState, RecordingRecord, WatcherStatus } from '@shared/types';
import { DayHeading, type DayFilter } from './Calendar';
import { RecordButton } from './RecordButton';
import { RowMenu } from './RowMenu';
import {
  formatClock,
  formatDurationShort,
  formatSidebarTime,
  formatTimeOfDay,
  getSourceLabel,
  groupRecordingsByDate,
} from '../utils/format';

interface RecordingRowProps {
  rec: RecordingRecord;
  selected: boolean;
  dayKey: string;
  timeOnly: boolean;
  menuOpen: boolean;
  renaming: boolean;
  onSelect: (id: string) => void;
  onMenu?: (id: string, at: { x: number; y: number }) => void;
  onStartRename?: (id: string) => void;
  /** Null when the title should stay as it was. */
  onEndRename: (id: string, title: string | null) => void;
  /** What has been typed so far; a row that moves to another group is built again. */
  draft: React.MutableRefObject<string | null>;
}

const RowTitleInput: React.FC<{
  title: string;
  draft: React.MutableRefObject<string | null>;
  onDone: (title: string | null, byKey: boolean) => void;
}> = ({ title, draft, onDone }) => {
  const done = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  const finish = (value: string | null, byKey: boolean) => {
    if (done.current) return;
    done.current = true;
    draft.current = null;
    onDone(value, byKey);
  };
  return (
    <input
      ref={inputRef}
      className="meeting-row-input"
      aria-label="Meeting title"
      defaultValue={draft.current ?? title}
      onChange={(e) => {
        draft.current = e.target.value;
      }}
      placeholder="Untitled meeting"
      spellCheck={false}
      onBlur={(e) => finish(e.currentTarget.value, false)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(e.key === 'Enter' ? e.currentTarget.value : null, true);
        }
      }}
    />
  );
};

const RecordingRow = React.memo<RecordingRowProps>(
  ({ rec, selected, timeOnly, menuOpen, renaming, onSelect, onMenu, onStartRename, onEndRename, draft }) => {
    const buttonRef = useRef<HTMLButtonElement>(null);
    const refocus = useRef(false);
    useEffect(() => {
      if (renaming || !refocus.current) return;
      refocus.current = false;
      buttonRef.current?.focus();
    }, [renaming]);

    if (renaming) {
      return (
        <div className={`meeting-row renaming ${selected ? 'selected' : ''}`}>
          <RowTitleInput
            title={rec.title}
            draft={draft}
            onDone={(title, byKey) => {
              refocus.current = byKey;
              onEndRename(rec.id, title);
            }}
          />
        </div>
      );
    }

    return (
      <button
        ref={buttonRef}
        type="button"
        className={`meeting-row ${selected ? 'selected' : ''} ${menuOpen ? 'menu-open' : ''}`}
        aria-current={selected || undefined}
        title={`${getSourceLabel(rec.source)} · ${formatDurationShort(rec.durationSec)}`}
        onClick={() => onSelect(rec.id)}
        onDoubleClick={onStartRename && (() => onStartRename(rec.id))}
        onContextMenu={
          onMenu &&
          ((e) => {
            e.preventDefault();
            onMenu(rec.id, { x: e.clientX, y: e.clientY });
          })
        }
      >
        <span className="meeting-row-title">{rec.title || 'Untitled meeting'}</span>
        <span className="meeting-row-sub tabular">
          <span>{timeOnly ? formatTimeOfDay(rec.startedAt) : formatSidebarTime(rec.startedAt)}</span>
          {rec.durationSec > 0 && <span>{formatDurationShort(rec.durationSec)}</span>}
        </span>
      </button>
    );
  },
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
    a.menuOpen === b.menuOpen &&
    a.renaming === b.renaming &&
    a.onSelect === b.onSelect &&
    a.onMenu === b.onMenu &&
    a.onStartRename === b.onStartRename &&
    a.onEndRename === b.onEndRename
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
  /** With these three, meetings get a right-click menu and rename on double-click. */
  onRename?: (id: string, title: string) => void;
  onReveal?: (id: string) => void;
  onDelete?: (id: string) => void;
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
  onRename,
  onReveal,
  onDelete,
}) => {
  const [rowMenu, setRowMenu] = useState<{ id: string; at: { x: number; y: number } } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const renameDraft = useRef<string | null>(null);
  const closeRowMenu = useCallback(() => setRowMenu(null), []);
  const openRowMenu = useCallback(
    (id: string, at: { x: number; y: number }) => setRowMenu({ id, at }),
    []
  );
  const onRenameRef = useRef(onRename);
  useEffect(() => {
    onRenameRef.current = onRename;
  });
  const endRename = useCallback((id: string, title: string | null) => {
    setRenamingId((current) => (current === id ? null : current));
    if (title !== null) onRenameRef.current?.(id, title);
  }, []);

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
      <span className="meeting-row-title">{activeRecording.title || 'Untitled recording'}</span>
      <span className="meeting-row-sub tabular">
        <span className="record-dot pulsing" />
        <span>{formatClock(activeRecording.elapsedSec)}</span>
      </span>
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

      {rowMenu && onReveal && onDelete && (
        <RowMenu
          label="Meeting"
          at={rowMenu.at}
          onClose={closeRowMenu}
          items={[
            { label: 'Rename', icon: Pencil, run: () => setRenamingId(rowMenu.id) },
            { label: 'Show in Finder', icon: FolderOpen, run: () => onReveal(rowMenu.id) },
            { label: 'Delete', icon: Trash2, danger: true, run: () => onDelete(rowMenu.id) },
          ]}
        />
      )}

      {showSearch && (
        <div className="sidebar-search">
          <div className="search-field">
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
            {query && (
              <button
                type="button"
                className="icon-btn search-clear"
                aria-label="Clear search"
                onClick={() => {
                  onQueryChange('');
                  document.getElementById('recording-search')?.focus();
                }}
              >
                <X size={13} strokeWidth={2} />
              </button>
            )}
          </div>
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
                    menuOpen={rowMenu?.id === rec.id}
                    renaming={renamingId === rec.id}
                    onSelect={onSelect}
                    onMenu={onRename && onReveal && onDelete && openRowMenu}
                    onStartRename={onRename && setRenamingId}
                    onEndRename={endRename}
                    draft={renameDraft}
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
