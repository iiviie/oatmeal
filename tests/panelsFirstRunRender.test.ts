import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RecordingRecord } from '@shared/types';
import { describeMissingAgent, NotesPanel } from '../src/components/NotesPanel';
import { TranscriptPanel } from '../src/components/TranscriptPanel';

const segments = [{ id: 's1', speaker: 'you', startSec: 0, endSec: 2, text: 'Hello there' }];
const recording = (over: object = {}) =>
  ({ id: 'first-run', transcript: { segments, modelLabel: 'm' }, ...over }) as unknown as RecordingRecord;
const noop = () => {};
const none = { codexAvailable: false, claudeAvailable: false };
const auto = { notesAgentProvider: 'auto', notesWebhookUrl: '' } as const;

const notes = (over: Partial<ComponentProps<typeof NotesPanel>> = {}) =>
  renderToStaticMarkup(
    createElement(NotesPanel, {
      recording: recording(),
      editing: false,
      onSetEditing: noop,
      onSaveNotes: async () => {},
      onGenerateNotes: noop,
      onOpenSettings: noop,
      onSeekTo: noop,
      agentSettings: auto,
      notesAgents: none,
      onGetPrompt: async () => 'prompt',
      ...over,
    })
  );

const transcript = (over: Partial<ComponentProps<typeof TranscriptPanel>> = {}) =>
  renderToStaticMarkup(
    createElement(TranscriptPanel, {
      recording: recording({ transcript: undefined }),
      currentTimeSec: 0,
      onTranscribe: noop,
      onSeekTo: noop,
      onOpenSettings: noop,
      hideHeader: true,
      ...over,
    })
  );

describe('notes without an agent', () => {
  it('offers the three ways forward and no dead Generate button', () => {
    const html = notes();
    for (const label of ['Copy prompt', 'Write notes', 'Set up an agent']) expect(html).toContain(label);
    expect(html).not.toContain('Generate notes');
  });

  it('keeps Generate when an agent works or the new props are not wired', () => {
    expect(notes({ notesAgents: { ...none, claudeAvailable: true } })).toContain('Generate notes');
    expect(notes({ agentSettings: undefined, notesAgents: undefined })).toContain('Generate notes');
  });

  it('does not treat another provider as a stand-in for an explicit choice', () => {
    const claudeOnly = { ...none, claudeAvailable: true };
    expect(describeMissingAgent({ ...auto, notesAgentProvider: 'codex' }, claudeOnly)).toBe(
      'Codex is not installed.'
    );
    expect(
      describeMissingAgent(auto, { ...none, codexAvailable: true, codexSignedIn: false })
    ).toContain('not signed in');
  });

  it('shows the failure with Try again and Copy prompt', () => {
    const html = notes({
      notesJob: { recordingId: 'first-run', status: 'error', error: 'Codex timed out.' },
    });
    for (const label of ['Codex timed out.', 'Try again', 'Copy prompt']) expect(html).toContain(label);
  });
});

describe('transcript first-time setup', () => {
  it('shows install progress before and during a transcription', () => {
    const setup = { stage: 'downloading-model', progressPct: 41.6 } as const;
    for (const progress of [
      undefined,
      { recordingId: 'first-run', status: 'preparing' } as const,
    ]) {
      const html = transcript({ setup, progress });
      expect(html).toContain('Downloading the speech model');
      expect(html).toContain('42%');
      expect(html).toContain('This happens once');
      expect(html).not.toContain('No transcript yet');
    }
  });

  it('shows setup failures with a retry', () => {
    const html = transcript({ setup: { stage: 'error', error: 'No internet connection.' } });
    expect(html).toContain('No internet connection.');
    expect(html).toContain('Try again');
  });

  it('never hides an existing transcript behind setup', () => {
    for (const stage of ['installing-runtime', 'error'] as const) {
      const html = transcript({ recording: recording(), setup: { stage } });
      expect(html).toContain('Hello there');
      expect(html).not.toContain('This happens once');
    }
  });
});
