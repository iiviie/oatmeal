import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, RotateCw } from 'lucide-react';
import { AudioTrackMode, RecordingRecord } from '@shared/types';
import { buildMediaUrl, formatClock } from '../utils/format';

const SPEEDS = [1, 1.25, 1.5, 2] as const;

function resamplePeaks(peaks: number[], targetCount: number): number[] {
  if (!Array.isArray(peaks) || peaks.length === 0) {
    return new Array(targetCount).fill(0.08);
  }
  if (peaks.length <= targetCount) return peaks;
  const out: number[] = [];
  const bucketSize = peaks.length / targetCount;
  for (let i = 0; i < targetCount; i++) {
    const start = Math.floor(i * bucketSize);
    const end = Math.max(start + 1, Math.floor((i + 1) * bucketSize));
    let maxVal = 0;
    for (let j = start; j < end && j < peaks.length; j++) {
      if (peaks[j] > maxVal) maxVal = peaks[j];
    }
    out.push(maxVal);
  }
  return out;
}

interface AudioPlayerCardProps {
  recording: RecordingRecord;
  seekCommand?: { sec: number; nonce: number; autoplay?: boolean } | null;
  onTimeChange?: (sec: number) => void;
}

export const AudioPlayerCard: React.FC<AudioPlayerCardProps> = ({
  recording,
  seekCommand,
  onTimeChange,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveRef = useRef<HTMLDivElement | null>(null);

  const [track, setTrack] = useState<AudioTrackMode>('all');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(recording.durationSec || 0);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [showRemaining, setShowRemaining] = useState(true);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Determine available track files
  const trackAvailability = useMemo(
    () => ({
      all: Boolean(recording.files.mixed || recording.files.system || recording.files.mic),
      system: Boolean(recording.files.system),
      mic: Boolean(recording.files.mic),
    }),
    [recording.files]
  );

  // Reset playback state when switching to a different meeting
  useEffect(() => {
    setTrack(trackAvailability.all ? 'all' : trackAvailability.mic ? 'mic' : 'system');
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(recording.durationSec || 0);
    setHoverRatio(null);
  }, [recording.id, recording.durationSec, trackAvailability]);

  const activeFilePath = useMemo(() => {
    if (track === 'system' && recording.files.system) return recording.files.system;
    if (track === 'mic' && recording.files.mic) return recording.files.mic;
    return recording.files.mixed || recording.files.system || recording.files.mic;
  }, [track, recording.files]);

  const mediaUrl = useMemo(() => buildMediaUrl(activeFilePath), [activeFilePath]);

  const activePeaks = useMemo(() => {
    const raw =
      track === 'system'
        ? recording.peaks.system
        : track === 'mic'
          ? recording.peaks.mic
          : recording.peaks.all;
    return resamplePeaks(raw, 80);
  }, [track, recording.peaks]);

  // Keep playbackRate synced
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEEDS[speedIdx];
    }
  }, [speedIdx, mediaUrl]);

  // Sync external seek requests (e.g. clicking a transcript timestamp)
  useEffect(() => {
    if (!seekCommand) return;
    const audio = audioRef.current;
    if (!audio) return;
    const clamped = Math.max(0, Math.min(duration || seekCommand.sec, seekCommand.sec));
    audio.currentTime = clamped;
    setCurrentTime(clamped);
    onTimeChange?.(clamped);
    if (seekCommand.autoplay) {
      void audio.play();
    }
  }, [seekCommand, duration, onTimeChange]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !mediaUrl) return;
    if (audio.paused) {
      void audio.play();
    } else {
      audio.pause();
    }
  }, [mediaUrl]);

  const seekTo = useCallback(
    (sec: number) => {
      const audio = audioRef.current;
      const maxDur = audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
      const clamped = Math.max(0, Math.min(maxDur, sec));
      if (audio) {
        audio.currentTime = clamped;
      }
      setCurrentTime(clamped);
    },
    [duration]
  );

  const skipBy = useCallback(
    (delta: number) => {
      const audio = audioRef.current;
      const base = audio ? audio.currentTime : currentTime;
      seekTo(base + delta);
    },
    [currentTime, seekTo]
  );

  const switchTrack = useCallback(
    (next: AudioTrackMode) => {
      if (next === track) return;
      if (next === 'system' && !trackAvailability.system) return;
      if (next === 'mic' && !trackAvailability.mic) return;

      const audio = audioRef.current;
      const savedTime = audio ? audio.currentTime : currentTime;
      const wasPlaying = audio ? !audio.paused : false;

      setTrack(next);

      requestAnimationFrame(() => {
        const el = audioRef.current;
        if (!el) return;
        const restore = () => {
          el.currentTime = Math.min(savedTime, el.duration || savedTime);
          el.playbackRate = SPEEDS[speedIdx];
          if (wasPlaying) void el.play();
        };
        if (el.readyState >= 1) {
          restore();
        } else {
          el.addEventListener('loadedmetadata', restore, { once: true });
        }
      });
    },
    [track, trackAvailability, currentTime, speedIdx]
  );

  // Keyboard shortcuts (guarded against inputs!)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          (active as HTMLElement).isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.code === 'Space' || e.key.toLowerCase() === 'k') {
        if (e.repeat) return;
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        skipBy(-5);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        skipBy(5);
      } else if (e.key.toLowerCase() === 'j') {
        e.preventDefault();
        skipBy(-15);
      } else if (e.key.toLowerCase() === 'l') {
        e.preventDefault();
        skipBy(15);
      } else if (e.key === '1') {
        switchTrack('all');
      } else if (e.key === '2' && trackAvailability.system) {
        switchTrack('system');
      } else if (e.key === '3' && trackAvailability.mic) {
        switchTrack('mic');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay, skipBy, switchTrack, trackAvailability]);

  const computeRatioFromPointer = (clientX: number): number => {
    const rect = waveRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    const ratio = computeRatioFromPointer(e.clientX);
    setHoverRatio(ratio);
    seekTo(ratio * duration);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ratio = computeRatioFromPointer(e.clientX);
    setHoverRatio(ratio);
    if (isDragging) {
      seekTo(ratio * duration);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDragging) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      setIsDragging(false);
    }
  };

  const progressRatio = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;
  const remainingSec = Math.max(0, duration - currentTime);
  const currentSpeed = SPEEDS[speedIdx];

  return (
    <div className="player-card">
      <audio
        ref={audioRef}
        src={mediaUrl || undefined}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onTimeUpdate={(e) => {
          if (!isDragging) {
            const t = e.currentTarget.currentTime;
            setCurrentTime(t);
            onTimeChange?.(t);
          }
        }}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
      />

      <div
        ref={waveRef}
        className="waveform-wrap"
        role="slider"
        aria-label="Audio scrubber"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(currentTime)}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          if (!isDragging) setHoverRatio(null);
        }}
      >
        <div
          className="waveform-bars"
          style={{ gridTemplateColumns: `repeat(${activePeaks.length}, minmax(0, 1fr))` }}
        >
          {activePeaks.map((amp, idx) => {
            const barPos = (idx + 0.5) / activePeaks.length;
            const isPlayed = barPos <= progressRatio;
            const isPreview =
              hoverRatio !== null &&
              !isPlayed &&
              barPos <= hoverRatio &&
              barPos >= progressRatio;
            const heightPx = Math.max(4, Math.round(amp * 46));
            return (
              <span
                key={idx}
                className={`wave-bar ${isPlayed ? 'played' : isPreview ? 'preview' : ''}`}
                style={{ height: `${heightPx}px` }}
              />
            );
          })}
        </div>

        {hoverRatio !== null && duration > 0 && (
          <>
            <span className="wave-hover-line" style={{ left: `${hoverRatio * 100}%` }} />
            <span
              className="wave-hover-pill tabular"
              style={{ left: `${Math.max(6, Math.min(94, hoverRatio * 100))}%` }}
            >
              {formatClock(hoverRatio * duration)}
            </span>
          </>
        )}
      </div>

      <div className="time-row">
        <span className="tabular">{formatClock(currentTime)}</span>
        <button
          type="button"
          className="time-remaining-btn tabular"
          onClick={(e) => {
            e.currentTarget.blur();
            setShowRemaining((v) => !v);
          }}
          title="Toggle remaining / total duration"
        >
          {showRemaining ? `-${formatClock(remainingSec)}` : formatClock(duration)}
        </button>
      </div>

      <div className="transport-row">
        <button
          type="button"
          className={`speed-pill tabular ${currentSpeed > 1 ? 'boosted' : ''}`}
          onClick={(e) => {
            e.currentTarget.blur();
            setSpeedIdx((i) => (i + 1) % SPEEDS.length);
          }}
          title="Cycle playback speed"
        >
          {currentSpeed}×
        </button>

        <div className="transport-center">
          <button
            type="button"
            className="skip-btn"
            onClick={(e) => {
              e.currentTarget.blur();
              skipBy(-15);
            }}
            title="Back 15s (J)"
          >
            <RotateCcw size={17} strokeWidth={1.8} />
          </button>

          <button
            type="button"
            className="play-btn"
            onClick={(e) => {
              e.currentTarget.blur();
              togglePlay();
            }}
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
          >
            {isPlaying ? (
              <Pause size={16} fill="currentColor" strokeWidth={0} />
            ) : (
              <Play size={16} fill="currentColor" strokeWidth={0} className="play-icon-nudge" />
            )}
          </button>

          <button
            type="button"
            className="skip-btn"
            onClick={(e) => {
              e.currentTarget.blur();
              skipBy(15);
            }}
            title="Forward 15s (L)"
          >
            <RotateCw size={17} strokeWidth={1.8} />
          </button>
        </div>

        <div className="stem-segmented" role="group" aria-label="Audio track stem">
          <button
            type="button"
            className={`stem-btn ${track === 'all' ? 'active' : ''}`}
            disabled={!trackAvailability.all}
            onClick={(e) => {
              e.currentTarget.blur();
              switchTrack('all');
            }}
            title="Full meeting audio (1)"
          >
            All
          </button>
          <button
            type="button"
            className={`stem-btn ${track === 'system' ? 'active' : ''}`}
            disabled={!trackAvailability.system}
            onClick={(e) => {
              e.currentTarget.blur();
              switchTrack('system');
            }}
            title={
              trackAvailability.system
                ? 'Call / system audio stem (2)'
                : 'No system audio stem recorded'
            }
          >
            System
          </button>
          <button
            type="button"
            className={`stem-btn ${track === 'mic' ? 'active' : ''}`}
            disabled={!trackAvailability.mic}
            onClick={(e) => {
              e.currentTarget.blur();
              switchTrack('mic');
            }}
            title={trackAvailability.mic ? 'Your microphone stem (3)' : 'No microphone stem'}
          >
            Mic
          </button>
        </div>
      </div>
    </div>
  );
};
