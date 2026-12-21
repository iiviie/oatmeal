import { useCallback, useEffect, useState } from 'react';

export const SIDEBAR = { min: 212, max: 420, reset: 248 };
export const PLAYER = { min: 56, max: 168, reset: 56 };
export const TEXT_SIZES = [13, 14, 15, 16, 18, 20];
const DEFAULT_TEXT = 14;

export interface Layout {
  sidebarWidth: number;
  sidebarHidden: boolean;
  playerHeight: number;
  playerHidden: boolean;
  textSize: number;
}

export const DEFAULT_LAYOUT: Layout = {
  sidebarWidth: SIDEBAR.reset,
  sidebarHidden: false,
  playerHeight: PLAYER.reset,
  playerHidden: false,
  textSize: DEFAULT_TEXT,
};

const KEY = 'oatmeal.layout';

const within = (value: unknown, { min, max, reset }: typeof SIDEBAR) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.round(Math.min(max, Math.max(min, value)))
    : reset;

/** Turns whatever was stored into a layout that can always be shown. */
export function parseLayout(raw: string | null): Layout {
  let stored: Partial<Layout> = {};
  try {
    const parsed = JSON.parse(raw ?? 'null');
    if (parsed && typeof parsed === 'object') stored = parsed;
  } catch {
    // A damaged entry only costs the remembered layout.
  }
  return {
    sidebarWidth: within(stored.sidebarWidth, SIDEBAR),
    sidebarHidden: stored.sidebarHidden === true,
    playerHeight: within(stored.playerHeight, PLAYER),
    playerHidden: stored.playerHidden === true,
    textSize: TEXT_SIZES.includes(stored.textSize as number) ? stored.textSize! : DEFAULT_TEXT,
  };
}

export function stepTextSize(current: number, step: -1 | 0 | 1): number {
  if (step === 0) return DEFAULT_TEXT;
  const at = TEXT_SIZES.indexOf(current) + step;
  return TEXT_SIZES[Math.min(TEXT_SIZES.length - 1, Math.max(0, at))];
}

/**
 * Where a drag puts a pane: null once it is pulled well past its smallest size,
 * so letting go there hides it instead of leaving a sliver.
 */
export function dragSize(size: number, min: number, max: number): number | null {
  if (size < min * 0.6) return null;
  return Math.round(Math.min(max, Math.max(min, size)));
}

export function useLayout() {
  const [layout, setLayout] = useState<Layout>(() => {
    try {
      return parseLayout(localStorage.getItem(KEY));
    } catch {
      return DEFAULT_LAYOUT;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(layout));
    } catch {
      // Without storage the layout still works until the window closes.
    }
  }, [layout]);

  const update = useCallback(
    (patch: Partial<Layout> | ((current: Layout) => Partial<Layout>)) =>
      setLayout((current) => ({
        ...current,
        ...(typeof patch === 'function' ? patch(current) : patch),
      })),
    []
  );

  return [layout, update] as const;
}
