import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  CalendarDays,
  Check,
  Copy,
  Ellipsis,
  FolderOpen,
  PanelBottom,
  PanelLeft,
  Headphones,
  Pencil,
  RefreshCw,
  Settings,
  Square,
  Trash2,
  Users,
} from 'lucide-react';
import { AppSettings, AppStateSnapshot, RecordingRecord, ViewCommand } from '@shared/types';
import { speakerLabel } from '@shared/speakers';
import { ActionMenu, type ActionMenuItem } from './components/ActionMenu';
import { AudioPlayerCard } from './components/AudioPlayerCard';
import { CommandPalette, type PaletteCommand } from './components/CommandPalette';
import { ErrorBoundary } from './components/ErrorBoundary';
import { useDayFilter } from './components/Calendar';
import { LiveRecordingView } from './components/LiveRecordingView';
import { clearNotesDraft, describeMissingAgent, NotesPanel } from './components/NotesPanel';
import { SettingsPopover } from './components/SettingsPopover';
import { SetupScreen } from './components/SetupScreen';
import { PaneResizer } from './components/PaneResizer';
import { RecordButton, ROOM_HINT } from './components/RecordButton';
import { Sidebar } from './components/Sidebar';
import { TranscriptPanel } from './components/TranscriptPanel';
import {
  filterRecordings,
  formatClock,
  formatDayTime,
  formatDurationShort,
  getSourceLabel,
  reconcileSelection,
} from './utils/format';
import { PLAYER, PLAYER_TALL, SIDEBAR, snapPlayerHeight, stepTextSize, useLayout } from './utils/layout';

const VIEW_KEYS: Record<string, ViewCommand> = {
  '\\': 'toggle-sidebar',
  j: 'toggle-player',
  d: 'calendar',
  k: 'palette',
  '=': 'text-bigger',
  '+': 'text-bigger',
  '-': 'text-smaller',
  '0': 'text-reset',
};

