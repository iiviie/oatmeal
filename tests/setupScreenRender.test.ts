import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SetupScreen, SetupScreenProps } from '../src/components/SetupScreen';

const noop = async () => undefined;

const render = (over: Record<string, object> = {}, props: Partial<SetupScreenProps> = {}) =>
  renderToStaticMarkup(
    createElement(SetupScreen, {
      settings: {
        transcriptionProvider: 'local-rumble',
        sarvamApiKey: '',
        notesAgentProvider: 'auto',
        notesWebhookUrl: '',
        autoGenerateNotes: true,
        ...over.settings,
      } as never,
      permissions: {
        microphone: 'notDetermined',
        systemAudio: 'notDetermined',
        automation: 'notDetermined',
        defaultInputDevice: '',
        ...over.permissions,
      } as never,
      localModel: {
        rumbleVenvReady: false,
        rumbleModelCached: false,
        whisperCliAvailable: false,
        modelDownloaded: false,
        modelSizeMB: 574,
        appleSilicon: true,
        freeDiskGB: 80,
        ...over.localModel,
      } as never,
      notesAgents: { codexAvailable: false, claudeAvailable: false, ...over.notesAgents },
      onRequestPermission: noop,
      onPrepareTranscription: noop,
      onRefresh: noop,
      onUpdateSettings: noop,
      onOpenSettings: () => undefined,
      onDone: () => undefined,
      ...props,
    })
  );

describe('SetupScreen', () => {
  it('shows every step on a clean Mac and never blocks starting', () => {
    const html = render();
    for (const text of ['Microphone', 'System audio', 'Browser access', '726 MB', 'none found']) {
      expect(html).toContain(text);
    }
    expect(html).toContain('Needs Codex or Claude Code');
    expect(html).toContain('Recordings stay on this Mac');
    expect(html).toMatch(/<button type="button" class="btn primary">Start using Oatmeal/);
  });

  it('explains how to turn a denied permission back on', () => {
    const html = render({ permissions: { microphone: 'denied' } });
    expect(html).toContain('Privacy &amp; Security › Microphone');
    expect(html).toContain('Open Settings');
  });

  it('shows download progress, then a retry with the reason', () => {
    const busy = render({}, { transcriptionSetup: { stage: 'downloading-model', progressPct: 42 } });
    expect(busy).toContain('aria-valuenow="42"');
    expect(busy).toContain('continues in the background');
    const failed = render({}, { transcriptionSetup: { stage: 'error', error: 'You are offline.' } });
    expect(failed).toContain('You are offline.');
    expect(failed).toContain('Try again');
  });

  it('trusts what is installed over an old setup result', () => {
    const stale = render({}, { transcriptionSetup: { stage: 'ready' } });
    expect(stale).toContain('Not downloaded');
    const installed = render(
      { localModel: { rumbleVenvReady: true, rumbleModelCached: true } },
      { transcriptionSetup: { stage: 'error', error: 'You are offline.' } }
    );
    expect(installed).not.toContain('You are offline.');
  });

  it('handles Intel Macs and low disk space', () => {
    const intel = { appleSilicon: false };
    expect(render({ localModel: { ...intel, whisperCliAvailable: true } })).toContain('Use Whisper');
    const withoutWhisper = render({ localModel: intel });
    expect(withoutWhisper).toContain('brew install whisper-cpp');
    expect(withoutWhisper).not.toContain('Use Whisper');
    expect(render({ localModel: { freeDiskGB: 1.2 } })).toContain('Only 1.2 GB is free');
  });

  it('names the company that receives the transcript', () => {
    expect(render({ notesAgents: { codexAvailable: true } })).toContain('sent to OpenAI');
    const fallback = render({
      notesAgents: { codexAvailable: true, codexSignedIn: false, claudeAvailable: true },
    });
    expect(fallback).toContain('sent to Anthropic');
  });

  it('never swaps an explicit choice for another provider', () => {
    const html = render({
      settings: { notesAgentProvider: 'codex' },
      notesAgents: { codexAvailable: false, claudeAvailable: true },
    });
    expect(html).toContain('Codex not found');
    expect(html).not.toContain('sent to Anthropic');
  });
});
