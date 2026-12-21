import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, FileText, Sparkles } from 'lucide-react';
import {
  AppSettings,
  NotesAgentAvailability,
  NotesGenerationProgress,
  RecordingRecord,
} from '@shared/types';

interface NotesPanelProps {
  recording: RecordingRecord;
  notesJob?: NotesGenerationProgress;
  editing: boolean;
  onSetEditing: (editing: boolean) => void;
  onSaveNotes: (markdown: string) => Promise<void>;
  onGenerateNotes: () => void;
  onOpenSettings: () => void;
  onSeekTo: (sec: number) => void;
  /** Without these the panel assumes notes can be generated. */
  agentSettings?: Pick<AppSettings, 'notesAgentProvider' | 'notesWebhookUrl'>;
  notesAgents?: NotesAgentAvailability;
  onGetPrompt?: () => Promise<string | null>;
}

/** Plain-words reason notes cannot be generated, or null when an agent is usable. */
export function describeMissingAgent(
  settings?: Pick<AppSettings, 'notesAgentProvider' | 'notesWebhookUrl'>,
  agents?: NotesAgentAvailability
): string | null {
  if (!settings || !agents) return null;
  const codexReady = agents.codexAvailable && agents.codexSignedIn !== false;
  const claudeReady = agents.claudeAvailable && agents.claudeSignedIn !== false;
  switch (settings.notesAgentProvider) {
    case 'auto':
      if (codexReady || claudeReady) return null;
      return agents.codexAvailable || agents.claudeAvailable
        ? 'Your notes agent is installed but not signed in.'
        : 'Automatic notes need the Codex or Claude Code command-line app, and neither is installed.';
    case 'codex':
      if (codexReady) return null;
      return agents.codexAvailable ? 'Codex is not signed in.' : 'Codex is not installed.';
    case 'claude':
      if (claudeReady) return null;
      return agents.claudeAvailable
        ? 'Claude Code is not signed in.'
        : 'Claude Code is not installed.';
    case 'webhook':
      return settings.notesWebhookUrl.trim() ? null : 'No webhook address is set.';
    case 'off':
      return 'Automatic notes are turned off.';
  }
}

function parseTimestampToSec(token: string): number {
  const parts = token.split(':').map((p) => parseInt(p, 10));
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return parts[0] * 60 + parts[1];
}

interface NotesDraft {
  text: string;
  base: string;
}

// Drafts outlive the panel: tab switches unmount it, and a window close drops memory.
const DRAFT_PREFIX = 'oatmeal.notesDraft.';
const drafts = new Map<string, NotesDraft>();

function readDraft(id: string): NotesDraft | undefined {
  const cached = drafts.get(id);
  if (cached) return cached;
  try {
    const parsed = JSON.parse(localStorage.getItem(DRAFT_PREFIX + id) ?? 'null');
    if (typeof parsed?.text === 'string' && typeof parsed?.base === 'string') {
      drafts.set(id, parsed);
      return parsed;
    }
  } catch {
    // Unreadable storage only costs persistence across restarts.
  }
  return undefined;
}

function writeDraft(id: string, draft: NotesDraft | null) {
  if (draft) drafts.set(id, draft);
  else drafts.delete(id);
  try {
    if (draft) localStorage.setItem(DRAFT_PREFIX + id, JSON.stringify(draft));
    else localStorage.removeItem(DRAFT_PREFIX + id);
  } catch {
    // The in-memory copy still holds.
  }
}

export function clearNotesDraft(id: string) {
  writeDraft(id, null);
}

export function toggleCheckboxLine(markdown: string, lineIndex: number): string | null {
  const lines = markdown.split('\n');
  const match = lines[lineIndex]?.match(/^(\s*[-*+]\s+)\[([ xX])\]/);
  if (!match) return null;
  lines[lineIndex] =
    `${match[1]}[${match[2] === ' ' ? 'x' : ' '}]` + lines[lineIndex].slice(match[0].length);
  return lines.join('\n');
}

