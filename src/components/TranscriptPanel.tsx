import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, RefreshCw, Sparkles } from 'lucide-react';
import { RecordingRecord, TranscriptSegment, TranscriptionProgress, TranscriptionSetup } from '@shared/types';
import { formatClock } from '../utils/format';

interface TranscriptPanelProps {
  recording: RecordingRecord;
  progress?: TranscriptionProgress;
  currentTimeSec: number;
  onTranscribe: () => void;
  onSeekTo: (sec: number) => void;
  onOpenSettings: () => void;
  hideHeader?: boolean;
  setup?: TranscriptionSetup;
}

interface TranscriptTurnProps {
  seg: TranscriptSegment;
  isActive: boolean;
  startsTurn: boolean;
  onSeekTo: (sec: number) => void;
}

// Memoized: playback ticks re-render the panel, and long meetings have thousands of turns.
const TranscriptTurn = memo(function TranscriptTurn({
  seg,
  isActive,
  startsTurn,
  onSeekTo,
}: TranscriptTurnProps) {
  return (
    <div
      className={`transcript-turn ${seg.speaker} ${startsTurn ? 'starts' : ''} ${isActive ? 'active' : ''}`}
      data-segment-id={seg.id}
      aria-current={isActive ? 'true' : undefined}
    >
      <button
        type="button"
        className="turn-timestamp tabular"
        onClick={(e) => {
          e.currentTarget.blur();
          onSeekTo(seg.startSec);
        }}
        title={`Jump to ${formatClock(seg.startSec)}`}
        aria-label={`Jump to ${formatClock(seg.startSec)}`}
      >
        {formatClock(seg.startSec)}
      </button>
      <div className="transcript-turn-body">
        <span className={startsTurn ? `speaker-label ${seg.speaker}` : 'sr-only'}>
          {seg.speaker === 'you' ? 'You' : 'Them'}
        </span>
        <p className="transcript-turn-text">{seg.text}</p>
      </div>
    </div>
  );
});

