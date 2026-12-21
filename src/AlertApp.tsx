import React, { useEffect, useRef, useState } from 'react';
import { CountdownAlertState } from '@shared/types';
import { SourceIcon } from './components/SourceIcon';
import { getSourceLabel } from './utils/format';

const RING_RADIUS = 16.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export const AlertApp: React.FC = () => {
  const [alert, setAlert] = useState<CountdownAlertState | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);

  useEffect(() => {
    let receivedPush = false;
    const unsub = window.oatmeal.onAlertState((next) => {
      receivedPush = true;
      setAlert(next);
    });
    window.oatmeal
      .getAlertState()
      .then((initial) => {
        // A pushed state is always newer than this reply
        if (initial && !receivedPush) setAlert(initial);
      })
      .catch(() => undefined);
    return unsub;
  }, []);

  const alertKey = alert ? `${alert.meetingKey}:${alert.phase}` : null;
  useEffect(() => {
    pendingRef.current = false;
    setPending(false);
  }, [alertKey]);

  if (!alert) return null;

  const run = (action: () => Promise<void>) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    action().catch(() => {
      pendingRef.current = false;
      setPending(false);
    });
  };

  // The main process never counts down from less than 3 seconds
  const totalMs = Math.max(3, alert.totalSec) * 1000;
  const starting = alert.phase === 'countdown' && (pending || alert.remainingMs <= 0);
  const progress = Math.max(0, Math.min(1, alert.remainingMs / totalMs));
  const dashOffset = RING_CIRCUMFERENCE * (1 - progress);
  const secondsLeft = Math.max(1, Math.ceil(alert.remainingMs / 1000));
  const sourceLabel = getSourceLabel(alert.source);

  return (
    <div className="alert-frame">
      <div className="alert-pill" role="alert">
        <div className="alert-ring-slot">
          {alert.phase === 'countdown' ? (
            <>
              <svg className="alert-ring-svg" viewBox="0 0 38 38" width="38" height="38">
                <circle className="alert-ring-track" cx="19" cy="19" r={RING_RADIUS} />
                <circle
                  className="alert-ring-progress"
                  cx="19"
                  cy="19"
                  r={RING_RADIUS}
                  strokeDasharray={RING_CIRCUMFERENCE}
                  strokeDashoffset={dashOffset}
                />
              </svg>
              <span className="alert-glyph">
                <SourceIcon source={alert.source} size={15} />
              </span>
            </>
          ) : (
            <div className="alert-rec-halo">
              <span className="alert-rec-dot" />
            </div>
          )}
        </div>

        <div className="alert-copy">
          {alert.phase === 'countdown' ? (
            <>
              <div className="alert-title" title={alert.title || sourceLabel}>
                {alert.title || sourceLabel}
              </div>
              <div className="alert-sub tabular">
                {sourceLabel} ·{' '}
                <span aria-live="off">
                  {starting ? 'One moment…' : `Recording in ${secondsLeft}s…`}
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="alert-title">Recording started</div>
              <div className="alert-sub">
                {alert.title || sourceLabel} · {getSourceLabel(alert.source, true)}
              </div>
            </>
          )}
        </div>

        <div className="alert-actions">
          {alert.phase === 'countdown' ? (
            <>
              <button
                type="button"
                className="alert-cancel-btn"
                disabled={starting}
                onClick={() => run(window.oatmeal.cancelCountdown)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="alert-start-link"
                disabled={starting}
                onClick={() => run(window.oatmeal.startCountdownNow)}
              >
                Start now
              </button>
            </>
          ) : (
            <button
              type="button"
              className="alert-stop-link"
              disabled={pending}
              onClick={() => run(window.oatmeal.stopFromAlert)}
            >
              {pending ? 'Stopping…' : 'Stop'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