function renderInline(
  text: string,
  onSeekTo: (sec: number) => void,
  keyPrefix: string
): React.ReactNode[] {
  // Matches [label](http url), [mm:ss] or [h:mm:ss], **bold**, `code`, or *italic*
  const tokenRegex =
    /(\[[^\[\]]+\]\(https?:\/\/[^\s()]+(?:\([^\s()]*\)[^\s()]*)*\)|\[\d{1,3}:\d{2}(?::\d{2})?\]|\*{3}[^*]+\*{3}|\*\*(?:[^*]|\*(?!\*))+\*\*|`{3}[^`]+`{3}|`[^`]+`|\*(?!\s)[^*]+(?<!\s)\*)/gi;
  const parts = text.split(tokenRegex);

  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (!part) return null;

    const link = part.match(/^\[([^\[\]]+)\]\((https?:\/\/\S+)\)$/i);
    if (link) {
      return (
        <a
          key={key}
          className="note-link"
          href={link[2]}
          target="_blank"
          rel="noreferrer"
          title={link[2]}
        >
          {renderInline(link[1], onSeekTo, key)}
        </a>
      );
    }

    if (/^\[\d{1,3}:\d{2}(?::\d{2})?\]$/.test(part)) {
      const label = part.slice(1, -1);
      const sec = parseTimestampToSec(label);
      return (
        <button
          key={key}
          type="button"
          className="note-ts-chip tabular"
          onClick={(e) => {
            e.currentTarget.blur();
            onSeekTo(sec);
          }}
          title={`Jump to ${label}`}
        >
          {label}
        </button>
      );
    }

    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
      return <strong key={key}>{renderInline(part.slice(2, -2), onSeekTo, key)}</strong>;
    }

    if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={key} className="note-inline-code">
          {part.replace(/^`+|`+$/g, '')}
        </code>
      );
    }

    if (/^\*(?!\s)[^*]+(?<!\s)\*$/.test(part)) {
      return <em key={key}>{renderInline(part.slice(1, -1), onSeekTo, key)}</em>;
    }

    return <React.Fragment key={key}>{part}</React.Fragment>;
  });
}

interface NotesBodyProps {
  markdown: string;
  onSeekTo: (sec: number) => void;
  onToggle: (lineIndex: number) => void;
}