export const TranscriptPanel: React.FC<TranscriptPanelProps> = ({
  recording,
  progress,
  currentTimeSec,
  onTranscribe,
  onSeekTo,
  onOpenSettings,
  hideHeader = false,
  setup,
}) => {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const listRef = useRef<HTMLDivElement>(null);
  const lastActiveRef = useRef<Element | null>(null);
  const transcript = recording.transcript;
  const isBusy =
    Boolean(progress) &&
    progress!.status !== 'done' &&
    progress!.status !== 'error';

  const isSettingUp = setup?.stage === 'installing-runtime' || setup?.stage === 'downloading-model';
  const needsSetup = progress?.status === 'downloading-model' || progress?.status === 'preparing';
  const showSetup = isSettingUp && (isBusy ? needsSetup : !transcript);
  const setupDetail =
    setup?.stage === 'installing-runtime'
      ? 'Installing the transcription engine…'
      : 'Downloading the speech model…';
  const busyDetail = showSetup
    ? setup?.detail || progress?.detail || setupDetail
    : progress?.detail || 'Transcribing meeting audio…';
  const busyPct = showSetup ? (setup?.progressPct ?? progress?.progressPct) : progress?.progressPct;
  const isFirstTimeStep = showSetup || (isBusy && progress?.status === 'downloading-model');
  const jobFailed = progress?.status === 'error';
  const setupFailed = !isBusy && !jobFailed && !transcript && setup?.stage === 'error';

  const handleCopy = async () => {
    if (!transcript || transcript.segments.length === 0) return;
    const text = transcript.segments
      .map(
        (s) =>
          `[${formatClock(s.startSec)}] ${s.speaker === 'you' ? 'You' : 'Them'}: ${s.text}`
      )
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
    clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopyState('idle'), 1800);
  };

  useEffect(() => () => clearTimeout(copyTimerRef.current), []);

  const onSeekToRef = useRef(onSeekTo);
  useEffect(() => {
    onSeekToRef.current = onSeekTo;
  });
  const seekTo = useCallback((sec: number) => onSeekToRef.current(sec), []);

  // Follow playback only while the previous active turn is on screen, so scrolling away wins.
  useEffect(() => {
    const active = listRef.current?.querySelectorAll('.transcript-turn.active');
    const next = active?.[active.length - 1];
    const prev = lastActiveRef.current;
    if (!next || next === prev) return;
    lastActiveRef.current = next;
    if (!prev?.isConnected) return;
    const rect = prev.getBoundingClientRect();
    if (rect.bottom <= 0 || rect.top >= window.innerHeight) return;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    next.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [currentTimeSec]);

  return (
    <section className={hideHeader ? 'transcript-body' : 'transcript-section'} aria-label="Meeting transcript">
      {!hideHeader && (
        <div className="transcript-head">
          <div className="transcript-head-left">
            <h2 className="transcript-heading">Transcript</h2>
            {transcript && (
              <span className="transcript-model-tag">{transcript.modelLabel}</span>
            )}
          </div>

          <div className="transcript-head-actions">
            {transcript && transcript.segments.length > 0 && (
              <button
                type="button"
                className="transcript-action-btn"
                onClick={(e) => {
                  e.currentTarget.blur();
                  void handleCopy();
                }}
                title="Copy full transcript"
              >
                {copyState === 'copied' ? <Check size={13} strokeWidth={2} /> : <Copy size={13} strokeWidth={1.75} />}
                <span>{copyState === 'copied' ? 'Copied' : copyState === 'failed' ? 'Copy failed' : 'Copy'}</span>
              </button>
            )}

            {!isBusy && (
              <button
                type="button"
                className={`transcript-action-btn ${!transcript ? 'primary' : ''}`}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onTranscribe();
                }}
                title="Transcribe audio with speaker attribution (You / Them)"
              >
                {transcript ? (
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
          </div>
        </div>
      )}

      {(isBusy || (showSetup && !jobFailed)) && (
        <div className="transcript-progress-card">
          <div className="transcript-progress-row">
            <span className="transcript-spinner" />
            <span className="transcript-progress-text" role="status">
              {busyDetail}
            </span>
            {typeof busyPct === 'number' && (
              <span className="transcript-progress-pct tabular">{Math.round(busyPct)}%</span>
            )}
          </div>
          {typeof busyPct === 'number' && (
            <div
              className="transcript-bar-track"
              role="progressbar"
              aria-label={isFirstTimeStep ? 'Transcription setup' : 'Transcription'}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(Math.max(0, Math.min(100, busyPct)))}
            >
              <div
                className="transcript-bar-fill"
                style={{ width: `${Math.max(4, Math.min(100, busyPct))}%` }}
              />
            </div>
          )}
          {isFirstTimeStep && (
            <p className="future-sub" style={{ margin: 0 }}>
              This happens once. Your recording is already saved.
            </p>
          )}
        </div>
      )}

      {(jobFailed || setupFailed) && (
        <div className="transcript-error-card" role="alert">
          <div className="transcript-error-msg">
            {jobFailed
              ? progress?.error || 'Transcription failed. Your recording is safe.'
              : setup?.error || 'Transcription could not be set up. Your recording is safe.'}
          </div>
          <div className="transcript-error-actions">
            <button type="button" className="subtle-chip-btn" onClick={onTranscribe}>
              Try again
            </button>
            <button type="button" className="subtle-chip-btn" onClick={onOpenSettings}>
              Settings
            </button>
          </div>
        </div>
      )}

      {!isBusy && transcript && transcript.segments.length > 0 && (
        <div className="transcript-list" ref={listRef}>
          {transcript.segments.map((seg, i) => {
            const isActive =
              currentTimeSec > 0.05 &&
              currentTimeSec >= seg.startSec &&
              currentTimeSec <= seg.endSec + 0.35;
            return (
              <TranscriptTurn
                key={seg.id}
                seg={seg}
                isActive={isActive}
                startsTurn={transcript.segments[i - 1]?.speaker !== seg.speaker}
                onSeekTo={seekTo}
              />
            );
          })}
        </div>
      )}

      {!isBusy && transcript && transcript.segments.length === 0 && (
        <div className="transcript-empty-card">
          <div className="future-title">No speech found</div>
          <p className="future-sub">
            If someone was talking, check permissions in Settings.
          </p>
        </div>
      )}

      {!isBusy && !showSetup && !transcript && !jobFailed && !setupFailed && (
        <div className="transcript-empty-card">
          <div className="future-title">No transcript yet</div>
          {setup?.stage === 'idle' && (
            <p className="future-sub">The first time also downloads what it needs.</p>
          )}
          <div className="notes-empty-actions">
            <button
              type="button"
              className="notes-empty-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                onTranscribe();
              }}
            >
              <Sparkles size={13} strokeWidth={1.8} />
              <span>Transcribe</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
