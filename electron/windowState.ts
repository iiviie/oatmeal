import fs from 'fs';

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The saved frame, or null when its title bar would be off every connected screen. */
export function fitBounds(saved: unknown, workAreas: Bounds[]): Bounds | null {
  const b = saved as Bounds | null;
  if (!b || ![b.x, b.y, b.width, b.height].every((n) => Number.isFinite(n))) return null;
  const area = workAreas.find(
    (a) =>
      b.x + b.width > a.x + 120 &&
      b.x < a.x + a.width - 120 &&
      b.y >= a.y - 1 &&
      b.y < a.y + a.height - 60
  );
  if (!area) return null;
  const width = Math.min(b.width, area.width);
  const height = Math.min(b.height, area.height);
  const inside = (start: number, length: number, from: number, room: number) =>
    Math.round(Math.max(from, Math.min(start, from + room - length)));
  return {
    x: inside(b.x, width, area.x, area.width),
    y: inside(b.y, height, area.y, area.height),
    width: Math.round(width),
    height: Math.round(height),
  };
}

export function readBounds(file: string, workAreas: Bounds[]): Bounds | null {
  try {
    return fitBounds(JSON.parse(fs.readFileSync(file, 'utf8')), workAreas);
  } catch {
    return null;
  }
}

export function writeBounds(file: string, bounds: Bounds): void {
  try {
    fs.writeFileSync(file, JSON.stringify(bounds));
  } catch {
    // Losing the window position is not worth interrupting anyone for.
  }
}