const NotesBody = memo(function NotesBody({ markdown, onSeekTo, onToggle }: NotesBodyProps) {
  const lines = markdown.split('\n');
  const elements: React.ReactNode[] = [];
  let listItems: React.ReactNode[] = [];

  const flushList = (key: string) => {
    if (listItems.length > 0) {
      elements.push(
        <ul key={key} className="notes-list">
          {listItems}
        </ul>
      );
      listItems = [];
    }
  };

  let quoteEnd = 0;
  let fence: string[] | null = null;
  const flushFence = (key: string) => {
    if (!fence) return;
    elements.push(
      <pre key={key} className="notes-p" style={{ whiteSpace: 'pre-wrap' }}>
        <code>{fence.join('\n')}</code>
      </pre>
    );
    fence = null;
  };

  lines.forEach((sourceLine, idx) => {
    const rawLine = sourceLine.replace(/\r$/, '');
    const trimmed = rawLine.trim();

    if (fence ? trimmed.startsWith('```') : /^```[^`]*$/.test(trimmed)) {
      flushList(`list-${idx}`);
      if (fence) flushFence(`code-${idx}`);
      else fence = [];
      return;
    }
    if (fence) {
      fence.push(rawLine);
      return;
    }

    if (!trimmed) {
      flushList(`list-${idx}`);
      return;
    }

    const deepHeading = trimmed.match(/^#{4,6}\s+(.*)$/);
    if (deepHeading) {
      flushList(`list-${idx}`);
      elements.push(
        <h5 key={`h5-${idx}`} className="notes-h3">
          {renderInline(deepHeading[1], onSeekTo, `h5-${idx}`)}
        </h5>
      );
      return;
    }

    if (trimmed.startsWith('### ')) {
      flushList(`list-${idx}`);
      elements.push(
        <h4 key={`h4-${idx}`} className="notes-h3">
          {renderInline(trimmed.slice(4), onSeekTo, `h4-${idx}`)}
        </h4>
      );
      return;
    }

    if (trimmed.startsWith('## ')) {
      flushList(`list-${idx}`);
      elements.push(
        <h3 key={`h3-${idx}`} className="notes-h2">
          {renderInline(trimmed.slice(3), onSeekTo, `h3-${idx}`)}
        </h3>
      );
      return;
    }

    if (trimmed.startsWith('# ')) {
      flushList(`list-${idx}`);
      elements.push(
        <h3 key={`h1-${idx}`} className="notes-h2">
          {renderInline(trimmed.slice(2), onSeekTo, `h1-${idx}`)}
        </h3>
      );
      return;
    }

    if (trimmed.startsWith('>')) {
      if (idx < quoteEnd) return;
      flushList(`list-${idx}`);
      const quoted: React.ReactNode[] = [];
      for (quoteEnd = idx; lines[quoteEnd]?.trim().startsWith('>'); quoteEnd++) {
        const content = lines[quoteEnd].trim().replace(/^(?:>\s*)+/, '');
        if (content) {
          quoted.push(
            <p key={`q-${quoteEnd}`}>{renderInline(content, onSeekTo, `q-${quoteEnd}`)}</p>
          );
        }
      }
      if (quoted.length > 0) {
        elements.push(
          <blockquote key={`quote-${idx}`} className="notes-quote">
            {quoted}
          </blockquote>
        );
      }
      return;
    }

    const checkMatch = rawLine.match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/);
    if (checkMatch) {
      const checked = checkMatch[2].toLowerCase() === 'x';
      const content = checkMatch[3];
      listItems.push(
        <li key={`chk-${idx}`} className={`notes-check-item ${checked ? 'done' : ''}`}>
          <label className="notes-check-label">
            <input
              type="checkbox"
              className="notes-checkbox"
              checked={checked}
              onChange={() => onToggle(idx)}
            />
            <span className="notes-check-text">
              {renderInline(content, onSeekTo, `chk-${idx}`)}
            </span>
          </label>
        </li>
      );
      return;
    }

    const bulletMatch = rawLine.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bulletMatch) {
      const nested = /\t| {2}/.test(bulletMatch[1]);
      const content = bulletMatch[2];
      listItems.push(
        <li key={`li-${idx}`} className={`notes-bullet ${nested ? 'nested' : ''}`}>
          {renderInline(content, onSeekTo, `li-${idx}`)}
        </li>
      );
      return;
    }

    const numberMatch = rawLine.match(/^(\s*)(\d{1,3}[.)])\s+(.*)$/);
    if (numberMatch) {
      const nested = /\t| {2}/.test(numberMatch[1]);
      listItems.push(
        <li key={`num-${idx}`} className={`notes-numbered ${nested ? 'nested' : ''}`}>
          <span className="notes-number tabular">{numberMatch[2]}</span>
          <span>{renderInline(numberMatch[3], onSeekTo, `num-${idx}`)}</span>
        </li>
      );
      return;
    }

    flushList(`list-${idx}`);
    elements.push(
      <p key={`p-${idx}`} className="notes-p">
        {renderInline(trimmed, onSeekTo, `p-${idx}`)}
      </p>
    );
  });

  flushList('list-end');
  flushFence('code-end');

  return <article className="notes-article">{elements}</article>;
});

