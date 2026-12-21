import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AudioLines, Check, Copy, FolderOpen, Pencil, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { AppSettings, AppStateSnapshot, RecordingRecord } from '@shared/types';
import { AudioPlayerCard } from './components/AudioPlayerCard';
import { LiveRecordingView } from './components/LiveRecordingView';
import { NotesPanel } from './components/NotesPanel';
import { SettingsPopover } from './components/SettingsPopover';
import { Sidebar } from './components/Sidebar';
import { SourceIcon } from './components/SourceIcon';
import { TranscriptPanel } from './components/TranscriptPanel';
import { formatClock, formatDateRange, formatDurationLong, getSourceLabel } from './utils/format';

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

  useEffect(() => {
    let mounted = true;
    void window.oatmeal.getState().then((initial) => {
      if (!mounted) return;
      setState(initial);
      if (initial.activeRecording) {
        setSelectedId(initial.activeRecording.id);
      } else if (initial.recordings.length > 0) {
        setSelectedId(initial.recordings[0].id);
      }
    });

    const unsub = window.oatmeal.onStateChange((next) => {
      setState((prev) => {
        // Auto-focus newly started recording
        if (next.activeRecording && prev?.activeRecording?.id !== next.activeRecording.id) {
          setSelectedId(next.activeRecording.id);
        } else if (prev?.activeRecording && !next.activeRecording && next.recordings.length > 0) {
          // Recording just finished -> select the newest saved item
          setSelectedId(next.recordings[0].id);
        }
        return next;
      });
    });

    return () => {
      mounted = false;
      unsub();
    };
  }, []);

  const recordings = state?.recordings ?? [];
  const activeRecording = state?.activeRecording ?? null;

  const isViewingLive = Boolean(activeRecording && selectedId === activeRecording.id);

  const selectedRecording: RecordingRecord | null = useMemo(() => {
    if (isViewingLive) return null;
    if (!selectedId) return recordings[0] ?? null;
    return recordings.find((r) => r.id === selectedId) ?? recordings[0] ?? null;
  }, [isViewingLive, selectedId, recordings]);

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
    if (selectedRecording) {
      setTitleDraft(selectedRecording.title);
    }
  }, [selectedRecording?.title]);

  const handleToggleRecord = useCallback(async () => {
    if (activeRecording) {
      const saved = await window.oatmeal.stopRecording();
      if (saved) setSelectedId(saved.id);
    } else {
      const started = await window.oatmeal.startManualRecording();
      if (started) setSelectedId(started.id);
    }
  }, [activeRecording]);

  const handleCommitTitle = useCallback(async () => {
    if (!selectedRecording) return;
    const trimmed = titleDraft.trim() || 'Untitled meeting';
    setTitleDraft(trimmed);
    if (trimmed !== selectedRecording.title) {
      await window.oatmeal.renameRecording(selectedRecording.id, trimmed);
    }
  }, [selectedRecording, titleDraft]);

  const handleDelete = useCallback(async () => {
    if (!selectedRecording) return;
    const idx = recordings.findIndex((r) => r.id === selectedRecording.id);
    const nextFallback = recordings[idx + 1]?.id ?? recordings[idx - 1]?.id ?? null;
    await window.oatmeal.deleteRecording(selectedRecording.id);
    setConfirmDeleteOpen(false);
    setSelectedId(nextFallback);
  }, [selectedRecording, recordings]);

  // Global dashboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const isEditing =
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          (active as HTMLElement).isContentEditable);

      if (e.key === 'Escape') {
        if (confirmDeleteOpen) setConfirmDeleteOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        return;
      }

      if (e.metaKey && e.key === ',') {
        e.preventDefault();
        setSettingsOpen((v) => !v);
        return;
      }

      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 'f' && selectedRecording) {
        e.preventDefault();
        void window.oatmeal.revealInFinder(selectedRecording.folderPath);
        return;
      }

      if (e.metaKey && e.key === 'Backspace' && selectedRecording && !isEditing) {
        e.preventDefault();
        setConfirmDeleteOpen(true);
        return;
      }

      if (!isEditing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (recordings.length === 0) return;
          e.preventDefault();
          const curIdx = selectedRecording
            ? recordings.findIndex((r) => r.id === selectedRecording.id)
            : -1;
          const nextIdx =
            e.key === 'ArrowDown'
              ? Math.min(recordings.length - 1, curIdx + 1)
              : Math.max(0, curIdx - 1);
          setSelectedId(recordings[nextIdx].id);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmDeleteOpen, settingsOpen, selectedRecording, recordings]);

  if (!state) {
    return <div className="app-shell" />;
  }

  const permNeedsAttention =
    state.permissions.microphone === 'denied' || state.permissions.systemAudio === 'denied';

  const handleUpdateSettings = (patch: Partial<AppSettings>) => {
    void window.oatmeal.updateSettings(patch);
  };

  return (
    <div className="app-shell">
      <Sidebar
        recordings={recordings}
        activeRecording={activeRecording}
        selectedId={isViewingLive ? activeRecording?.id ?? null : selectedRecording?.id ?? null}
        onSelect={(id) => setSelectedId(id)}
        onToggleRecord={() => void handleToggleRecord()}
        watcher={state.watcher}
        settingsOpen={settingsOpen}
        onToggleSettings={() => setSettingsOpen((v) => !v)}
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
                  void window.oatmeal.revealInFinder(selectedRecording.folderPath);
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
            <div className="delete-popover" role="dialog" aria-label="Confirm delete">
              <div className="delete-popover-title">Delete this recording?</div>
              <div className="delete-popover-sub">Audio stems will be moved to Trash.</div>
              <div className="delete-popover-actions">
                <button
                  type="button"
                  className="btn-ghost"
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

        {permNeedsAttention && (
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
            onUpdateTitle={(t) => void window.oatmeal.updateActiveTitle(t)}
            onStop={() => void handleToggleRecord()}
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
                  type="text"
                  className="title-input"
                  value={titleDraft}
                  placeholder="Untitled meeting"
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => void handleCommitTitle()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      setTitleDraft(selectedRecording.title);
                      e.currentTarget.blur();
                    }
                  }}
                />
              </header>

              <AudioPlayerCard
                recording={selectedRecording}
                seekCommand={seekCommand}
                onTimeChange={setPlaybackTimeSec}
              />

              {(() => {
                const progress = state.activeTranscriptions[selectedRecording.id];
                const notesJob = state.activeNotesJobs[selectedRecording.id];
                const isBusy =
                  Boolean(progress) &&
                  progress.status !== 'done' &&
                  progress.status !== 'error';
                const isGeneratingNotes = notesJob?.status === 'generating';
                const hasNotes = Boolean(selectedRecording.notes?.markdown?.trim());
                const segCount = selectedRecording.transcript?.segments.length ?? 0;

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
                                  void handleCopyActive();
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
                            {!editingNotes && !isGeneratingNotes && segCount > 0 && (
                              <button
                                type="button"
                                className={`transcript-action-btn ${!hasNotes ? 'primary' : ''}`}
                                onClick={(e) => {
                                  e.currentTarget.blur();
                                  void window.oatmeal.generateNotes(selectedRecording.id);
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
                                  void handleCopyActive();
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
                                  void window.oatmeal.transcribeRecording(selectedRecording.id);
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

                    {detailTab === 'notes' ? (
                      <NotesPanel
                        recording={selectedRecording}
                        notesJob={notesJob}
                        editing={editingNotes}
                        onSetEditing={setEditingNotes}
                        onSaveNotes={async (md) => {
                          await window.oatmeal.saveNotes(selectedRecording.id, md);
                        }}
                        onGenerateNotes={() =>
                          void window.oatmeal.generateNotes(selectedRecording.id)
                        }
                        onOpenSettings={() => setSettingsOpen(true)}
                        onSeekTo={(sec) =>
                          setSeekCommand({ sec, nonce: Date.now(), autoplay: true })
                        }
                      />
                    ) : (
                      <TranscriptPanel
                        recording={selectedRecording}
                        progress={progress}
                        currentTimeSec={playbackTimeSec}
                        onTranscribe={() =>
                          void window.oatmeal.transcribeRecording(selectedRecording.id)
                        }
                        onSeekTo={(sec) =>
                          setSeekCommand({ sec, nonce: Date.now(), autoplay: true })
                        }
                        onOpenSettings={() => setSettingsOpen(true)}
                        hideHeader
                      />
                    )}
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
              <h1 className="empty-title">Ready when your next call starts</h1>
              <p className="empty-body">
                Oatmeal automatically detects Google Meet calls and Slack Huddles, gives you a 5s
                heads-up, and captures both sides of the audio locally.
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
            </div>
          </div>
        )}
      </main>

      <SettingsPopover
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={state.settings}
        permissions={state.permissions}
        localModel={state.localModel}
        notesAgents={state.notesAgents}
        onUpdateSettings={handleUpdateSettings}
        onRequestPermission={(kind) => void window.oatmeal.requestPermission(kind)}
        onOpenFolder={() => void window.oatmeal.openRecordingsFolder()}
      />
    </div>
  );
};
