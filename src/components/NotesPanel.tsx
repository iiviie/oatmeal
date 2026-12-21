import React, { useEffect, useState } from 'react';
import { FileText, Sparkles } from 'lucide-react';
import { NotesGenerationProgress, RecordingRecord } from '@shared/types';

interface NotesPanelProps {
  recording: RecordingRecord;
  notesJob?: NotesGenerationProgress;
  editing: boolean;
  onSetEditing: (editing: boolean) => void;
  onSaveNotes: (markdown: string) => Promise<void>;
  onGenerateNotes: () => void;
  onOpenSettings: () => void;
  onSeekTo: (sec: number) => void;
}

function parseTimestampToSec(token: string): number {
  const parts = token.split(':').map((p) => parseInt(p, 10));
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return parts[0] * 60 + parts[1];
}

function renderInline(
  text: string,
  onSeekTo: (sec: number) => void,
  keyPrefix: string
): React.ReactNode[] {
  // Matches [mm:ss] or [h:mm:ss], **bold**, `code`, or *italic*
  const tokenRegex = /(\[\d{1,2}:\d{2}(?::\d{2})?\]|\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  const parts = text.split(tokenRegex);

  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (!part) return null;

    if (/^\[\d{1,2}:\d{2}(?::\d{2})?\]$/.test(part)) {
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

    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }

    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={key} className="note-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }

    if (part.startsWith('*') && part.endsWith('*')) {
      return <em key={key}>{part.slice(1, -1)}</em>;
    }

    return <React.Fragment key={key}>{part}</React.Fragment>;
  });
}

export const NotesPanel: React.FC<NotesPanelProps> = ({
  recording,
  notesJob,
  editing,
  onSetEditing,
  onSaveNotes,
  onGenerateNotes,
  onOpenSettings,
  onSeekTo,
}) => {
  const markdown = recording.notes?.markdown ?? '';
  const [draft, setDraft] = useState(markdown);
  const isGenerating = notesJob?.status === 'generating';
  const hasTranscript = (recording.transcript?.segments.length ?? 0) > 0;

  useEffect(() => {
    setDraft(markdown);
  }, [recording.id, markdown]);

  const handleToggleCheckbox = (lineIndex: number) => {
    const lines = markdown.split('\n');
    const line = lines[lineIndex];
    if (!line) return;
    if (/^(\s*[-*]\s+)\[ \]/.test(line)) {
      lines[lineIndex] = line.replace(/^(\s*[-*]\s+)\[ \]/, '$1[x]');
    } else if (/^(\s*[-*]\s+)\[[xX]\]/.test(line)) {
      lines[lineIndex] = line.replace(/^(\s*[-*]\s+)\[[xX]\]/, '$1[ ]');
    } else {
      return;
    }
    void onSaveNotes(lines.join('\n'));
  };

  if (editing) {
    return (
      <div className="notes-editor-wrap">
        <textarea
          className="notes-textarea"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Write meeting notes in Markdown… Use [12:34] for clickable timestamps and - [ ] for action items."
          autoFocus
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
              e.preventDefault();
              void onSaveNotes(draft).then(() => onSetEditing(false));
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setDraft(markdown);
              onSetEditing(false);
            }
          }}
        />
        <div className="notes-editor-bar">
          <span className="notes-editor-hint">Markdown supported · ⌘S to save</span>
          <div className="notes-editor-actions">
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                setDraft(markdown);
                onSetEditing(false);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="notes-save-btn"
              onClick={() => void onSaveNotes(draft).then(() => onSetEditing(false))}
            >
              Save notes
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (isGenerating) {
    return (
      <div className="transcript-progress-card">
        <div className="transcript-progress-row">
          <span className="transcript-spinner" />
          <span className="transcript-progress-text">
            {notesJob?.detail || 'Generating meeting notes…'}
          </span>
        </div>
      </div>
    );
  }

  if (notesJob?.status === 'error' && !markdown.trim()) {
    return (
      <div className="transcript-error-card">
        <div className="transcript-error-msg">
          {notesJob.error || 'Failed to generate meeting notes.'}
        </div>
        <div className="transcript-error-actions">
          <button type="button" className="subtle-chip-btn" onClick={onGenerateNotes}>
            Retry
          </button>
          <button type="button" className="subtle-chip-btn" onClick={onOpenSettings}>
            Notes settings
          </button>
        </div>
      </div>
    );
  }

  if (!markdown.trim()) {
    return (
      <div className="transcript-empty-card">
        <FileText size={16} strokeWidth={1.7} className="future-icon" />
        <div className="future-title">No meeting notes yet</div>
        <p className="future-sub">
          {hasTranscript
            ? 'Run your configured local agent (Codex / Claude) to summarize this transcript with clickable timestamps.'
            : 'Transcribe this recording first, or write your own notes manually.'}
        </p>
        <div className="notes-empty-actions">
          {hasTranscript && (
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
            Write manually
          </button>
        </div>
      </div>
    );
  }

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

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();

    if (!trimmed) {
      flushList(`list-${idx}`);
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

    const checkMatch = rawLine.match(/^(\s*)[-*]\s+\[([ xX])\]\s+(.*)$/);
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
              onChange={() => handleToggleCheckbox(idx)}
            />
            <span className="notes-check-text">
              {renderInline(content, onSeekTo, `chk-${idx}`)}
            </span>
          </label>
        </li>
      );
      return;
    }

    const bulletMatch = rawLine.match(/^(\s*)[-*]\s+(.*)$/);
    if (bulletMatch) {
      const nested = bulletMatch[1].length >= 2;
      const content = bulletMatch[2];
      listItems.push(
        <li key={`li-${idx}`} className={`notes-bullet ${nested ? 'nested' : ''}`}>
          {renderInline(content, onSeekTo, `li-${idx}`)}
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

  return (
    <>
      {notesJob?.status === 'error' && (
        <div className="transcript-error-card" style={{ marginBottom: 14 }}>
          <div className="transcript-error-msg">
            {notesJob.error || 'Failed to regenerate notes.'}
          </div>
          <div className="transcript-error-actions">
            <button type="button" className="subtle-chip-btn" onClick={onGenerateNotes}>
              Retry
            </button>
            <button type="button" className="subtle-chip-btn" onClick={onOpenSettings}>
              Notes settings
            </button>
          </div>
        </div>
      )}
      <article className="notes-article">{elements}</article>
    </>
  );
};
