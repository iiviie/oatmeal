import React, { memo, useCallback, useEffect, useRef } from 'react';
import { RecordingRecord, TranscriptSegment, TranscriptionProgress, TranscriptionSetup } from '@shared/types';
import { formatClock } from '../utils/format';

interface TranscriptPanelProps {
  recording: RecordingRecord;
  progress?: TranscriptionProgress;
  currentTimeSec: number;
  onTranscribe: () => void;
  onSeekTo: (sec: number) => void;
  onOpenSettings: () => void;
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
      <span className={startsTurn ? `speaker-label ${seg.speaker}` : 'speaker-label'}>
        <span className={startsTurn ? undefined : 'sr-only'}>
          {seg.speaker === 'you' ? 'You' : 'Them'}
        </span>
      </span>
      <p className="transcript-turn-text">{seg.text}</p>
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
  );
});

export const TranscriptPanel: React.FC<TranscriptPanelProps> = ({
  recording,
  progress,
  currentTimeSec,
  onTranscribe,
  onSeekTo,
  onOpenSettings,
  setup,
}) => {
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
    <section aria-label="Meeting transcript">
      {(isBusy || (showSetup && !jobFailed)) && (
        <div className="panel-note">
          <div className="panel-note-row">
            <span className="spinner" />
            <span className="grow" role="status">
              {busyDetail}
            </span>
            {typeof busyPct === 'number' && (
              <span className="panel-note-sub tabular">{Math.round(busyPct)}%</span>
            )}
          </div>
          {typeof busyPct === 'number' && (
            <div
              className="progress"
              role="progressbar"
              aria-label={isFirstTimeStep ? 'Transcription setup' : 'Transcription'}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(Math.max(0, Math.min(100, busyPct)))}
            >
              <span style={{ width: `${Math.max(4, Math.min(100, busyPct))}%` }} />
            </div>
          )}
          {isFirstTimeStep && (
            <p className="panel-note-sub">This happens once. Your recording is already saved.</p>
          )}
        </div>
      )}

      {(jobFailed || setupFailed) && (
        <div className="panel-note error" role="alert">
          <div>
            {jobFailed
              ? progress?.error || 'Transcription failed. Your recording is safe.'
              : setup?.error || 'Transcription could not be set up. Your recording is safe.'}
          </div>
          <div className="button-row">
            <button type="button" className="btn" onClick={onTranscribe}>
              Try again
            </button>
            <button type="button" className="btn plain" onClick={onOpenSettings}>
              Settings
            </button>
          </div>
        </div>
      )}

      {!isBusy && transcript && transcript.segments.length > 0 && (
        <div ref={listRef}>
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
        <div className="panel-empty">
          <p className="empty-body">No one spoke, or the sound was not captured.</p>
          <button type="button" className="btn" onClick={onTranscribe}>
            Transcribe again
          </button>
        </div>
      )}

      {!isBusy && !showSetup && !transcript && !jobFailed && !setupFailed && (
        <div className="panel-empty">
          <span className="sr-only">No transcript yet</span>
          <button
            type="button"
            className="btn primary"
            onClick={(e) => {
              e.currentTarget.blur();
              onTranscribe();
            }}
          >
            Transcribe
          </button>
          {setup?.stage === 'idle' && (
            <p className="empty-body">The first time also downloads what it needs.</p>
          )}
        </div>
      )}
    </section>
  );
};