export const NotesPanel: React.FC<NotesPanelProps> = ({
  recording,
  notesJob,
  editing,
  onSetEditing,
  onSaveNotes,
  onGenerateNotes,
  onOpenSettings,
  onSeekTo,
  agentSettings,
  notesAgents,
  onGetPrompt,
}) => {
  const markdown = recording.notes?.markdown ?? '';
  const recordingId = recording.id;
  const [, rerender] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ id: string; message: string } | null>(null);
  const [pendingToggle, setPendingToggle] = useState<{ id: string; text: string } | null>(null);
  const pendingToggleRef = useRef<{ id: string; text: string } | null>(null);
  const currentIdRef = useRef(recordingId);
  currentIdRef.current = recordingId;

  const stored = readDraft(recordingId);
  const draft = stored?.text ?? markdown;
  const hasUnsavedDraft = stored !== undefined && stored.text !== markdown;
  const changedUnderneath = hasUnsavedDraft && stored.base !== markdown;
  const shownMarkdown = pendingToggle?.id === recordingId ? pendingToggle.text : markdown;
  const errorMessage = saveError?.id === recordingId ? saveError.message : null;
  const isGenerating = notesJob?.status === 'generating';
  const hasTranscript = (recording.transcript?.segments.length ?? 0) > 0;

  const missingAgent = describeMissingAgent(agentSettings, notesAgents);

  const [promptCopy, setPromptCopy] = useState<{
    id: string;
    state: 'copying' | 'copied' | 'failed';
  } | null>(null);
  const promptTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(promptTimerRef.current), []);
  const promptState = promptCopy?.id === recordingId ? promptCopy.state : 'idle';

  const copyPrompt = async () => {
    if (!onGetPrompt || promptState === 'copying') return;
    const id = recordingId;
    clearTimeout(promptTimerRef.current);
    setPromptCopy({ id, state: 'copying' });
    let state: 'copied' | 'failed' = 'failed';
    try {
      const prompt = await onGetPrompt();
      if (prompt) {
        await navigator.clipboard.writeText(prompt);
        state = 'copied';
      }
    } catch {
      // Shown on the button.
    }
    setPromptCopy({ id, state });
    promptTimerRef.current = setTimeout(() => setPromptCopy(null), 2400);
  };

  const canCopyPrompt = hasTranscript && onGetPrompt !== undefined;
  const promptLabel =
    promptState === 'copied'
      ? 'Prompt copied'
      : promptState === 'failed'
        ? 'Copy failed'
        : promptState === 'copying'
          ? 'Copying…'
          : 'Copy prompt';
  const promptTitle = 'Copies the notes prompt with the full transcript, to paste into any AI chat';

  const jobErrorCard = (fallback: string) => (
    <div className="transcript-error-card" role="alert" style={{ marginBottom: 14 }}>
      <div className="transcript-error-msg">{notesJob?.error || fallback}</div>
      <div className="transcript-error-actions">
        <button type="button" className="subtle-chip-btn" onClick={onGenerateNotes}>
          Try again
        </button>
        {canCopyPrompt && (
          <button
            type="button"
            className="subtle-chip-btn"
            title={promptTitle}
            onClick={() => void copyPrompt()}
          >
            <span role="status">{promptLabel}</span>
          </button>
        )}
        {!markdown.trim() && (
          <button type="button" className="subtle-chip-btn" onClick={() => onSetEditing(true)}>
            Write notes
          </button>
        )}
        <button type="button" className="subtle-chip-btn" onClick={onOpenSettings}>
          Notes settings
        </button>
      </div>
    </div>
  );

  const updateDraft = (text: string) => {
    writeDraft(recordingId, text === markdown ? null : { text, base: stored?.base ?? markdown });
    rerender((n) => n + 1);
  };

  const discardDraft = () => {
    writeDraft(recordingId, null);
    setSaveError(null);
    rerender((n) => n + 1);
  };

  const saveDraft = async () => {
    if (saving) return;
    const id = recordingId;
    const text = draft;
    setSaving(true);
    setSaveError(null);
    try {
      await onSaveNotes(text);
      const latest = readDraft(id);
      const typedMore = latest !== undefined && latest.text !== text;
      writeDraft(id, typedMore ? { text: latest.text, base: text } : null);
      if (!typedMore && currentIdRef.current === id) onSetEditing(false);
    } catch (err) {
      setSaveError({
        id,
        message: `Notes were not saved. ${err instanceof Error ? err.message : 'Please try again.'}`,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleCheckbox = (lineIndex: number) => {
    const pending = pendingToggleRef.current;
    const next = toggleCheckboxLine(
      pending?.id === recordingId ? pending.text : markdown,
      lineIndex
    );
    if (next === null) return;
    const entry = { id: recordingId, text: next };
    pendingToggleRef.current = entry;
    setPendingToggle(entry);
    setSaveError(null);
    onSaveNotes(next)
      .catch(() =>
        setSaveError({ id: entry.id, message: 'That change was not saved. Please try again.' })
      )
      .finally(() => {
        if (pendingToggleRef.current !== entry) return;
        pendingToggleRef.current = null;
        setPendingToggle(null);
      });
  };

  // Stable callbacks keep the rendered notes from re-parsing on every playback tick.
  const handlersRef = useRef({ onSeekTo, handleToggleCheckbox });
  useEffect(() => {
    handlersRef.current = { onSeekTo, handleToggleCheckbox };
  });
  const seekTo = useCallback((sec: number) => handlersRef.current.onSeekTo(sec), []);
  const toggleLine = useCallback(
    (lineIndex: number) => handlersRef.current.handleToggleCheckbox(lineIndex),
    []
  );

  const notices = (
    <>
      {errorMessage && (
        <div className="transcript-error-card" role="alert" style={{ marginBottom: 14 }}>
          <div className="transcript-error-msg">{errorMessage}</div>
        </div>
      )}
      {!editing && hasUnsavedDraft && (
        <div className="transcript-progress-card" style={{ marginBottom: 14 }}>
          <div className="transcript-progress-row">
            <span className="transcript-progress-text">You have unsaved edits to these notes.</span>
            <button type="button" className="subtle-chip-btn" onClick={() => onSetEditing(true)}>
              Resume editing
            </button>
            <button type="button" className="subtle-chip-btn" onClick={discardDraft}>
              Discard
            </button>
          </div>
        </div>
      )}
    </>
  );

  if (editing) {
    return (
      <>
      {notices}
      <div className="notes-editor-wrap">
        <textarea
          key={recordingId}
          aria-label="Meeting notes in Markdown"
          className="notes-textarea"
          value={draft}
          onChange={(e) => updateDraft(e.target.value)}
          placeholder="Write meeting notes in Markdown… Use [12:34] for clickable timestamps and - [ ] for action items."
          autoFocus
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
              e.preventDefault();
              void saveDraft();
            } else if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onSetEditing(false);
            }
          }}
        />
        <div className="notes-editor-bar">
          <span className="notes-editor-hint" role="status">
            {changedUnderneath
              ? 'These notes changed since you started editing. Saving replaces them.'
              : 'Markdown supported · ⌘S to save · Esc keeps your draft'}
          </span>
          <div className="notes-editor-actions">
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                discardDraft();
                onSetEditing(false);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="notes-save-btn"
              disabled={saving}
              onClick={() => void saveDraft()}
            >
              {saving ? 'Saving…' : 'Save notes'}
            </button>
          </div>
        </div>
      </div>
      </>
    );
  }

  if (isGenerating) {
    return (
      <>
      {notices}
      <div className="transcript-progress-card" role="status">
        <div className="transcript-progress-row">
          <span className="transcript-spinner" />
          <span className="transcript-progress-text">
            {notesJob?.detail || 'Generating meeting notes…'}
          </span>
        </div>
      </div>
      </>
    );
  }

  if (notesJob?.status === 'error' && !markdown.trim()) {
    return (
      <>
      {notices}
      {jobErrorCard('Could not generate notes.')}
      </>
    );
  }

  if (!markdown.trim()) {
    return (
      <>
      {notices}
      <div className="transcript-empty-card">
        <FileText size={16} strokeWidth={1.7} className="future-icon" />
        <div className="future-title">No meeting notes yet</div>
        <p className="future-sub">
          {!hasTranscript
            ? 'Transcribe this recording first, or write your own notes.'
            : missingAgent
              ? `${missingAgent} ${
                  canCopyPrompt
                    ? 'You can copy the prompt and transcript into any AI chat, or write notes yourself.'
                    : 'You can write notes yourself, or set up an agent.'
                }`
              : 'Turn this transcript into a summary with action items and clickable timestamps.'}
        </p>
        <div className="notes-empty-actions">
          {hasTranscript && missingAgent && canCopyPrompt && (
            <button
              type="button"
              className="notes-empty-btn"
              title={promptTitle}
              onClick={() => void copyPrompt()}
            >
              {promptState === 'copied' ? (
                <Check size={13} strokeWidth={2} />
              ) : (
                <Copy size={13} strokeWidth={1.8} />
              )}
              <span role="status">{promptLabel}</span>
            </button>
          )}
          {hasTranscript && !missingAgent && (
            <button
              type="button"
              className="notes-empty-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                onGenerateNotes();
              }}
            >
              <Sparkles size={13} strokeWidth={1.8} />
              <span>Generate notes</span>
            </button>
          )}
          <button
            type="button"
            className="notes-empty-secondary"
            onClick={() => onSetEditing(true)}
          >
            Write notes
          </button>
          {hasTranscript && missingAgent && (
            <button type="button" className="notes-empty-secondary" onClick={onOpenSettings}>
              Set up an agent
            </button>
          )}
        </div>
      </div>
      </>
    );
  }

  return (
    <>
      {notices}
      {notesJob?.status === 'error' && jobErrorCard('Could not regenerate notes.')}
      <NotesBody markdown={shownMarkdown} onSeekTo={seekTo} onToggle={toggleLine} />
    </>
  );
};
