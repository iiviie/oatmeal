import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, RotateCw } from 'lucide-react';
import { AudioTrackMode, RecordingRecord, TranscriptSegment } from '@shared/types';
import { buildMediaUrl, formatClock } from '../utils/format';

const SPEEDS = [1, 1.25, 1.5, 2] as const;

function finitePositive(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
}

export function clampSeek(sec: number, durationSec: number): number {
  if (!Number.isFinite(sec)) return 0;
  const max = finitePositive(durationSec);
  return Math.max(0, max > 0 ? Math.min(max, sec) : sec);
}

export function resamplePeaks(peaks: number[], targetCount: number): number[] {
  if (!Array.isArray(peaks) || peaks.length === 0) {
    return new Array(targetCount).fill(0.08);
  }
  if (peaks.length <= targetCount) {
    return peaks.map((p) => (Number.isFinite(p) ? Math.max(0, Math.min(1, p)) : 0));
  }
  const out: number[] = [];
  const bucketSize = peaks.length / targetCount;
  for (let i = 0; i < targetCount; i++) {
    const start = Math.floor(i * bucketSize);
    const end = Math.max(start + 1, Math.floor((i + 1) * bucketSize));
    let maxVal = 0;
    for (let j = start; j < end && j < peaks.length; j++) {
      if (peaks[j] > maxVal) maxVal = peaks[j];
    }
    out.push(Math.min(1, maxVal));
  }
  return out;
}

/** Who speaks most under each waveform bar, as runs of [speaker, first bar, bars]. */
export function voiceRuns(
  segments: TranscriptSegment[],
  duration: number,
  bars: number
): Array<[string, number, number]> {
  if (!(duration > 0) || bars < 1) return [];
  const talk: Array<Map<string, number>> = Array.from({ length: bars }, () => new Map());
  for (const { speaker, startSec, endSec } of segments) {
    const from = Math.max(0, (startSec / duration) * bars);
    const to = Math.min(bars, (endSec / duration) * bars);
    for (let bar = Math.floor(from); bar < to; bar++) {
      const share = Math.min(to, bar + 1) - Math.max(from, bar);
      talk[bar].set(speaker, (talk[bar].get(speaker) ?? 0) + share);
    }
  }
  const runs: Array<[string, number, number]> = [];
  talk.forEach((shares, bar) => {
    const [top, share] = [...shares].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
    // A sliver of speech would otherwise paint over the pause around it
    if (share < 0.25) return;
    const last = runs[runs.length - 1];
    if (last && last[0] === top && last[1] + last[2] === bar) last[2] += 1;
    else runs.push([top, bar, 1]);
  });
  return runs;
}

