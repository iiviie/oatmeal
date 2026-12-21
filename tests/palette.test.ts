import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { RecordingRecord } from '@shared/types';
import { CommandPalette } from '../src/components/CommandPalette';
import { placeMenu } from '../src/components/RowMenu';
import {
  fold,
  makeSnippet,
  markMatches,
  matchesCommand,
  runSliced,
  searchNames,
  searchText,
  TextIndex,
  toWords,
} from '../src/utils/palette';

const rec = (id: string, extra: Partial<RecordingRecord> = {}) =>
  ({ id, title: id, source: 'manual', startedAt: Date.now(), ...extra }) as RecordingRecord;

const said = (...texts: string[]) =>
  ({ createdAt: 1, segments: texts.map((text, i) => ({ id: `${i}`, startSec: i * 10, text })) }) as never;

const find = (list: RecordingRecord[], query: string, index = new TextIndex(), skip: string[] = []) =>
  runSliced(searchText(index, list, toWords(query), new Set(skip)), () => undefined).finish();

const plain = (parts?: Array<{ text: string }>) => parts?.map((p) => p.text).join('');
const marked = (parts?: Array<{ text: string; hit: boolean }>) =>
  parts?.filter((p) => p.hit).map((p) => p.text);

describe('palette search', () => {
  it('puts title starts first, then words, then anywhere, then people', () => {
    const list = [
      rec('p', { title: 'Weekly', speakerNames: { 'person-1': 'Stan' } }),
      rec('in', { title: 'Understand costs' }),
      rec('word', { title: 'Morning standup' }),
      rec('start', { title: 'Standup' }),
      rec('none', { title: 'Retro' }),
    ];
    const hits = searchNames(list, toWords('STAN'));
    expect(hits.map((h) => h.recording.id)).toEqual(['start', 'word', 'in', 'p']);
    expect(marked(hits[3].snippet)).toEqual(['Stan']);
  });

  it('opens a transcript match at the segment that holds the phrase', () => {
    const list = [rec('a', { transcript: said('Hello', 'the budget', 'Budget for Friday', 'bye') })];
    expect(find(list, 'budget friday')[0].atSec).toBe(20);
    const [hit] = find(list, 'the budget');
    expect(hit.atSec).toBe(10);
    expect(plain(hit.snippet)).toBe('the budget');
  });

  it('finds words in notes without a time, and mixes title and spoken words', () => {
    const list = [
      rec('Standup', { transcript: said('ship the budget') }),
      rec('b', { notes: { markdown: '# Plan\n\n- [ ] Send **draft** [00:12]', updatedAt: 1 } }),
    ];
    const [note] = find(list, 'draft');
    expect(note.atSec).toBeUndefined();
    expect(plain(note.snippet)).toBe('Send draft');
    expect(find(list, 'standup budget').map((h) => h.recording.id)).toEqual(['Standup']);
    expect(find(list, 'standup draft')).toEqual([]);
    expect(find(list, 'budget', undefined, ['Standup'])).toEqual([]);
  });

  it('reuses the index for fresh copies and rebuilds it for a new transcript', () => {
    const index = new TextIndex();
    const one = rec('a', { transcript: said('first') });
    expect(index.get(one)).toBe(index.get(structuredClone(one)));
    const again = rec('a', { transcript: { ...(said('second') as object), createdAt: 2 } as never });
    expect(find([again], 'second', index)).toHaveLength(1);
  });

  it('keeps offsets when lowercase would change the length', () => {
    expect(fold('İstanbul')).toHaveLength(8);
    expect(marked(markMatches('İstanbul plan', ['plan']))).toEqual(['plan']);
  });

  it('cuts the start of long lines so the match stays visible', () => {
    const snippet = makeSnippet(`${'word '.repeat(40)}target end`, ['target']);
    expect(plain(snippet)).toMatch(/^…word .*target end$/);
    expect(plain(snippet)!.length).toBeLessThan(60);
  });

  it('matches commands by the start of their words', () => {
    const command = { label: 'Show in Finder', keywords: 'folder' };
    expect(matchesCommand(command, ['find'])).toBe(true);
    expect(matchesCommand(command, ['fold', 'show'])).toBe(true);
    expect(matchesCommand(command, ['inder'])).toBe(false);
  });

  it('stops a cancelled search', async () => {
    const done = vi.fn();
    runSliced(searchText(new TextIndex(), [rec('a')], ['a'], new Set()), done).cancel();
    await new Promise((r) => setTimeout(r, 10));
    expect(done).not.toHaveBeenCalled();
  });
});

describe('CommandPalette', () => {
  const render = (open: boolean) =>
    renderToStaticMarkup(
      createElement(CommandPalette, {
        open,
        onClose: () => undefined,
        recordings: Array.from({ length: 8 }, (_, i) => rec(`Meeting ${i}`, { startedAt: i })),
        commands: [{ id: 's', label: 'Settings', shortcut: '⌘,', run: () => undefined }],
        onOpenRecording: () => undefined,
      })
    );

  it('starts with the five newest meetings, then the commands', () => {
    const html = render(true);
    expect(html.match(/role="option"/g)).toHaveLength(6);
    expect(html).toContain('Meeting 7');
    expect(html).not.toContain('Meeting 2');
    expect(html.indexOf('Settings')).toBeGreaterThan(html.indexOf('Meeting 3'));
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-activedescendant="palette-row-0"');
  });

  it('renders nothing while closed', () => expect(render(false)).toBe(''));
});

describe('placeMenu', () => {
  const size = { width: 150, height: 100 };
  const view = { width: 760, height: 520 };
  it('opens at the pointer, and stays inside the window', () => {
    expect(placeMenu({ x: 100, y: 100 }, size, view)).toEqual({ left: 100, top: 100 });
    expect(placeMenu({ x: 755, y: 515 }, size, view)).toEqual({ left: 602, top: 412 });
    expect(placeMenu({ x: 2, y: 90 }, size, { width: 760, height: 120 }).top).toBe(12);
  });
});
