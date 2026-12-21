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
  const [elapsed, setElapsed] = useState(() =>
    Math.floor(Math.max(recording.elapsedSec || 0, (Date.now() - recording.startedAt) / 1000, 0))
  );

  const micBarRef = useRef<HTMLDivElement | null>(null);
  const sysBarRef = useRef<HTMLDivElement | null>(null);
  const titleFocused = useRef(false);
  const titleDirty = useRef(false);
  const titleEdited = useRef(false);
  const titleAtFocus = useRef(recording.title);
  const saveTitle = useRef<() => void>(() => {});
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [stopping, setStopping] = useState(false);
  const targetLevels = useRef({ mic: 0, sys: 0 });
  const smoothLevels = useRef({ mic: 0.015, sys: 0.015 });

  // A new recording can start while this view stays mounted
  useEffect(() => {
    titleDirty.current = false;
    titleEdited.current = false;
    titleAtFocus.current = recording.title;
    setTitleDraft(recording.title);
    if (stopTimer.current) clearTimeout(stopTimer.current);
    stopTimer.current = null;
    setStopping(false);
  }, [recording.id]);

  // A detected meeting title may arrive while the user is typing their own
  useEffect(() => {
    if (!titleFocused.current && !titleDirty.current) setTitleDraft(recording.title);
  }, [recording.id, recording.title]);

  // Draws only while the bars are moving, straight to the DOM to avoid re-rendering
  useEffect(() => {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let rafId = 0;
    let lastDraw = 0;
    let lastLevelAt = Date.now();

    const ease = (from: number, target: number) => {
      const next = reduceMotion.matches
        ? target
        : target > from
          ? from * 0.35 + target * 0.65
          : from * 0.8 + target * 0.2;
      return Math.abs(next - target) < 0.002 ? target : next;
    };
    const toScale = (level: number) => Math.max(0.015, Math.min(1, level || 0));

    const tick = (now: number) => {
      rafId = 0;
      const tMic = toScale(targetLevels.current.mic);
      const tSys = toScale(targetLevels.current.sys);
      const smooth = smoothLevels.current;
      if (now - lastDraw >= 33) {
        lastDraw = now;
        smooth.mic = ease(smooth.mic, tMic);
        smooth.sys = ease(smooth.sys, tSys);
        if (micBarRef.current) {
          micBarRef.current.style.transform = `scaleX(${smooth.mic.toFixed(3)})`;
        }
        if (sysBarRef.current) {
          sysBarRef.current.style.transform = `scaleX(${smooth.sys.toFixed(3)})`;
        }
      }
      if (smooth.mic !== tMic || smooth.sys !== tSys) schedule();
    };
    const schedule = () => {
      if (!rafId) rafId = requestAnimationFrame(tick);
    };

    const unsub = window.oatmeal.onAudioLevels((levels: AudioLevels) => {
      lastLevelAt = Date.now();
      targetLevels.current.mic = levels.mic;
      targetLevels.current.sys = levels.system;
      if (Number.isFinite(levels.elapsedSec)) setElapsed(Math.floor(levels.elapsedSec));
      schedule();
    });

    // Drop the bars if levels stop arriving, rather than freezing mid-meter
    const staleTimer = setInterval(() => {
      if (Date.now() - lastLevelAt < 1000) return;
      targetLevels.current.mic = 0;
      targetLevels.current.sys = 0;
      schedule();
    }, 1000);

    return () => {
      unsub();
      clearInterval(staleTimer);
      cancelAnimationFrame(rafId);
    };
  }, []);

  saveTitle.current = () => {
    if (!titleDirty.current) return;
    titleDirty.current = false;
    const trimmed = titleDraft.trim() || 'Untitled recording';
    if (trimmed !== recording.title) onUpdateTitle(trimmed);
  };

  // Save while typing too: an automatic stop unmounts this view without a blur
  useEffect(() => {
    if (!titleDirty.current || !titleDraft.trim()) return;
    const timer = setTimeout(() => saveTitle.current(), 500);
    return () => clearTimeout(timer);
  }, [titleDraft]);

  useEffect(
    () => () => {
      if (stopTimer.current) clearTimeout(stopTimer.current);
    },
    []
  );

  const commitTitle = () => {
    titleFocused.current = false;
    if (titleDirty.current) {
      setTitleDraft(titleDraft.trim() || 'Untitled recording');
      saveTitle.current();
    } else {
      setTitleDraft(recording.title);
    }
  };

  const handleStop = () => {
    if (stopTimer.current) return;
    setStopping(true);
    // Re-enable if the recording is somehow still running, so it can always be stopped
    stopTimer.current = setTimeout(() => {
      stopTimer.current = null;
      setStopping(false);
    }, 10_000);
    onStop();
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
            aria-label="Recording title"
            onFocus={() => {
              titleFocused.current = true;
              titleAtFocus.current = recording.title;
              titleEdited.current = false;
            }}
            onChange={(e) => {
              titleDirty.current = true;
              titleEdited.current = true;
              setTitleDraft(e.target.value);
            }}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              } else if (e.key === 'Escape') {
                titleDirty.current = false;
                e.currentTarget.blur();
                if (titleEdited.current) {
                  setTitleDraft(titleAtFocus.current);
                  onUpdateTitle(titleAtFocus.current);
                }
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
              disabled={stopping}
              onClick={(e) => {
                e.currentTarget.blur();
                handleStop();
              }}
            >
              <Square size={11} fill="currentColor" strokeWidth={0} />
              <span>{stopping ? 'Stopping…' : 'Stop recording'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