const VoiceLane = memo(function VoiceLane({
  segments,
  track,
  duration,
  bars,
}: {
  segments?: TranscriptSegment[];
  track: AudioTrackMode;
  duration: number;
  bars: number;
}) {
  const runs = useMemo(() => {
    const heard = (segments ?? []).filter(
      (s) => track === 'all' || (s.speaker === 'you') === (track === 'mic')
    );
    return voiceRuns(heard, duration, bars);
  }, [segments, track, duration, bars]);
  if (runs.length === 0) return null;
  return (
    <svg
      className="voice-lane"
      viewBox={`0 0 ${bars} 1`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {runs.map(([speaker, bar, length]) => (
        <rect key={bar} className={speaker} x={bar} y={0} width={length} height={1} />
      ))}
    </svg>
  );
});

interface AudioPlayerCardProps {
  recording: RecordingRecord;
  seekCommand?: { sec: number; nonce: number; autoplay?: boolean } | null;
  onTimeChange?: (sec: number) => void;
  collapsed?: boolean;
  /** Tall enough for the waveform to have its own row */
  tall?: boolean;
  /** The drag edge */
  resizer?: React.ReactNode;
}

export const AudioPlayerCard: React.FC<AudioPlayerCardProps> = ({
  recording,
  seekCommand,
  onTimeChange,
  collapsed = false,
  tall = false,
  resizer,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveRef = useRef<HTMLDivElement | null>(null);
  const positionRef = useRef(0);
  const playingRef = useRef(false);
  const draggingRef = useRef(false);
  // Position and play state to restore once a newly selected file has loaded
  const resumeRef = useRef<{ sec: number; play: boolean } | null>(null);
  const sourceRef = useRef<{ id: string; url: string } | null>(null);
  const tabbingRef = useRef(false);
  const handledSeekRef = useRef<number | null>(null);

  const [track, setTrack] = useState<AudioTrackMode>('all');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(finitePositive(recording.durationSec));
  const [speedIdx, setSpeedIdx] = useState(0);
  const [showRemaining, setShowRemaining] = useState(true);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  // One bar every 4px, whatever the width
  const [barCount, setBarCount] = useState(160);
  useEffect(() => {
    const el = waveRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setBarCount(Math.max(20, Math.floor(entry.contentRect.width / 4)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Determine available track files
  const trackAvailability = useMemo(
    () => ({
      all: Boolean(recording.files.mixed || recording.files.system || recording.files.mic),
      system: Boolean(recording.files.system),
      mic: Boolean(recording.files.mic),
    }),
    [recording.files]
  );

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
    return resamplePeaks(raw, barCount);
  }, [track, recording.peaks, barCount]);

  // State broadcasts rebuild every recording object, so only a new id or file counts as a change
  useLayoutEffect(() => {
    const audio = audioRef.current;
    const url = mediaUrl || '';
    const prev = sourceRef.current;
    sourceRef.current = { id: recording.id, url };
    if (!prev || (prev.id === recording.id && prev.url === url)) return;

    setLoadFailed(false);
    if (prev.id !== recording.id) {
      audio?.pause();
      resumeRef.current = null;
      positionRef.current = 0;
      playingRef.current = false;
      draggingRef.current = false;
      setIsDragging(false);
      setTrack(trackAvailability.all ? 'all' : trackAvailability.mic ? 'mic' : 'system');
      setIsPlaying(false);
      setCurrentTime(0);
      setDuration(finitePositive(recording.durationSec));
      setHoverRatio(null);
    } else {
      resumeRef.current = { sec: positionRef.current, play: playingRef.current };
    }

    if (!url && audio) {
      // Dropping the src attribute alone leaves the old file playing
      audio.removeAttribute('src');
      audio.load();
      resumeRef.current = null;
      playingRef.current = false;
      setIsPlaying(false);
    }
  }, [recording.id, recording.durationSec, mediaUrl, trackAvailability]);

  // Loading a new file resets playbackRate to defaultPlaybackRate
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.defaultPlaybackRate = SPEEDS[speedIdx];
      audioRef.current.playbackRate = SPEEDS[speedIdx];
    }
  }, [speedIdx, mediaUrl]);

  const startPlayback = useCallback((audio: HTMLAudioElement) => {
    audio.play().catch((err: unknown) => {
      // AbortError only means a pause or a file switch interrupted the request
      if (err instanceof DOMException && err.name === 'AbortError') return;
      playingRef.current = false;
      setIsPlaying(false);
    });
  }, []);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !mediaUrl) return;
    if (resumeRef.current) {
      const play = !resumeRef.current.play;
      resumeRef.current.play = play;
      playingRef.current = play;
      setIsPlaying(play);
      return;
    }
    if (audio.error) {
      setLoadFailed(false);
      resumeRef.current = { sec: positionRef.current, play: true };
      audio.load();
      return;
    }
    if (audio.paused) {
      startPlayback(audio);
    } else {
      audio.pause();
    }
  }, [mediaUrl, startPlayback]);

  const seekTo = useCallback(
    (sec: number) => {
      const audio = audioRef.current;
      const clamped = clampSeek(sec, finitePositive(audio?.duration) || duration);
      if (resumeRef.current) {
        resumeRef.current.sec = clamped;
      } else if (audio) {
        audio.currentTime = clamped;
      }
      positionRef.current = clamped;
      setCurrentTime(clamped);
      onTimeChange?.(clamped);
    },
    [duration, onTimeChange]
  );

  const skipBy = useCallback((delta: number) => seekTo(positionRef.current + delta), [seekTo]);

  // Sync external seek requests (e.g. clicking a transcript timestamp), once each
  useEffect(() => {
    if (!seekCommand || handledSeekRef.current === seekCommand.nonce) return;
    handledSeekRef.current = seekCommand.nonce;
    const audio = audioRef.current;
    if (!audio) return;
    seekTo(seekCommand.sec);
    if (!seekCommand.autoplay) return;
    if (resumeRef.current) {
      resumeRef.current.play = true;
    } else if (audio.paused) {
      startPlayback(audio);
    }
  }, [seekCommand, seekTo, startPlayback]);

  const switchTrack = useCallback(
    (next: AudioTrackMode) => {
      if (trackAvailability[next]) setTrack(next);
    },
    [trackAvailability]
  );

  // Keyboard shortcuts (guarded against inputs!)
  useEffect(() => {
    const onPointerDown = () => {
      tabbingRef.current = false;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') tabbingRef.current = true;
      const active = document.activeElement;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          (active as HTMLElement).isContentEditable)
      ) {
        return;
      }
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (active?.closest('[role="dialog"]')) return;
      // Let Space press a control reached with Tab; after a click it still means play/pause
      if (
        e.code === 'Space' &&
        tabbingRef.current &&
        active?.closest('button, a, [role="button"], [role="tab"]')
      ) {
        return;
      }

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
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [togglePlay, skipBy, switchTrack, trackAvailability]);

  const computeRatioFromPointer = (clientX: number): number => {
    const rect = waveRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary || !mediaUrl || duration <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    setIsDragging(true);
    const ratio = computeRatioFromPointer(e.clientX);
    setHoverRatio(ratio);
    seekTo(ratio * duration);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ratio = computeRatioFromPointer(e.clientX);
    setHoverRatio(ratio);
    if (draggingRef.current) {
      seekTo(ratio * duration);
    }
  };

  // Fires after pointerup and pointercancel alike
  const handleDragEnd = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setIsDragging(false);
    if (!waveRef.current?.matches(':hover')) setHoverRatio(null);
  };

  const handleSliderKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Home') seekTo(0);
    else if (e.key === 'End') seekTo(duration);
    else if (e.key === 'PageUp') skipBy(60);
    else if (e.key === 'PageDown') skipBy(-60);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const progressRatio = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;
  const remainingSec = Math.max(0, duration - currentTime);
  const currentSpeed = SPEEDS[speedIdx];

  return (
    <>
    {collapsed && seekCommand && (loadFailed || !mediaUrl) && (
      <div className="mini-player message" role="status">
        {mediaUrl ? 'Audio file is missing or can’t be played' : 'No audio file'}
      </div>
    )}
    {collapsed && !loadFailed && (isPlaying || currentTime > 0) && (
      <div className="mini-player">
        <button type="button" className="icon-btn" onClick={togglePlay} title={isPlaying ? 'Pause (Space)' : 'Play (Space)'} aria-label={isPlaying ? 'Pause' : 'Play'}>
          {isPlaying ? (
            <Pause size={13} fill="currentColor" strokeWidth={0} />
          ) : (
            <Play size={13} fill="currentColor" strokeWidth={0} className="play-icon-nudge" />
          )}
        </button>
        <span className="tabular">{formatClock(currentTime)}</span>
      </div>
    )}
    <div className={`player ${tall ? 'tall' : ''} ${collapsed ? 'collapsed' : ''}`} inert={collapsed}>
      {resizer}
      <audio
        ref={audioRef}
        src={mediaUrl || undefined}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
          setLoadFailed(false);
          const resume = resumeRef.current;
          resumeRef.current = null;
          if (resume) {
            const sec = clampSeek(resume.sec, d);
            e.currentTarget.currentTime = sec;
            positionRef.current = sec;
            setCurrentTime(sec);
            if (resume.play) startPlayback(e.currentTarget);
          }
        }}
        onError={() => {
          resumeRef.current = null;
          playingRef.current = false;
          setIsPlaying(false);
          setLoadFailed(true);
        }}
        onTimeUpdate={(e) => {
          if (!draggingRef.current && !resumeRef.current) {
            const t = e.currentTarget.currentTime;
            positionRef.current = t;
            setCurrentTime(t);
            onTimeChange?.(t);
          }
        }}
        onPlay={() => {
          playingRef.current = true;
          setIsPlaying(true);
        }}
        onPause={() => {
          if (resumeRef.current) return;
          playingRef.current = false;
          setIsPlaying(false);
        }}
        onEnded={() => {
          playingRef.current = false;
          setIsPlaying(false);
        }}
      />

      <div className="column">
        <div className="player-transport">

          <button
              type="button"
              className="play-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                togglePlay();
              }}
              disabled={!mediaUrl}
              title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? (
                <Pause size={14} fill="currentColor" strokeWidth={0} />
              ) : (
                <Play size={14} fill="currentColor" strokeWidth={0} className="play-icon-nudge" />
              )}
            </button>
          <button
              type="button"
              className="icon-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                skipBy(-15);
              }}
              title="Back 15s (J)"
              aria-label="Back 15 seconds"
            >
              <RotateCcw size={15} strokeWidth={1.8} />
            </button>
          <button
              type="button"
              className="icon-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                skipBy(15);
              }}
              title="Forward 15s (L)"
              aria-label="Forward 15 seconds"
            >
              <RotateCw size={15} strokeWidth={1.8} />
            </button>

        </div>

        <span className="player-time tabular">{formatClock(currentTime)}</span>

        {(loadFailed || !mediaUrl) && (
          <span className="player-status" role="status">
            {mediaUrl ? 'Audio file is missing or can’t be played' : 'No audio file'}
          </span>
        )}

        <div
          ref={waveRef}
          className={`waveform-wrap ${loadFailed || !mediaUrl ? 'hidden' : ''}`}
          role="slider"
          aria-label="Audio scrubber"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          aria-valuetext={`${formatClock(currentTime)} of ${formatClock(duration)}`}
          aria-disabled={!mediaUrl || duration <= 0}
          tabIndex={0}
          onKeyDown={handleSliderKeyDown}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onLostPointerCapture={handleDragEnd}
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
              
              return (
                <span
                  key={idx}
                  className={`wave-bar ${isPlayed ? 'played' : isPreview ? 'preview' : ''}`}
                  style={{ height: `max(3px, ${Math.round(amp * 93)}%)` }}
                />
              );
            })}
          </div>

          <VoiceLane
            segments={recording.transcript?.segments}
            track={track}
            duration={duration}
            bars={activePeaks.length}
          />
          {progressRatio > 0 && (
            <span className="wave-playhead" style={{ left: `${progressRatio * 100}%` }} />
          )}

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

        <button
            type="button"
            className="player-time end tabular"
            onClick={(e) => {
              e.currentTarget.blur();
              setShowRemaining((v) => !v);
            }}
            title="Time left / total"
          >
            {showRemaining ? `-${formatClock(remainingSec)}` : formatClock(duration)}
          </button>

        <button
            type="button"
            className={`icon-btn speed-btn tabular ${currentSpeed > 1 ? 'boosted' : ''}`}
            onClick={(e) => {
              e.currentTarget.blur();
              setSpeedIdx((i) => (i + 1) % SPEEDS.length);
            }}
            title="Speed"
            aria-label={`Playback speed ${currentSpeed}×`}
          >
            {currentSpeed}×
          </button>

        {recording.source !== 'in-person' && <div className="segmented" role="group" aria-label="Who to hear">
            <button
              type="button"
              className={`seg ${track === 'all' ? 'active' : ''}`}
              disabled={!trackAvailability.all}
              aria-pressed={track === 'all'}
              onClick={(e) => {
                e.currentTarget.blur();
                switchTrack('all');
              }}
              title="Everyone (1)"
            >
              All
            </button>
            <button
              type="button"
              className={`seg ${track === 'system' ? 'active' : ''}`}
              disabled={!trackAvailability.system}
              aria-pressed={track === 'system'}
              onClick={(e) => {
                e.currentTarget.blur();
                switchTrack('system');
              }}
              title={
                trackAvailability.system
                  ? 'Only the call (2)'
                  : 'The call was not recorded'
              }
            >
              Them
            </button>
            <button
              type="button"
              className={`seg ${track === 'mic' ? 'active' : ''}`}
              disabled={!trackAvailability.mic}
              aria-pressed={track === 'mic'}
              onClick={(e) => {
                e.currentTarget.blur();
                switchTrack('mic');
              }}
              title={trackAvailability.mic ? 'Only you (3)' : 'Your mic was not recorded'}
            >
              You
            </button>
          </div>}
      </div>
    </div>
    </>
  );
};
