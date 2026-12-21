import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Check, Copy, FolderOpen, Pencil, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { AppSettings, AppStateSnapshot, RecordingRecord } from '@shared/types';
import { AudioPlayerCard } from './components/AudioPlayerCard';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LiveRecordingView } from './components/LiveRecordingView';
import { clearNotesDraft, describeMissingAgent, NotesPanel } from './components/NotesPanel';
import { SettingsPopover } from './components/SettingsPopover';
import { SetupScreen } from './components/SetupScreen';
import { Sidebar } from './components/Sidebar';
import { SourceIcon } from './components/SourceIcon';
import { TranscriptPanel } from './components/TranscriptPanel';
import {
  filterRecordings,
  formatClock,
  formatDateRange,
  formatDurationLong,
  getSourceLabel,
  reconcileSelection,
} from './utils/format';

export const App: React.FC = () => {
  const [state, setState] = useState<AppStateSnapshot | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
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

  const [query, setQuery] = useState('');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [setupHidden, setSetupHidden] = useState(false);
  const [setupReopened, setSetupReopened] = useState(false);
  const queryRef = useRef('');
  queryRef.current = query;
  const latestStateRef = useRef<AppStateSnapshot | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const editingNotesRef = useRef(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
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
        (titleInputRef.current !== null && document.activeElement === titleInputRef.current);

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
        // After a delete during a search, stay within the rows the sidebar shows.
        const shownIds = filterRecordings(next.recordings, queryRef.current).map((r) => r.id);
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
    (setupReopened || (state.settings.setupCompleted !== true && !setupHidden));

  const hideSetup = useCallback(() => {
    setSetupReopened(false);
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
  }, [selectedRecording?.id]);

  useEffect(() => {
    if (selectedRecording && document.activeElement !== titleInputRef.current) {
      setTitleDraft(selectedRecording.title);
    }
  }, [selectedRecording?.title]);

  useEffect(() => setCopiedContent(false), [detailTab]);

  const visibleRecordings = useMemo(
    () => filterRecordings(recordings, query),
    [recordings, query]
  );

  const handleToggleRecord = useCallback(async () => {
    if (recordBusyRef.current) return;
    recordBusyRef.current = true;
    try {
      if (activeRecording) {
        const saved = await window.oatmeal.stopRecording();
        if (saved && selectedIdRef.current === activeRecording.id) setSelectedId(saved.id);
      } else {
        const started = await window.oatmeal.startManualRecording();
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
        if (confirmDeleteOpen) setConfirmDeleteOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        return;
      }

      if (e.metaKey && e.key === ',') {
        e.preventDefault();
        setConfirmDeleteOpen(false);
        setSettingsOpen((v) => !v);
        return;
      }

      if (settingsOpen || confirmDeleteOpen) return;

      if (e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        const search = document.getElementById('recording-search') as HTMLInputElement | null;
        if (search) {
          e.preventDefault();
          search.focus();
          search.select();
        }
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
          const ids = visibleRecordings.map((r) => r.id);
          if (activeRecording) ids.unshift(activeRecording.id);
          if (ids.length === 0) return;
          e.preventDefault();
          const curIdx = ids.indexOf(
            isViewingLive ? activeRecording!.id : selectedRecording?.id ?? ''
          );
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
    selectedRecording,
    visibleRecordings,
    activeRecording,
    isViewingLive,
    attempt,
    selectRecording,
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
                className="empty-cta"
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

  return (
    <div className="app-shell">
      <Sidebar
        recordings={visibleRecordings}
        query={query}
        onQueryChange={setQuery}
        showSearch={recordings.length > 0}
        activeRecording={activeRecording}
        selectedId={isViewingLive ? activeRecording?.id ?? null : selectedRecording?.id ?? null}
        onSelect={selectRecording}
        onToggleRecord={() => void handleToggleRecord()}
        watcher={state.watcher}
        settingsOpen={settingsOpen}
        onToggleSettings={() => {
          setConfirmDeleteOpen(false);
          setSettingsOpen((v) => !v);
        }}
      />

      <main className="detail-pane">
        <div className="detail-topbar">
          {selectedRecording && !isViewingLive && (
            <>
              <button
                type="button"
                className="topbar-action"
                onClick={(e) => {
                  e.currentTarget.blur();
                  void attempt(
                    window.oatmeal.revealInFinder(selectedRecording.folderPath),
                    'Could not open Finder.'
                  );
                }}
                title="Reveal audio stems in Finder (⌘⇧F)"
              >
                <FolderOpen size={14} strokeWidth={1.75} />
                <span>Finder</span>
              </button>

              <button
                type="button"
                className="topbar-action danger"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setConfirmDeleteOpen((v) => !v);
                }}
                title="Delete recording (⌘⌫)"
                aria-label="Delete recording"
              >
                <Trash2 size={14} strokeWidth={1.75} />
              </button>
            </>
          )}
        </div>

        {confirmDeleteOpen && selectedRecording && (
          <>
            <div className="popover-backdrop" onClick={() => setConfirmDeleteOpen(false)} />
            <div className="delete-popover" role="dialog" aria-modal="true" aria-label="Confirm delete">
              <div className="delete-popover-title">Delete this recording?</div>
              <div className="delete-popover-sub">Audio stems will be moved to Trash.</div>
              <div className="delete-popover-actions">
                <button
                  type="button"
                  className="btn-ghost"
                  autoFocus
                  onClick={() => setConfirmDeleteOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn-danger"
                  onClick={() => void handleDelete()}
                >
                  Delete
                </button>
              </div>
            </div>
          </>
        )}

        {errorText && (
          <div className="inline-perm-banner" role="alert">
            <span>{errorText}</span>
            <button type="button" className="inline-perm-link" onClick={() => setErrorText(null)}>
              Dismiss
            </button>
          </div>
        )}

        {permNeedsAttention && !showSetup && (
          <div className="inline-perm-banner">
            <span>
              {state.permissions.microphone === 'denied'
                ? 'Microphone access is disabled.'
                : 'System audio capture needs permission to record remote callers.'}
            </span>
            <button
              type="button"
              className="inline-perm-link"
              onClick={() => setSettingsOpen(true)}
            >
              Grant access →
            </button>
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
          <div className="detail-scroll">
            <div className="detail-column">
              <header className="detail-header">
                <div className="detail-eyebrow">
                  <span className="source-pill">
                    <SourceIcon source={selectedRecording.source} size={12} />
                    <span>{getSourceLabel(selectedRecording.source)}</span>
                  </span>
                  <span className="detail-meta-text tabular">
                    {formatDateRange(selectedRecording.startedAt, selectedRecording.endedAt)} ·{' '}
                    {formatDurationLong(selectedRecording.durationSec)}
                  </span>
                </div>

                <input
                  ref={titleInputRef}
                  type="text"
                  className="title-input"
                  aria-label="Recording title"
                  value={titleDraft}
                  placeholder="Untitled meeting"
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => void handleCommitTitle()}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === 'Enter') {
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      cancelTitleRef.current = true;
                      e.currentTarget.blur();
                    }
                  }}
                />
              </header>

              <ErrorBoundary
                resetKey={selectedRecording.id}
                message="This recording's audio player could not be shown."
              >
                <AudioPlayerCard
                  recording={selectedRecording}
                  seekCommand={seekCommand}
                  onTimeChange={setPlaybackTimeSec}
                />
              </ErrorBoundary>

              {(() => {
                const progress = state.activeTranscriptions[selectedRecording.id];
                const notesJob = state.activeNotesJobs[selectedRecording.id];
                const isBusy =
                  Boolean(progress) &&
                  progress.status !== 'done' &&
                  progress.status !== 'error';
                const isGeneratingNotes = notesJob?.status === 'generating';
                const hasNotes = Boolean(selectedRecording.notes?.markdown?.trim());
                const segCount = selectedRecording.transcript?.segments?.length ?? 0;

                const handleCopyActive = async () => {
                  if (detailTab === 'notes' && hasNotes) {
                    await navigator.clipboard.writeText(selectedRecording.notes!.markdown);
                  } else if (detailTab === 'transcript' && segCount > 0) {
                    const text = selectedRecording.transcript!.segments
                      .map(
                        (s) =>
                          `[${formatClock(s.startSec)}] ${s.speaker === 'you' ? 'You' : 'Them'}: ${s.text}`
                      )
                      .join('\n');
                    await navigator.clipboard.writeText(text);
                  } else {
                    return;
                  }
                  setCopiedContent(true);
                  setTimeout(() => setCopiedContent(false), 1800);
                };

                return (
                  <section className="content-section">
                    <div className="content-bar">
                      <div className="content-tabs" role="tablist">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={detailTab === 'notes'}
                          className={`content-tab ${detailTab === 'notes' ? 'active' : ''}`}
                          onClick={(e) => {
                            e.currentTarget.blur();
                            setDetailTab('notes');
                          }}
                        >
                          <span>Notes</span>
                          {hasNotes && <span className="tab-dot" />}
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={detailTab === 'transcript'}
                          className={`content-tab ${detailTab === 'transcript' ? 'active' : ''}`}
                          onClick={(e) => {
                            e.currentTarget.blur();
                            setEditingNotes(false);
                            setDetailTab('transcript');
                          }}
                        >
                          <span>Transcript</span>
                          {segCount > 0 && <span className="tab-count tabular">{segCount}</span>}
                        </button>
                      </div>

                      <div className="transcript-head-actions">
                        {detailTab === 'notes' ? (
                          <>
                            {hasNotes && !editingNotes && !isGeneratingNotes && (
                              <button
                                type="button"
                                className="transcript-action-btn"
                                onClick={(e) => {
                                  e.currentTarget.blur();
                                  void attempt(handleCopyActive(), 'Could not copy.');
                                }}
                                title="Copy Markdown notes"
                              >
                                {copiedContent ? (
                                  <Check size={13} strokeWidth={2} />
                                ) : (
                                  <Copy size={13} strokeWidth={1.75} />
                                )}
                                <span>{copiedContent ? 'Copied' : 'Copy'}</span>
                              </button>
                            )}
                            {!editingNotes &&
                              !isGeneratingNotes &&
                              segCount > 0 &&
                              !describeMissingAgent(state.settings, state.notesAgents) && (
                              <button
                                type="button"
                                className={`transcript-action-btn ${!hasNotes ? 'primary' : ''}`}
                                onClick={(e) => {
                                  e.currentTarget.blur();
                                  void attempt(
                                    window.oatmeal.generateNotes(selectedRecording.id),
                                    'Could not generate notes.'
                                  );
                                }}
                                title="Generate meeting notes using your configured agent"
                              >
                                {hasNotes ? (
                                  <>
                                    <RefreshCw size={12.5} strokeWidth={1.8} />
                                    <span>Regenerate</span>
                                  </>
                                ) : (
                                  <>
                                    <Sparkles size={13} strokeWidth={1.8} />
                                    <span>Generate</span>
                                  </>
                                )}
                              </button>
                            )}
                            {!editingNotes && !isGeneratingNotes && (
                              <button
                                type="button"
                                className="transcript-action-btn"
                                onClick={(e) => {
                                  e.currentTarget.blur();
                                  setEditingNotes(true);
                                }}
                                title="Edit meeting notes"
                              >
                                <Pencil size={12} strokeWidth={1.8} />
                                <span>{hasNotes ? 'Edit' : 'Write'}</span>
                              </button>
                            )}
                          </>
                        ) : (
                          <>
                            {selectedRecording.transcript && (
                              <span className="transcript-model-tag">
                                {selectedRecording.transcript.modelLabel}
                              </span>
                            )}
                            {segCount > 0 && (
                              <button
                                type="button"
                                className="transcript-action-btn"
                                onClick={(e) => {
                                  e.currentTarget.blur();
                                  void attempt(handleCopyActive(), 'Could not copy.');
                                }}
                                title="Copy full transcript"
                              >
                                {copiedContent ? (
                                  <Check size={13} strokeWidth={2} />
                                ) : (
                                  <Copy size={13} strokeWidth={1.75} />
                                )}
                                <span>{copiedContent ? 'Copied' : 'Copy'}</span>
                              </button>
                            )}
                            {!isBusy && (
                              <button
                                type="button"
                                className={`transcript-action-btn ${!selectedRecording.transcript ? 'primary' : ''}`}
                                onClick={(e) => {
                                  e.currentTarget.blur();
                                  void attempt(
                                    window.oatmeal.transcribeRecording(selectedRecording.id),
                                    'Could not transcribe this recording.'
                                  );
                                }}
                                title="Transcribe audio with speaker attribution (You / Them)"
                              >
                                {selectedRecording.transcript ? (
                                  <>
                                    <RefreshCw size={12.5} strokeWidth={1.8} />
                                    <span>Re-transcribe</span>
                                  </>
                                ) : (
                                  <>
                                    <Sparkles size={13} strokeWidth={1.8} />
                                    <span>Transcribe</span>
                                  </>
                                )}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    <ErrorBoundary
                      resetKey={`${selectedRecording.id}-${detailTab}`}
                      message="This content could not be shown. The files are still on disk."
                    >
                      {detailTab === 'notes' ? (
                        <NotesPanel
                          recording={selectedRecording}
                          notesJob={notesJob}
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
                          progress={progress}
                          setup={state.transcriptionSetup}
                          currentTimeSec={playbackTimeSec}
                          onTranscribe={() =>
                            void attempt(
                              window.oatmeal.transcribeRecording(selectedRecording.id),
                              'Could not transcribe this recording.'
                            )
                          }
                          onSeekTo={handleSeekTo}
                          onOpenSettings={() => setSettingsOpen(true)}
                          hideHeader
                        />
                      )}
                    </ErrorBoundary>
                  </section>
                );
              })()}
            </div>
          </div>
        ) : (
          <div className="empty-stage">
            <div className="empty-card">
              <div className="empty-mark">
                <AudioLines size={18} strokeWidth={1.75} />
              </div>
              <h1 className="empty-title">
                {state.settings.watcherEnabled
                  ? 'Ready when your next call starts'
                  : 'No recordings yet'}
              </h1>
              <p className="empty-body">
                {!state.settings.watcherEnabled
                  ? 'Start a recording yourself, or turn on call detection in Settings.'
                  : state.settings.autoRecordCountdown
                    ? `Oatmeal notices Google Meet calls and Slack Huddles, gives you a ${Math.max(3, state.settings.countdownSeconds || 5)}-second heads-up, then records.`
                    : 'Oatmeal notices Google Meet calls and Slack Huddles. You can also start a recording yourself.'}{' '}
                Recordings are saved on this Mac and appear in the sidebar.
              </p>
              <button
                type="button"
                className="empty-cta"
                onClick={(e) => {
                  e.currentTarget.blur();
                  void handleToggleRecord();
                }}
              >
                <span>Start manual recording</span>
                <span className="keycap">⌘R</span>
              </button>
              <div className="empty-trust">
                <span
                  className={`status-dot ${state.settings.watcherEnabled ? 'sage' : 'muted'}`}
                />
                <span>
                  {state.settings.watcherEnabled
                    ? 'Auto-detection active for Meet & Slack Huddles'
                    : 'Auto-detection is paused'}
                </span>
              </div>
              <button
                type="button"
                className="empty-setup-link"
                onClick={() => setSetupReopened(true)}
              >
                Check permissions and setup
              </button>
            </div>
          </div>
        )}
      </main>

      <SettingsPopover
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
