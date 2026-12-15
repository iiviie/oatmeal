import React, { useEffect, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import { ActiveRecordingState, AudioLevels } from '@shared/types';
import { formatClock, formatTimeOfDay, getSourceLabel } from '../utils/format';
import { SourceIcon } from './SourceIcon';

interface LiveRecordingViewProps {
  recording: ActiveRecordingState;
  onUpdateTitle: (title: string) => void;
  onStop: () => void;
}

export const LiveRecordingView: React.FC<LiveRecordingViewProps> = ({
  recording,
  onUpdateTitle,
  onStop,
}) => {
  const [titleDraft, setTitleDraft] = useState(recording.title);
  const [elapsed, setElapsed] = useState(recording.elapsedSec);

  const micBarRef = useRef<HTMLDivElement | null>(null);
  const sysBarRef = useRef<HTMLDivElement | null>(null);
  const targetLevels = useRef({ mic: 0, sys: 0 });
  const smoothLevels = useRef({ mic: 0.015, sys: 0.015 });

  useEffect(() => {
    setTitleDraft(recording.title);
  }, [recording.id, recording.title]);

  // Smooth ~30fps RAF loop updating CSS scaleX directly on DOM refs (zero React 60fps churn)
  useEffect(() => {
    const unsub = window.oatmeal.onAudioLevels((levels: AudioLevels) => {
      targetLevels.current.mic = levels.mic;
      targetLevels.current.sys = levels.system;
      setElapsed(levels.elapsedSec);
    });

    let rafId = 0;
    let lastDraw = 0;

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      if (now - lastDraw < 33) return;
      lastDraw = now;

      const tMic = Math.max(0.015, Math.min(1, targetLevels.current.mic));
      const tSys = Math.max(0.015, Math.min(1, targetLevels.current.sys));

      smoothLevels.current.mic =
        tMic > smoothLevels.current.mic
          ? smoothLevels.current.mic * 0.35 + tMic * 0.65
          : smoothLevels.current.mic * 0.8 + tMic * 0.2;

      smoothLevels.current.sys =
        tSys > smoothLevels.current.sys
          ? smoothLevels.current.sys * 0.35 + tSys * 0.65
          : smoothLevels.current.sys * 0.8 + tSys * 0.2;

      if (micBarRef.current) {
        micBarRef.current.style.transform = `scaleX(${smoothLevels.current.mic.toFixed(3)})`;
      }
      if (sysBarRef.current) {
        sysBarRef.current.style.transform = `scaleX(${smoothLevels.current.sys.toFixed(3)})`;
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      unsub();
      cancelAnimationFrame(rafId);
    };
  }, []);

  const commitTitle = () => {
    const trimmed = titleDraft.trim() || 'Untitled recording';
    setTitleDraft(trimmed);
    if (trimmed !== recording.title) {
      onUpdateTitle(trimmed);
    }
  };

  return (
    <div className="detail-scroll">
      <div className="detail-column">
        <div className="detail-header">
          <div className="detail-eyebrow">
            <span className="source-pill">
              <SourceIcon source={recording.source} size={12} />
              <span>{getSourceLabel(recording.source)}</span>
            </span>
            <span className="detail-meta-text tabular">
              Started {formatTimeOfDay(recording.startedAt)}
              {recording.meetingCode ? ` · ${recording.meetingCode}` : ''}
            </span>
          </div>

          <input
            type="text"
            className="title-input"
            value={titleDraft}
            placeholder="Untitled meeting"
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              } else if (e.key === 'Escape') {
                setTitleDraft(recording.title);
                e.currentTarget.blur();
              }
            }}
          />
        </div>

        <div className="live-card">
          <div className="live-card-head">
            <span className="live-status-pill">
              <span className="record-dot pulsing" />
              <span>Recording in progress</span>
            </span>
            <span className="live-timer tabular">{formatClock(elapsed)}</span>
          </div>

          <div className="meters-box">
            <div className="meter-row" title={recording.micDevice || 'Microphone'}>
              <span className="meter-label">You</span>
              <div className="meter-track">
                <div ref={micBarRef} className="meter-fill you" />
              </div>
              <span className={`meter-status ${recording.micActive ? '' : 'warn'}`}>
                {recording.micActive ? 'Mic active' : 'No mic'}
              </span>
            </div>

            <div className="meter-row" title="System / call audio tap">
              <span className="meter-label call">Call</span>
              <div className="meter-track">
                <div ref={sysBarRef} className="meter-fill call" />
              </div>
              <span className={`meter-status ${recording.systemActive ? '' : 'warn'}`}>
                {recording.systemActive ? 'System tap' : 'No access'}
              </span>
            </div>
          </div>

          <div className="live-actions">
            <span className="live-hint">
              {recording.autoTriggered
                ? 'Stops automatically when the meeting ends.'
                : 'Pure System and Mic stems are saving locally.'}
            </span>
            <button
              type="button"
              className="stop-recording-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                onStop();
              }}
            >
              <Square size={11} fill="currentColor" strokeWidth={0} />
              <span>Stop recording</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
