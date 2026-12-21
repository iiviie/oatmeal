import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, RefreshCw, Sparkles } from 'lucide-react';
import { RecordingRecord, TranscriptSegment, TranscriptionProgress } from '@shared/types';
import { formatClock } from '../utils/format';

interface TranscriptPanelProps {
  recording: RecordingRecord;
  progress?: TranscriptionProgress;
  currentTimeSec: number;
  onTranscribe: () => void;
  onSeekTo: (sec: number) => void;
  onOpenSettings: () => void;
  hideHeader?: boolean;
}

interface TranscriptTurnProps {
  seg: TranscriptSegment;
  isActive: boolean;
  onSeekTo: (sec: number) => void;
}

// Memoized: playback ticks re-render the panel, and long meetings have thousands of turns.
const TranscriptTurn = memo(function TranscriptTurn({ seg, isActive, onSeekTo }: TranscriptTurnProps) {
  return (
    <div
      className={`transcript-turn ${isActive ? 'active' : ''}`}
      data-segment-id={seg.id}
      aria-current={isActive ? 'true' : undefined}
    >
      <div className="transcript-turn-meta">
        <span className={`speaker-label ${seg.speaker === 'them' ? 'them' : 'you'}`}>
          {seg.speaker === 'you' ? 'You' : 'Them'}
        </span>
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
      </div>
      <p className="transcript-turn-text">{seg.text}</p>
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

      {isBusy && progress && (
        <div className="transcript-progress-card">
          <div className="transcript-progress-row">
            <span className="transcript-spinner" />
            <span className="transcript-progress-text" role="status">
              {progress.detail || 'Transcribing meeting audio…'}
            </span>
            {typeof progress.progressPct === 'number' && (
              <span className="transcript-progress-pct tabular">{Math.round(progress.progressPct)}%</span>
            )}
          </div>
          {typeof progress.progressPct === 'number' && (
            <div className="transcript-bar-track">
              <div
                className="transcript-bar-fill"
                style={{ width: `${Math.max(4, Math.min(100, progress.progressPct))}%` }}
              />
            </div>
          )}
        </div>
      )}

      {progress?.status === 'error' && (
        <div className="transcript-error-card" role="alert">
          <div className="transcript-error-msg">
            {progress.error || 'Transcription failed.'}
          </div>
          <div className="transcript-error-actions">
            <button type="button" className="subtle-chip-btn" onClick={onTranscribe}>
              Retry
            </button>
            <button type="button" className="subtle-chip-btn" onClick={onOpenSettings}>
              Transcription settings
            </button>
          </div>
        </div>
      )}

      {!isBusy && transcript && transcript.segments.length > 0 && (
        <div className="transcript-list" ref={listRef}>
          {transcript.segments.map((seg) => {
            const isActive =
              currentTimeSec > 0.05 &&
              currentTimeSec >= seg.startSec &&
              currentTimeSec <= seg.endSec + 0.35;
            return (
              <TranscriptTurn key={seg.id} seg={seg} isActive={isActive} onSeekTo={seekTo} />
            );
          })}
        </div>
      )}

      {!isBusy && transcript && transcript.segments.length === 0 && (
        <div className="transcript-empty-card">
          <div className="future-title">No speech detected in this recording</div>
          <p className="future-sub">
            If your mic or system audio was silent, check permissions in Settings and re-transcribe.
          </p>
        </div>
      )}

      {!isBusy && !transcript && progress?.status !== 'error' && (
        <div className="transcript-empty-card">
          <div className="future-title">No transcript yet</div>
          <p className="future-sub">
            Separates your mic (<strong>You</strong>) from meeting audio (<strong>Them</strong>)
            locally on Apple Silicon. Click <strong>Transcribe</strong> to run now.
          </p>
        </div>
      )}
    </section>
  );
};
