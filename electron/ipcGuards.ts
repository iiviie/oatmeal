import fs from 'fs';
import path from 'path';
import { AppSettings } from '../shared/types';

export function isInsideDir(dir: string, target: unknown): target is string {
  if (typeof target !== 'string' || !target || target.includes('\0')) return false;
  const rel = path.relative(path.resolve(dir), path.resolve(target));
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

const MEDIA_TYPES: Record<string, string> = { '.wav': 'audio/wav', '.m4a': 'audio/mp4' };

export function isInsideAnyDir(dirs: string[], target: unknown): target is string {
  return dirs.some((dir) => isInsideDir(dir, target));
}

/** Resolves an oatmeal-media:// request to a real audio file inside a recordings folder, or null. */
export function resolveMediaFile(
  requestUrl: string,
  recordingsDirs: string | string[]
): { filePath: string; contentType: string; size: number } | null {
  try {
    // searchParams already percent-decodes; decoding twice breaks paths containing "%"
    const requested = new URL(requestUrl).searchParams.get('path');
    const dir = [recordingsDirs].flat().find((d) => isInsideDir(d, requested));
    if (!requested || !dir) return null;
    const contentType = MEDIA_TYPES[path.extname(requested).toLowerCase()];
    if (!contentType) return null;
    const real = fs.realpathSync(requested);
    if (!isInsideDir(fs.realpathSync(dir), real)) return null;
    const stat = fs.statSync(real);
    return stat.isFile() ? { filePath: real, contentType, size: stat.size } : null;
  } catch {
    return null;
  }
}

/** null = no usable Range header (send the whole file). */
export function parseByteRange(
  header: string | null,
  size: number
): { start: number; end: number } | 'unsatisfiable' | null {
  const match = header ? /^\s*bytes=(\d*)-(\d*)\s*$/i.exec(header) : null;
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = parseInt(match[2], 10);
    if (suffix === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = parseInt(match[1], 10);
  if (match[2] && parseInt(match[2], 10) < start) return null;
  if (start >= size) return 'unsatisfiable';
  return { start, end: match[2] ? Math.min(parseInt(match[2], 10), size - 1) : size - 1 };
}

const BOOLEAN_KEYS = [
  'watcherEnabled',
  'autoRecordCountdown',
  'openAtLogin',
  'autoTranscribe',
  'autoGenerateNotes',
  'setupCompleted',
] as const;
const TEXT_KEYS = ['sarvamApiKey', 'notesModel', 'notesWebhookUrl'] as const;
export const SETTING_CHOICES = {
  transcriptionProvider: ['local-rumble', 'local-whisper', 'sarvam'],
  transcriptionLanguage: ['hinglish', 'en', 'hi'],
  notesAgentProvider: ['auto', 'codex', 'claude', 'webhook', 'off'],
} as const;

/** Drops unknown keys and wrongly typed values so a bad patch cannot corrupt settings.json. */
export function sanitizeSettingsPatch(patch: unknown): Partial<AppSettings> {
  if (!patch || typeof patch !== 'object') return {};
  const input = patch as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of BOOLEAN_KEYS) if (typeof input[key] === 'boolean') out[key] = input[key];
  for (const key of TEXT_KEYS) if (typeof input[key] === 'string') out[key] = input[key];
  for (const [key, allowed] of Object.entries(SETTING_CHOICES)) {
    if ((allowed as readonly unknown[]).includes(input[key])) out[key] = input[key];
  }
  const seconds = input.countdownSeconds;
  if (typeof seconds === 'number' && Number.isFinite(seconds)) {
    out.countdownSeconds = Math.min(60, Math.max(3, Math.round(seconds)));
  }
  const dir = input.recordingsDir;
  if (typeof dir === 'string' && path.isAbsolute(dir)) out.recordingsDir = dir;
  return out as Partial<AppSettings>;
}
