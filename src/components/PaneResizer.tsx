import React, { useRef } from 'react';
import { dragSize } from '../utils/layout';

/** Large enough to cross the player's jump between one row and two. */
const STEP = 24;

interface PaneResizerProps {
  /** 'x' resizes a pane on the left, 'y' a pane at the bottom. */
  axis: 'x' | 'y';
  label: string;
  size: number;
  min: number;
  /** Read when used, because the room left depends on the window. */
  max: () => number;
  hidden: boolean;
  onResize: (size: number) => void;
  /** Pulled shut. The size it had before the drag is what it should come back at. */
  onHide: (previousSize: number) => void;
  onReset: () => void;
}

export const PaneResizer: React.FC<PaneResizerProps> = ({
  axis,
  label,
  size,
  min,
  max,
  hidden,
  onResize,
  onHide,
  onReset,
}) => {
  const drag = useRef<{ from: number; size: number; stored: number } | null>(null);
  const shown = () => Math.min(size, max());
  const pointer = (e: React.PointerEvent) => (axis === 'x' ? e.clientX : -e.clientY);

  const setDragging = (on: boolean) => {
    if (on) document.documentElement.dataset.resizing = axis;
    else delete document.documentElement.dataset.resizing;
  };

  return (
    <div
      className={`resizer resizer-${axis}`}
      role="separator"
      aria-label={label}
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuemin={min}
      aria-valuemax={max()}
      aria-valuenow={hidden ? 0 : shown()}
      tabIndex={hidden ? -1 : 0}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { from: pointer(e), size: shown(), stored: size };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const next = dragSize(drag.current.size + pointer(e) - drag.current.from, min, max());
        if (next === null) onHide(drag.current.stored);
        else onResize(next);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
        setDragging(false);
      }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const [less, more] = axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowDown', 'ArrowUp'];
        if (e.key === less || e.key === more) {
          onResize(Math.min(max(), Math.max(min, shown() + (e.key === more ? STEP : -STEP))));
        } else if (e.key === 'Enter') {
          onReset();
        } else {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
      }}
    />
  );
};
