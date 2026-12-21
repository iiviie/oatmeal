import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RecordingRecord } from '@shared/types';
import { Sidebar } from '../src/components/Sidebar';

const render = (recordings: RecordingRecord[], extra = {}) =>
  renderToStaticMarkup(
    createElement(Sidebar, {
      recordings,
      days: {
        day: null,
        shown: recordings,
        heading: null,
        clear: () => undefined,
        setOpen: () => undefined,
        toggle: createElement('span'),
        calendar: false,
      },
      activeRecording: null,
      selectedId: 'a',
      onSelect: () => undefined,
      onToggleRecord: () => undefined,
      watcher: { state: 'listening' } as never,
      settingsOpen: false,
      onToggleSettings: () => undefined,
      query: '',
      onQueryChange: () => undefined,
      showSearch: true,
      ...extra,
    })
  );

describe('Sidebar', () => {
  it('renders rows, including one with a missing title and unknown source', () => {
    const html = render([
      { id: 'a', startedAt: Date.now(), durationSec: NaN, source: 'zoom' } as never,
    ]);
    expect(html).toContain('Untitled meeting');
    expect(html).toContain('aria-current="true"');
  });

  it('tells an empty search apart from an empty library', () => {
    expect(render([], { query: 'x' })).toContain('No matches');
    expect(render([], { showSearch: false })).toContain('No recordings yet');
  });
});
