import React, { useState } from 'react';
import { Check, Copy, RefreshCw, Sparkles } from 'lucide-react';
import { RecordingRecord, TranscriptionProgress } from '@shared/types';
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

export const TranscriptPanel: React.FC<TranscriptPanelProps> = ({
  recording,
  progress,
  currentTimeSec,
  onTranscribe,
  onSeekTo,
  onOpenSettings,
  hideHeader = false,
}) => {
  const [copied, setCopied] = useState(false);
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
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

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
                {copied ? <Check size={13} strokeWidth={2} /> : <Copy size={13} strokeWidth={1.75} />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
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
            <span className="transcript-progress-text">
              {progress.detail || 'Transcribing meeting audio…'}
            </span>
            {typeof progress.progressPct === 'number' && (
              <span className="transcript-progress-pct tabular">{progress.progressPct}%</span>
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
        <div className="transcript-error-card">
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
        <div className="transcript-list">
          {transcript.segments.map((seg) => {
            const isActive =
              currentTimeSec > 0.05 &&
              currentTimeSec >= seg.startSec &&
              currentTimeSec <= seg.endSec + 0.35;
            return (
              <div
                key={seg.id}
                className={`transcript-turn ${isActive ? 'active' : ''}`}
              >
                <div className="transcript-turn-meta">
                  <span
                    className={`speaker-label ${seg.speaker === 'them' ? 'them' : 'you'}`}
                  >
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
                  >
                    {formatClock(seg.startSec)}
                  </button>
                </div>
                <p className="transcript-turn-text">{seg.text}</p>
              </div>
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
          <div className="future-title">Full Hinglish &amp; English transcript ready</div>
          <p className="future-sub">
            Separates your mic (<strong>You</strong>) from meeting audio (<strong>Them</strong>)
            locally on Apple Silicon. Click <strong>Transcribe</strong> to run now.
          </p>
        </div>
      )}
    </section>
  );
};
