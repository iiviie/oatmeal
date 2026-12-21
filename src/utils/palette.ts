import type { RecordingRecord } from '@shared/types';

export interface TextPart {
  text: string;
  hit: boolean;
}

export interface MeetingHit {
  recording: RecordingRecord;
  /** Why it matched, with the matching words marked. Missing when the title says it all. */
  snippet?: TextPart[];
  /** Set when the words were said at a known moment. */
  atSec?: number;
}

export const NAME_LIMIT = 12;
export const TEXT_LIMIT = 12;

/** Lowercase that keeps every character at its original offset ("İ" would grow otherwise). */
export function fold(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  return Array.from(text, (c) => {
    const l = c.toLowerCase();
    return l.length === c.length ? l : c;
  }).join('');
}

export function toWords(query: string): string[] {
  return [...new Set(fold(query).split(/\s+/).filter(Boolean))];
}

export function markMatches(text: string, words: string[]): TextPart[] {
  const folded = fold(text);
  const marked = new Uint8Array(text.length);
  for (const word of words) {
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + word.length)) {
      marked.fill(1, at, at + word.length);
    }
  }
  const parts: TextPart[] = [];
  for (let from = 0; from < text.length; ) {
    let to = from + 1;
    while (to < text.length && marked[to] === marked[from]) to++;
    parts.push({ text: text.slice(from, to), hit: marked[from] === 1 });
    from = to;
  }
  return parts;
}

const SNIPPET_FITS = 64;

/** Cuts the start of a long line when the first match would otherwise fall outside the row. */
export function makeSnippet(line: string, words: string[], lead = 36): TextPart[] {
  const folded = fold(line);
  const first = Math.min(...words.map((w) => folded.indexOf(w)).filter((i) => i >= 0));
  if (!Number.isFinite(first) || first <= SNIPPET_FITS) return markMatches(line, words);
  const space = line.indexOf(' ', first - lead);
  const from = space >= 0 && space < first ? space + 1 : first;
  return markMatches(`…${line.slice(from)}`, words);
}

/** Every word has to start a word of the label or keywords. */
export function matchesCommand(
  command: { label: string; keywords?: string },
  words: string[]
): boolean {
  const haystack = ` ${fold(`${command.label} ${command.keywords ?? ''}`)}`;
  return words.every((w) => haystack.includes(` ${w}`));
}

const speakerNames = (rec: RecordingRecord): string[] =>
  Object.values(rec.speakerNames ?? {}).filter((name) => name?.trim());

const foldedNames = (rec: RecordingRecord): string =>
  fold([rec.title, ...speakerNames(rec)].filter(Boolean).join('\n'));

/** Title matches first (start of title, then start of a word, then anywhere), then people. */
export function searchNames(
  recordings: RecordingRecord[],
  words: string[],
  limit = NAME_LIMIT
): MeetingHit[] {
  if (words.length === 0) return [];
  const ranked: MeetingHit[][] = [[], [], [], []];
  for (const recording of recordings) {
    const title = fold(recording.title ?? '');
    if (words.every((w) => title.includes(w))) {
      const rank = title.startsWith(words[0]) ? 0 : ` ${title}`.includes(` ${words[0]}`) ? 1 : 2;
      ranked[rank].push({ recording });
      continue;
    }
    const names = speakerNames(recording);
    if (names.length === 0) continue;
    const all = foldedNames(recording);
    if (words.every((w) => all.includes(w))) {
      ranked[3].push({ recording, snippet: markMatches(names.join(', '), words) });
    }
  }
  return ranked.flat().slice(0, limit);
}

interface TextEntry {
  key: string;
  /** Transcript turns then note lines, folded, one per line. */
  text: string;
  /** Where each line begins in `text`. */
  starts: Uint32Array;
  noteLines: string[];
}

