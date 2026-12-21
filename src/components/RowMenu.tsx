import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ActionMenu, type ActionMenuItem } from './ActionMenu';

const EDGE = 8;

/** Opens down and right of the pointer, or on the other side of it when there is no room. */
export function placeMenu(
  at: { x: number; y: number },
  size: { width: number; height: number },
  view: { width: number; height: number }
): { left: number; top: number } {
  const fit = (point: number, length: number, limit: number) => {
    const start = point + length + EDGE > limit ? point - length : point;
    return Math.max(EDGE, Math.min(start, limit - length - EDGE));
  };
  return { left: fit(at.x, size.width, view.width), top: fit(at.y, size.height, view.height) };
}

interface RowMenuProps {
  label: string;
  at: { x: number; y: number };
  items: ActionMenuItem[];
  onClose: () => void;
}

/** An ActionMenu at the pointer. */
export const RowMenu: React.FC<RowMenuProps> = ({ label, at, items, onClose }) => {
  const markRef = useRef<HTMLSpanElement>(null);
  const [previous] = useState(() => document.activeElement as HTMLElement | null);

  useLayoutEffect(() => {
    const anchor = markRef.current?.parentElement?.querySelector<HTMLElement>('.row-menu-anchor');
    if (!anchor) return;
    // offsetWidth, because the opening animation moves the measured box.
    const { left, top } = placeMenu(
      at,
      { width: anchor.offsetWidth, height: anchor.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight }
    );
    anchor.style.left = `${left}px`;
    anchor.style.top = `${top}px`;
  }, [at]);

  useLayoutEffect(() => {
    window.addEventListener('resize', onClose);
    return () => window.removeEventListener('resize', onClose);
  }, [onClose]);

  useLayoutEffect(
    () => () => {
      const taken = document.activeElement && document.activeElement !== document.body;
      if (!taken && previous?.isConnected) previous.focus({ preventScroll: true });
    },
    [previous]
  );

  return createPortal(
    <div>
      <span ref={markRef} hidden />
      <ActionMenu label={label} items={items} anchorClassName="row-menu-anchor" onClose={onClose} />
    </div>,
    document.body
  );
};
