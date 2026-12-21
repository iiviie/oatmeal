import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecordingRecord } from '@shared/types';
import { NotesPanel } from '../src/components/NotesPanel';

const render = (markdown: string, id = 'r1', editing = false) =>
  renderToStaticMarkup(
    createElement(NotesPanel, {
      recording: { id, notes: { markdown, updatedAt: 1 } } as unknown as RecordingRecord,
      editing,
      onSetEditing: () => {},
      onSaveNotes: async () => {},
      onGenerateNotes: () => {},
      onOpenSettings: () => {},
      onSeekTo: () => {},
    })
  );

describe('NotesPanel rendering', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('renders timestamps inside bold and past 99 minutes', () => {
    const html = render('**[12:34] Decision** then [125:07] and [1:02:03]');
    expect(html).toContain('Jump to 12:34');
    expect(html).toContain('Jump to 125:07');
    expect(html).toContain('Jump to 1:02:03');
  });

  it('nests emphasis', () => {
    expect(render('***both*** **a *b* c**')).toContain(
      '<strong><em>both</em></strong> <strong>a <em>b</em> c</strong>'
    );
  });

  it('leaves spaced asterisks alone and never emits raw HTML', () => {
    const html = render('2 * 3 * 4 <img src=x onerror=alert(1)>');
    expect(html).not.toContain('<em>');
    expect(html).not.toContain('<img');
  });

  it('does not turn code fence contents into checkboxes', () => {
    const html = render('- [ ] real\r\n```\n- [ ] sample\n```\n#### Deep');
    expect(html.match(/type="checkbox"/g)).toHaveLength(1);
    expect(html).toContain('<h5');
  });

  it('treats a one-line fence as inline code, not an open block', () => {
    const html = render('```npm test```\n- [ ] after\n```sh\n- [ ] inside\n```\n- [ ] last');
    expect(html).toContain('<code class="note-inline-code">npm test</code>');
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
  });

  it('links only http and https URLs', () => {
    const html = render(
      '**[good](https://example.com/a_(b)?x=1*2)** [12:34] [bad](javascript:alert(1)) [f](file:///etc) [d](data:text/html,x)'
    );
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('href="https://example.com/a_(b)?x=1*2"');
    expect(html).toContain('target="_blank" rel="noreferrer"');
    expect(html).toContain('[bad](javascript:alert(1))');
    expect(html).toContain('Jump to 12:34');
  });

  it('groups quotes and keeps source numbers', () => {
    const html = render('> one\n>\n> two\n\n> three\n3. Third\n7) Seventh\n- bullet');
    expect(html.match(/<blockquote/g)).toHaveLength(2);
    expect(html).not.toContain('&gt;');
    expect(html).toContain('>3.</span><span>Third');
    expect(html).toContain('>7)</span><span>Seventh');
    expect(html.match(/<ul/g)).toHaveLength(1);
  });

  it('restores a stored draft and warns when the notes changed underneath', () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) =>
        key.endsWith('drafted') ? JSON.stringify({ text: 'my draft', base: 'old' }) : null,
    });
    expect(render('regenerated', 'drafted')).toContain('unsaved edits');
    const editor = render('regenerated', 'drafted', true);
    expect(editor).toContain('my draft');
    expect(editor).toContain('Saving replaces them');
    expect(render('other', 'clean')).not.toContain('unsaved edits');
  });
});