const cleanNoteLine = (line: string): string =>
  line
    .replace(/^\s*(?:#{1,6}\s+|>\s*|(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s*)?)/, '')
    .replace(/\[(?:\d+:)?\d{1,2}:\d{2}\]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .trim();

/**
 * Lowercased words of every meeting, built once each. State updates replace all recording
 * objects, so entries are kept by id until the transcript or notes really change.
 */
export class TextIndex {
  private entries = new Map<string, TextEntry>();

  get(rec: RecordingRecord): TextEntry {
    const segments = rec.transcript?.segments ?? [];
    const key = `${rec.transcript?.createdAt}|${segments.length}|${rec.notes?.updatedAt}|${rec.notes?.markdown?.length}`;
    const known = this.entries.get(rec.id);
    if (known?.key === key) return known;

    const noteLines = (rec.notes?.markdown ?? '').split('\n').map(cleanNoteLine).filter(Boolean);
    const lines = segments.map((s) => s.text ?? '').concat(noteLines);
    const starts = new Uint32Array(lines.length);
    for (let i = 1; i < lines.length; i++) starts[i] = starts[i - 1] + lines[i - 1].length + 1;
    const entry = { key, text: fold(lines.join('\n')), starts, noteLines };
    this.entries.set(rec.id, entry);
    return entry;
  }
}

function lineAt(starts: Uint32Array, offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The line with the exact phrase, else one with every word, else the first with the longest word. */
function bestLine({ text, starts }: TextEntry, words: string[]): number {
  const phrase = text.indexOf(words.join(' '));
  if (phrase >= 0) return lineAt(starts, phrase);
  const longest = words.reduce((a, b) => (b.length > a.length ? b : a));
  const first = text.indexOf(longest);
  for (let at = first; at >= 0; ) {
    const line = lineAt(starts, at);
    const end = line + 1 < starts.length ? starts[line + 1] : text.length;
    const body = text.slice(starts[line], end);
    if (words.every((w) => body.includes(w))) return line;
    at = text.indexOf(longest, end);
  }
  return lineAt(starts, first);
}

function matchText(rec: RecordingRecord, entry: TextEntry, words: string[]): MeetingHit | null {
  // "standup budget" finds the standup in which budget was said.
  let said = words.filter((w) => !entry.text.includes(w));
  if (said.length === words.length) return null;
  if (said.length > 0) {
    const names = foldedNames(rec);
    if (!said.every((w) => names.includes(w))) return null;
  }
  said = words.filter((w) => !said.includes(w));
  const line = bestLine(entry, said);
  const segments = rec.transcript?.segments ?? [];
  const segment = segments[line];
  return segment
    ? { recording: rec, snippet: makeSnippet(segment.text, said), atSec: segment.startSec }
    : { recording: rec, snippet: makeSnippet(entry.noteLines[line - segments.length], said) };
}

/** Yields after each meeting so the caller can spread the work over frames. */
export function* searchText(
  index: TextIndex,
  recordings: RecordingRecord[],
  words: string[],
  skip: Set<string>,
  limit = TEXT_LIMIT
): Generator<void, MeetingHit[], void> {
  const hits: MeetingHit[] = [];
  // Without words this only fills the index.
  for (const rec of recordings) {
    const entry = index.get(rec);
    if (words.length > 0 && !skip.has(rec.id)) {
      const hit = matchText(rec, entry, words);
      if (hit && hits.push(hit) >= limit) break;
    }
    yield;
  }
  return hits;
}

export interface SlicedJob<T> {
  cancel: () => void;
  /** Completes the rest right away. */
  finish: () => T;
}

/** Runs a generator in short slices, so typing never waits for it. */
export function runSliced<T>(
  work: Generator<void, T, void>,
  onDone: (result: T) => void,
  budgetMs = 8
): SlicedJob<T> {
  let result: { value: T } | null = null;
  const slice = () => {
    const until = performance.now() + budgetMs;
    do {
      const next = work.next();
      if (next.done) {
        result = { value: next.value };
        onDone(next.value);
        return;
      }
    } while (performance.now() < until);
    timer = setTimeout(slice, 0);
  };
  let timer = setTimeout(slice, 0);
  return {
    cancel: () => clearTimeout(timer),
    finish: () => {
      clearTimeout(timer);
      while (!result) {
        const next = work.next();
        if (next.done) result = { value: next.value };
      }
      return result.value;
    },
  };
}
