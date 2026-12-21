import { describe, expect, it } from 'vitest';
import {
  formatTranscriptForPrompt,
  isGenericTitle,
  parseAgentNotesOutput,
} from '../electron/notesGenerator';

describe('notesGenerator utilities', () => {
  it('formats speaker-attributed transcript lines with mm:ss timestamps', () => {
    const out = formatTranscriptForPrompt([
      { id: '1', speaker: 'you', startSec: 5.2, endSec: 8.0, text: 'Hello team' },
      { id: '2', speaker: 'them', startSec: 125.9, endSec: 130.0, text: 'Let us deploy' },
    ]);
    expect(out).toBe('[00:05] You: Hello team\n[02:05] Them: Let us deploy');
  });

  it('recognizes generic meeting titles while preserving custom user titles', () => {
    expect(isGenericTitle('Slack Huddle')).toBe(true);
    expect(isGenericTitle('Google Meet')).toBe(true);
    expect(isGenericTitle('Google Meet (abc-defg-hij)')).toBe(true);
    expect(isGenericTitle('Untitled recording')).toBe(true);
    expect(isGenericTitle('Echo Pipeline Architecture')).toBe(false);
  });

  it('parses raw JSON, fenced JSON, and plain Markdown outputs cleanly', () => {
    const raw = parseAgentNotesOutput('{"title":"Sync Notes","markdown":"## Summary\\n- Done [00:10]"}');
    expect(raw.title).toBe('Sync Notes');
    expect(raw.markdown).toContain('Done [00:10]');

    const fenced = parseAgentNotesOutput(
      '```json\n{"title":"Q1 Plan","markdown":"## Summary\\n- Ship"}\n```'
    );
    expect(fenced.title).toBe('Q1 Plan');
    expect(fenced.markdown).toContain('Ship');

    const mdOnly = parseAgentNotesOutput('## Summary\n- Plain markdown fallback');
    expect(mdOnly.title).toBeUndefined();
    expect(mdOnly.markdown).toContain('Plain markdown fallback');
  });
});