export const App: React.FC = () => {
  const [state, setState] = useState<AppStateSnapshot | null>(null);
  const [layout, updateLayout] = useLayout();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [playbackTimeSec, setPlaybackTimeSec] = useState(0);
  const [detailTab, setDetailTab] = useState<'notes' | 'transcript'>('notes');
  const [editingNotes, setEditingNotes] = useState(false);
  const [copiedContent, setCopiedContent] = useState(false);
  const [seekCommand, setSeekCommand] = useState<{
    sec: number;
    nonce: number;
    autoplay?: boolean;
  } | null>(null);

  // Where a search result landed, to scroll it into view once.
  const [landing, setLanding] = useState<{ sec: number } | null>(null);
  // What to do once a meeting that is being opened is on screen.
  const afterOpenRef = useRef<{ id: string; run: () => void } | null>(null);

  const [query, setQuery] = useState('');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [setupHidden, setSetupHidden] = useState(false);
  // What the sidebar lists, for choosing a neighbour once a meeting is gone.
  const listedRef = useRef<RecordingRecord[]>([]);
  const latestStateRef = useRef<AppStateSnapshot | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const editingNotesRef = useRef(false);
  const titleInputRef = useRef<HTMLTextAreaElement>(null);
  const cancelTitleRef = useRef(false);
  const recordBusyRef = useRef(false);
  const deleteBusyRef = useRef(false);
  selectedIdRef.current = selectedId;
  editingNotesRef.current = editingNotes;

  const attempt = useCallback(async (action: Promise<unknown>, message: string) => {
    try {
      await action;
      return true;
    } catch (err) {
      console.error(message, err);
      setErrorText(message);
      return false;
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    const select = (id: string | null) => {
      selectedIdRef.current = id;
      setSelectedId(id);
    };
    const apply = (next: AppStateSnapshot) => {
      const prev = latestStateRef.current;
      latestStateRef.current = next;
      const current = selectedIdRef.current;
      const nextIds = next.recordings.map((r) => r.id);
      // Switching away would throw away an unsaved title or notes draft.
      const isEditing =
        editingNotesRef.current ||
        (titleInputRef.current !== null && document.activeElement === titleInputRef.current) ||
        Boolean(document.activeElement?.matches('.meeting-row-input'));

      if (!prev) {
        select(next.activeRecording?.id ?? nextIds[0] ?? null);
      } else if (
        next.activeRecording &&
        prev.activeRecording?.id !== next.activeRecording.id &&
        !isEditing
      ) {
        select(next.activeRecording.id);
      } else {
        const allIds = next.activeRecording ? [...nextIds, next.activeRecording.id] : nextIds;
        // After a delete during a search or on one day, stay within the rows the sidebar shows.
        const shownIds = listedRef.current.map((r) => r.id).filter((id) => nextIds.includes(id));
        const gone = current !== null && !allIds.includes(current);
        select(
          reconcileSelection(
            current ?? nextIds[0] ?? null,
            prev.recordings.map((r) => r.id),
            gone && shownIds.length > 0 ? shownIds : allIds
          )
        );
      }
      setState(next);
    };

    const unsub = window.oatmeal.onStateChange((next) => {
      if (mounted) apply(next);
    });
    window.oatmeal
      .getState()
      .then((initial) => {
        // A broadcast that arrived first is newer than this reply.
        if (mounted && !latestStateRef.current) apply(initial);
      })
      .catch((err) => {
        console.error('Could not load recordings', err);
        if (mounted) setErrorText('Could not load your recordings.');
      });

    return () => {
      mounted = false;
      unsub();
    };
  }, [loadAttempt]);

  const recordings = state?.recordings ?? [];
  const activeRecording = state?.activeRecording ?? null;

  const isViewingLive = Boolean(activeRecording && selectedId === activeRecording.id);

  const showSetup =
    state !== null &&
    !isViewingLive &&
    state.settings.setupCompleted !== true &&
    !setupHidden;

  const hideSetup = useCallback(() => {
    setSetupHidden(true);
  }, []);

  const selectRecording = useCallback(
    (id: string) => {
      hideSetup();
      setSelectedId(id);
    },
    [hideSetup]
  );

  // Once a recording starts, the user needs to land on it when it ends.
  useEffect(() => {
    if (activeRecording) hideSetup();
  }, [activeRecording?.id, hideSetup]);

  // Leaving setup for a finished recording counts as done; call detection waits for this.
  const leftSetup =
    setupHidden &&
    state?.settings.setupCompleted === false &&
    !activeRecording &&
    recordings.length > 0;
  useEffect(() => {
    if (!leftSetup) return;
    window.oatmeal
      .updateSettings({ setupCompleted: true })
      .catch((err) => console.error('Could not save setup state', err));
  }, [leftSetup]);

  const selectedRecording: RecordingRecord | null = useMemo(() => {
    if (isViewingLive || showSetup) return null;
    if (!selectedId) return recordings[0] ?? null;
    return recordings.find((r) => r.id === selectedId) ?? recordings[0] ?? null;
  }, [isViewingLive, showSetup, selectedId, recordings]);

  useEffect(() => {
    setTitleDraft(selectedRecording?.title ?? '');
    setConfirmDeleteOpen(false);
    setPlaybackTimeSec(0);
    setSeekCommand(null);
    setEditingNotes(false);
    setCopiedContent(false);
    if (selectedRecording) {
      setDetailTab(selectedRecording.notes?.markdown?.trim() ? 'notes' : 'transcript');
    }
    const after = afterOpenRef.current;
    afterOpenRef.current = null;
    if (after && after.id === selectedRecording?.id) after.run();
  }, [selectedRecording?.id]);

  useEffect(() => {
    if (selectedRecording && document.activeElement !== titleInputRef.current) {
      setTitleDraft(selectedRecording.title);
    }
  }, [selectedRecording?.title]);

  useEffect(() => setCopiedContent(false), [detailTab]);

  /** Opens a meeting, then runs `after`; changing meetings resets everything set before that. */
  const openRecording = (id: string, after: () => void) => {
    if (selectedRecording?.id === id) {
      after();
    } else {
      afterOpenRef.current = { id, run: after };
      selectRecording(id);
    }
  };

  useEffect(() => {
    if (!landing) return;
    const segment = selectedRecording?.transcript?.segments.find((s) => s.startSec === landing.sec);
    if (segment) {
      document
        .querySelector(`[data-segment-id="${CSS.escape(segment.id)}"]`)
        ?.scrollIntoView({ block: 'center' });
    }
  }, [landing]);

  const visibleRecordings = useMemo(
    () => filterRecordings(recordings, query),
    [recordings, query]
  );

  const shownId = isViewingLive ? activeRecording!.id : selectedRecording?.id ?? null;
  // Something modal is on top, so keys and menu commands must not reach the page.
  const covered = settingsOpen || confirmDeleteOpen || paletteOpen;
  const days = useDayFilter({
    recordings: visibleRecordings,
    current: isViewingLive ? activeRecording : selectedRecording,
    searching: query.trim() !== '',
    covered,
    onSelect: selectRecording,
  });
  const { shown: listedRecordings, setOpen: setCalendarOpen } = days;
  listedRef.current = listedRecordings;

  const handleToggleRecord = useCallback(async (inPerson = false) => {
    if (recordBusyRef.current) return;
    recordBusyRef.current = true;
    try {
      if (activeRecording) {
        const saved = await window.oatmeal.stopRecording();
        if (saved && selectedIdRef.current === activeRecording.id) setSelectedId(saved.id);
      } else {
        const started = await window.oatmeal.startManualRecording(undefined, inPerson);
        if (started) setSelectedId(started.id);
      }
    } catch (err) {
      console.error('Recording toggle failed', err);
      setErrorText(
        activeRecording ? 'Could not stop the recording.' : 'Could not start recording.'
      );
    } finally {
      recordBusyRef.current = false;
    }
  }, [activeRecording]);

  const handleCommitTitle = useCallback(async () => {
    if (!selectedRecording) return;
    if (cancelTitleRef.current) {
      cancelTitleRef.current = false;
      setTitleDraft(selectedRecording.title);
      return;
    }
    const trimmed = titleDraft.trim() || 'Untitled meeting';
    setTitleDraft(trimmed);
    if (trimmed !== selectedRecording.title) {
      const ok = await attempt(
        window.oatmeal.renameRecording(selectedRecording.id, trimmed),
        'Could not rename this recording.'
      );
      if (!ok && selectedIdRef.current === selectedRecording.id) {
        setTitleDraft(selectedRecording.title);
      }
    }
  }, [selectedRecording, titleDraft, attempt]);

  const handleDelete = useCallback(async () => {
    if (!selectedRecording || deleteBusyRef.current) return;
    deleteBusyRef.current = true;
    // The state broadcast moves the selection to a neighbour once the recording is gone.
    const id = selectedRecording.id;
    const deleted = await attempt(
      window.oatmeal.deleteRecording(id).then((ok) => {
        if (!ok) throw new Error('Recording was not deleted');
      }),
      'Could not move this recording to the Trash. It has not been deleted.'
    );
    if (deleted) clearNotesDraft(id);
    deleteBusyRef.current = false;
    setConfirmDeleteOpen(false);
  }, [selectedRecording, attempt]);

  const handleSeekTo = useCallback((sec: number) => {
    setSeekCommand({ sec, nonce: Date.now(), autoplay: true });
  }, []);

  const runCommand = useCallback(
    (id: ViewCommand) => {
      switch (id) {
        case 'toggle-sidebar':
          return updateLayout((l) => ({ sidebarHidden: !l.sidebarHidden }));
        case 'toggle-player':
          return updateLayout((l) => ({ playerHidden: !l.playerHidden }));
        case 'text-bigger':
          return updateLayout((l) => ({ textSize: stepTextSize(l.textSize, 1) }));
        case 'text-smaller':
          return updateLayout((l) => ({ textSize: stepTextSize(l.textSize, -1) }));
        case 'text-reset':
          return updateLayout((l) => ({ textSize: stepTextSize(l.textSize, 0) }));
        case 'calendar':
          if (layout.sidebarHidden) {
            updateLayout({ sidebarHidden: false });
            setCalendarOpen(true);
          } else setCalendarOpen((v) => !v);
          return;
        case 'palette':
          setMenuOpen(false);
          return setPaletteOpen(true);
        case 'search':
          updateLayout({ sidebarHidden: false });
          // The field cannot take focus until the sidebar is back
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              const search = document.getElementById('recording-search') as HTMLInputElement | null;
              search?.focus();
              search?.select();
            })
          );
      }
    },
    [updateLayout, setCalendarOpen, layout.sidebarHidden]
  );
  useEffect(
    () =>
      window.oatmeal.onCommand?.((id) => {
        if (!covered || id.startsWith('text-')) runCommand(id);
      }),
    [runCommand, covered]
  );

  // Global dashboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const active = document.activeElement;
      const isEditing =
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          (active as HTMLElement).isContentEditable);

      if (e.key === 'Escape') {
        if (paletteOpen) setPaletteOpen(false);
        else if (confirmDeleteOpen) setConfirmDeleteOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        return;
      }

      if (e.metaKey && e.key === ',') {
        e.preventDefault();
        setConfirmDeleteOpen(false);
        setPaletteOpen(false);
        setSettingsOpen((v) => !v);
        return;
      }

      if (covered) return;

      const viewCommand = e.metaKey && !e.ctrlKey && !e.altKey ? VIEW_KEYS[e.key.toLowerCase()] : undefined;
      if (viewCommand) {
        e.preventDefault();
        runCommand(viewCommand);
        return;
      }

      if (e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        runCommand('search');
        return;
      }

      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 'f' && selectedRecording) {
        e.preventDefault();
        void attempt(
          window.oatmeal.revealInFinder(selectedRecording.folderPath),
          'Could not open Finder.'
        );
        return;
      }

      if (e.metaKey && e.key === 'Backspace' && selectedRecording && !isEditing) {
        e.preventDefault();
        setConfirmDeleteOpen(true);
        return;
      }

      if (!isEditing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const ids = listedRecordings.map((r) => r.id);
          if (activeRecording) ids.unshift(activeRecording.id);
          if (ids.length === 0) return;
          e.preventDefault();
          const curIdx = ids.indexOf(shownId ?? '');
          const nextIdx =
            e.key === 'ArrowDown' ? Math.min(ids.length - 1, curIdx + 1) : Math.max(0, curIdx - 1);
          selectRecording(ids[nextIdx]);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    confirmDeleteOpen,
    settingsOpen,
    paletteOpen,
    covered,
    selectedRecording,
    listedRecordings,
    activeRecording,
    shownId,
    attempt,
    selectRecording,
    runCommand,
  ]);

  if (!state) {
    return (
      <div className="app-shell">
        {errorText && (
          <div className="empty-stage" role="alert">
            <div className="empty-card">
              <p className="empty-body">{errorText}</p>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  setErrorText(null);
                  setLoadAttempt((n) => n + 1);
                }}
              >
                Try again
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  const canRecordRoom = state.localModel.appleSilicon !== false;
  const permNeedsAttention =
    state.permissions.microphone === 'denied' || state.permissions.systemAudio === 'denied';

  // Rejections are shown by the caller, next to the control that failed.
  const handleUpdateSettings = (patch: Partial<AppSettings>) =>
    window.oatmeal.updateSettings(patch);

  const handleFinishSetup = () => {
    hideSetup();
    if (state.settings.setupCompleted !== true) {
      void attempt(
        window.oatmeal.updateSettings({ setupCompleted: true }),
        'Could not save that setup is done. You can keep using Oatmeal.'
      );
    }
  };

  const prepareTranscription = window.oatmeal.prepareTranscription;

  const detail = (() => {
    if (!selectedRecording || isViewingLive) return null;
    const { id, folderPath, notes, transcript } = selectedRecording;
    const progress = state.activeTranscriptions[id];
    const notesJob = state.activeNotesJobs[id];
    const isTranscribing =
      Boolean(progress) && progress.status !== 'done' && progress.status !== 'error';
    const notesIdle = !editingNotes && notesJob?.status !== 'generating';
    const hasNotes = Boolean(notes?.markdown?.trim());
    const segments = transcript?.segments ?? [];
    const onNotes = detailTab === 'notes';

    const menu: ActionMenuItem[] = [];
    if (
      notesIdle &&
      hasNotes &&
      segments.length > 0 &&
      !describeMissingAgent(state.settings, state.notesAgents)
    ) {
      menu.push({
        label: 'Write notes again',
        icon: RefreshCw,
        run: () => void attempt(window.oatmeal.generateNotes(id), 'Could not generate notes.'),
      });
    }
    if (!isTranscribing) {
      menu.push({
        label: transcript ? 'Transcribe again' : 'Transcribe',
        hint: transcript ? `Last used ${transcript.modelLabel}` : undefined,
        icon: AudioLines,
        run: () => {
          setEditingNotes(false);
          setDetailTab('transcript');
          void attempt(
            window.oatmeal.transcribeRecording(id),
            'Could not transcribe this recording.'
          );
        },
      });
    }
    menu.push(
      {
        label: 'Show in Finder',
        hint: '⌘⇧F',
        icon: FolderOpen,
        run: () => void attempt(window.oatmeal.revealInFinder(folderPath), 'Could not open Finder.'),
      },
      {
        label: 'Delete',
        hint: '⌘⌫',
        icon: Trash2,
        danger: true,
        run: () => setConfirmDeleteOpen(true),
      }
    );

    return {
      progress,
      notesJob,
      menu,
      canCopy: onNotes ? hasNotes && notesIdle : segments.length > 0,
      canEdit: onNotes && hasNotes && notesIdle,
      copy: async () => {
        await navigator.clipboard.writeText(
          onNotes
            ? notes!.markdown
            : segments
                .map(
                  (s) =>
                    `[${formatClock(s.startSec)}] ${speakerLabel(s.speaker, selectedRecording.speakerNames)}: ${s.text}`
                )
                .join('\n')
        );
        setCopiedContent(true);
        setTimeout(() => setCopiedContent(false), 1800);
      },
    };
  })();

  const paletteCommands: PaletteCommand[] = [
    ...(activeRecording
      ? [
          {
            id: 'stop',
            label: 'Stop recording',
            shortcut: '⌘R',
            icon: Square,
            keywords: 'end finish',
            run: () => void handleToggleRecord(),
          },
        ]
      : [
          {
            id: 'record-call',
            label: 'Record a call',
            shortcut: '⌘R',
            icon: Headphones,
            keywords: 'start new meeting',
            run: () => void handleToggleRecord(),
          },
          ...(canRecordRoom
            ? [
                {
                  id: 'record-room',
                  label: 'Record in person',
                  icon: Users,
                  keywords: 'start new meeting room',
                  run: () => void handleToggleRecord(true),
                },
              ]
            : []),
        ]),
    ...(detail?.canCopy
      ? [
          {
            id: 'copy',
            label: `Copy ${detailTab}`,
            icon: Copy,
            run: () => void attempt(detail.copy(), 'Could not copy.'),
          },
        ]
      : []),
    // Transcribe, Write notes again and Show in Finder, as in the meeting's own menu.
    ...(detail?.menu ?? [])
      .filter((item) => !item.danger)
      .map((item) => ({
        id: item.label,
        label: item.label,
        shortcut: item.hint?.startsWith('⌘') ? item.hint : undefined,
        icon: item.icon,
        run: item.run,
      })),
    {
      id: 'sidebar',
      label: layout.sidebarHidden ? 'Show sidebar' : 'Hide sidebar',
      shortcut: '⌘\\',
      icon: PanelLeft,
      keywords: 'toggle layout focus',
      run: () => runCommand('toggle-sidebar'),
    },
    {
      id: 'player',
      label: layout.playerHidden ? 'Show player' : 'Hide player',
      shortcut: '⌘J',
      icon: PanelBottom,
      keywords: 'toggle layout audio bottom',
      run: () => runCommand('toggle-player'),
    },
    {
      id: 'calendar',
      label: 'Calendar',
      shortcut: '⌘D',
      icon: CalendarDays,
      keywords: 'date day go to',
      run: () => runCommand('calendar'),
    },
    {
      id: 'settings',
      label: 'Settings',
      shortcut: '⌘,',
      icon: Settings,
      keywords: 'preferences options',
      run: () => setSettingsOpen(true),
    },
  ];

  return (
    <div
      className={`app-shell ${layout.sidebarHidden ? 'sidebar-hidden' : ''}`}
      style={
        {
          '--sidebar-w': `${layout.sidebarWidth}px`,
          '--player-h': `${layout.playerHeight}px`,
          '--text': `${layout.textSize}px`,
        } as React.CSSProperties
      }
    >
      <button
        type="button"
        className="icon-btn sidebar-toggle"
        onClick={(e) => {
          e.currentTarget.blur();
          runCommand('toggle-sidebar');
        }}
        title={`${layout.sidebarHidden ? 'Show' : 'Hide'} sidebar (⌘\\)`}
        aria-label="Sidebar"
        aria-pressed={!layout.sidebarHidden}
      >
        <PanelLeft size={16} strokeWidth={1.75} />
      </button>

      <Sidebar
        hidden={layout.sidebarHidden}
        resizer={
          <PaneResizer
            axis="x"
            label="Sidebar width"
            size={layout.sidebarWidth}
            min={SIDEBAR.min}
            max={() => Math.max(SIDEBAR.min, Math.min(SIDEBAR.max, window.innerWidth - 480))}
            hidden={layout.sidebarHidden}
            onResize={(w) => updateLayout({ sidebarHidden: false, sidebarWidth: w })}
            onHide={(w) => updateLayout({ sidebarHidden: true, sidebarWidth: w })}
            onReset={() => updateLayout({ sidebarWidth: SIDEBAR.reset })}
          />
        }
        onRename={(id, title) => {
          const trimmed = title.trim() || 'Untitled meeting';
          if (trimmed === recordings.find((r) => r.id === id)?.title) return;
          void attempt(
            window.oatmeal.renameRecording(id, trimmed),
            'Could not rename this recording.'
          );
        }}
        onReveal={(id) => {
          const folder = recordings.find((r) => r.id === id)?.folderPath;
          if (folder) void attempt(window.oatmeal.revealInFinder(folder), 'Could not open Finder.');
        }}
        onDelete={(id) => openRecording(id, () => setConfirmDeleteOpen(true))}
        recordings={visibleRecordings}
        days={days}
        query={query}
        onQueryChange={setQuery}
        showSearch={recordings.length > 0}
        activeRecording={activeRecording}
        selectedId={shownId}
        onSelect={selectRecording}
        onToggleRecord={(inPerson) => void handleToggleRecord(inPerson)}
        canRecordRoom={canRecordRoom}
        watcher={state.watcher}
        settingsOpen={settingsOpen}
        onToggleSettings={() => {
          setConfirmDeleteOpen(false);
          setMenuOpen(false);
          setSettingsOpen((v) => !v);
        }}
      />

      <main className="detail-pane">
        <div className="topbar">
          {layout.sidebarHidden && (
            <div className="topbar-start">
              <RecordButton
                recording={Boolean(activeRecording)}
                canRecordRoom={canRecordRoom}
                anchorClassName="record-menu-anchor in-topbar"
                onToggleRecord={(inPerson) => void handleToggleRecord(inPerson)}
              />
            </div>
          )}
          {detail && (
            <div className="column">
              <div className="segmented" role="tablist" aria-label="Meeting">
                {(['notes', 'transcript'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={detailTab === tab}
                    className={`seg ${detailTab === tab ? 'active' : ''}`}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      if (tab === 'transcript') setEditingNotes(false);
                      setDetailTab(tab);
                    }}
                  >
                    {tab === 'notes' ? 'Notes' : 'Transcript'}
                  </button>
                ))}
              </div>

              <div className="topbar-actions">
                {detail.canCopy && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      void attempt(detail.copy(), 'Could not copy.');
                    }}
                    title={`Copy ${detailTab}`}
                    aria-label={copiedContent ? 'Copied' : `Copy ${detailTab}`}
                  >
                    {copiedContent ? (
                      <Check size={15} strokeWidth={1.75} />
                    ) : (
                      <Copy size={15} strokeWidth={1.75} />
                    )}
                  </button>
                )}
                {detail.canEdit && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      setEditingNotes(true);
                    }}
                    title="Edit notes"
                    aria-label="Edit notes"
                  >
                    <Pencil size={15} strokeWidth={1.75} />
                  </button>
                )}
                <button
                  type="button"
                  className="icon-btn"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    runCommand('toggle-player');
                  }}
                  title={`${layout.playerHidden ? 'Show' : 'Hide'} player (⌘J)`}
                  aria-label="Player"
                  aria-pressed={!layout.playerHidden}
                >
                  <PanelBottom size={16} strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => {
                    setConfirmDeleteOpen(false);
                    setMenuOpen((v) => !v);
                  }}
                  title="More"
                  aria-label="More"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                >
                  <Ellipsis size={16} strokeWidth={1.75} />
                </button>
              </div>
            </div>
          )}
        </div>

        {menuOpen && detail && (
          <ActionMenu label="Meeting actions" items={detail.menu} onClose={() => setMenuOpen(false)} />
        )}

        {confirmDeleteOpen && selectedRecording && (
          <>
            <div className="popover-backdrop" onClick={() => setConfirmDeleteOpen(false)} />
            <div className="popover-anchor">
              <div className="popover confirm" role="dialog" aria-modal="true" aria-label="Confirm delete">
                <div>Move this meeting to the Trash?</div>
                <div className="confirm-actions">
                  <button
                    type="button"
                    className="btn"
                    autoFocus
                    onClick={() => setConfirmDeleteOpen(false)}
                  >
                    Cancel
                  </button>
                  <button type="button" className="btn danger" onClick={() => void handleDelete()}>
                    Delete
                  </button>
                </div>
              </div>
            </div>
          </>
        )}

        {errorText && (
          <div className="column">
            <div className="banner" role="alert">
              <span>{errorText}</span>
              <button type="button" className="btn" onClick={() => setErrorText(null)}>
                Dismiss
              </button>
            </div>
          </div>
        )}

        {permNeedsAttention && !showSetup && (
          <div className="column">
            <div className="banner">
              <span>
                {state.permissions.microphone === 'denied'
                  ? 'Your microphone is off, so you are not being recorded.'
                  : 'System audio is off, so only you are recorded.'}
              </span>
              <button type="button" className="btn" onClick={() => setSettingsOpen(true)}>
                Fix
              </button>
            </div>
          </div>
        )}

        {isViewingLive && activeRecording ? (
          <LiveRecordingView
            recording={activeRecording}
            onUpdateTitle={(t) =>
              void attempt(
                window.oatmeal.updateActiveTitle(t),
                'Could not rename this recording.'
              )
            }
            onStop={() => void handleToggleRecord()}
          />
        ) : showSetup ? (
          <SetupScreen
            settings={state.settings}
            permissions={state.permissions}
            localModel={state.localModel}
            notesAgents={state.notesAgents}
            transcriptionSetup={state.transcriptionSetup}
            onRequestPermission={(kind) => window.oatmeal.requestPermission(kind)}
            onPrepareTranscription={prepareTranscription ? () => prepareTranscription() : undefined}
            onRefresh={() =>
              window.oatmeal.refreshSetup
                ? window.oatmeal.refreshSetup()
                : window.oatmeal.refreshPermissions()
            }
            onUpdateSettings={handleUpdateSettings}
            onOpenSettings={() => setSettingsOpen(true)}
            onDone={handleFinishSetup}
          />
        ) : selectedRecording ? (
          <>
          <div className="detail-scroll">
            <div className="column">
              <header>
                <textarea
                  ref={titleInputRef}
                  rows={1}
                  className="title-input"
                  aria-label="Recording title"
                  value={titleDraft}
                  placeholder="Untitled meeting"
                  onChange={(e) => setTitleDraft(e.target.value.replace(/\s*\n\s*/g, ' '))}
                  onBlur={() => void handleCommitTitle()}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      cancelTitleRef.current = true;
                      e.currentTarget.blur();
                    }
                  }}
                />

                <p className="detail-meta tabular" title={getSourceLabel(selectedRecording.source)}>
                  {formatDayTime(selectedRecording.startedAt)} ·{' '}
                  {formatDurationShort(selectedRecording.durationSec)}
                </p>
              </header>

              <ErrorBoundary
                resetKey={`${selectedRecording.id}-${detailTab}`}
                message="This content could not be shown. The files are still on disk."
              >
                {detailTab === 'notes' ? (
                  <NotesPanel
                    recording={selectedRecording}
                    notesJob={detail!.notesJob}
                    agentSettings={state.settings}
                    notesAgents={state.notesAgents}
                    onGetPrompt={
                      window.oatmeal.getNotesPrompt
                        ? () => window.oatmeal.getNotesPrompt!(selectedRecording.id)
                        : undefined
                    }
                    editing={editingNotes}
                    onSetEditing={setEditingNotes}
                    onSaveNotes={async (md) => {
                      if (!(await window.oatmeal.saveNotes(selectedRecording.id, md))) {
                        throw new Error('Recording not found.');
                      }
                    }}
                    onGenerateNotes={() =>
                      void attempt(
                        window.oatmeal.generateNotes(selectedRecording.id),
                        'Could not generate notes.'
                      )
                    }
                    onOpenSettings={() => setSettingsOpen(true)}
                    onSeekTo={handleSeekTo}
                  />
                ) : (
                  <TranscriptPanel
                    recording={selectedRecording}
                    progress={detail!.progress}
                    setup={state.transcriptionSetup}
                    currentTimeSec={playbackTimeSec}
                    onTranscribe={() =>
                      void attempt(
                        window.oatmeal.transcribeRecording(selectedRecording.id),
                        'Could not transcribe this recording.'
                      )
                    }
                    onRenameSpeaker={(speaker, name) =>
                      void attempt(
                        window.oatmeal.renameSpeaker(selectedRecording.id, speaker, name),
                        'Could not rename this person.'
                      )
                    }
                    onSeekTo={handleSeekTo}
                    onOpenSettings={() => setSettingsOpen(true)}
                  />
                )}
              </ErrorBoundary>
            </div>
          </div>

            <ErrorBoundary
              resetKey={selectedRecording.id}
              message="This recording's audio player could not be shown."
            >
              <AudioPlayerCard
                recording={selectedRecording}
                seekCommand={seekCommand}
                onTimeChange={setPlaybackTimeSec}
                collapsed={layout.playerHidden}
                tall={layout.playerHeight >= PLAYER_TALL}
                resizer={
                  <PaneResizer
                    axis="y"
                    label="Player height"
                    size={layout.playerHeight}
                    min={PLAYER.min}
                    max={() => PLAYER.max}
                    hidden={layout.playerHidden}
                    onResize={(h) =>
                      updateLayout({ playerHidden: false, playerHeight: snapPlayerHeight(h) })
                    }
                    onHide={(h) => updateLayout({ playerHidden: true, playerHeight: h })}
                    onReset={() => updateLayout({ playerHeight: PLAYER.reset })}
                  />
                }
              />
            </ErrorBoundary>
          </>
        ) : (
          <div className="empty-stage">
            <div className="empty-card">
              <h1 className="empty-title">
                {state.settings.watcherEnabled
                  ? 'Ready for your next call'
                  : 'No recordings yet'}
              </h1>
              <p className="empty-body">
                {!state.settings.watcherEnabled
                  ? 'Call detection is off. You can still record yourself.'
                  : state.settings.autoRecordCountdown
                    ? 'Google Meet and Slack calls record themselves.'
                    : 'Google Meet and Slack calls are noticed automatically.'}
              </p>
              <div className="button-row">
                <button
                  type="button"
                  className="btn primary"
                  title="⌘R"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    void handleToggleRecord();
                  }}
                >
                  Record now
                </button>
                {canRecordRoom && (
                  <button
                    type="button"
                    className="btn"
                    title={ROOM_HINT}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      void handleToggleRecord(true);
                    }}
                  >
                    In person
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </main>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        recordings={recordings}
        commands={paletteCommands}
        onOpenRecording={({ recording, atSec, snippet }) =>
          openRecording(recording.id, () => {
            if (atSec === undefined) {
              // Found in the notes, so show them.
              if (snippet) setDetailTab('notes');
              return;
            }
            setEditingNotes(false);
            setDetailTab('transcript');
            setSeekCommand({ sec: atSec, nonce: Date.now() });
            setLanding({ sec: atSec });
          })
        }
      />

      <SettingsPopover
        look={layout.look}
        textSize={layout.textSize}
        onLook={(look) => updateLayout({ look })}
        onTextSize={(step) => updateLayout((l) => ({ textSize: stepTextSize(l.textSize, step) }))}
        transcriptionSetup={state.transcriptionSetup}
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={state.settings}
        permissions={state.permissions}
        localModel={state.localModel}
        notesAgents={state.notesAgents}
        onUpdateSettings={handleUpdateSettings}
        onRequestPermission={(kind) => 
          void attempt(window.oatmeal.requestPermission(kind), 'Could not request access.')
        }
        onOpenFolder={() => 
          void attempt(window.oatmeal.openRecordingsFolder(), 'Could not open the folder.')
        }
      />
    </div>
  );
};
