import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { RecordingRecord } from '@shared/types';
import { formatSidebarTime } from '../utils/format';
import {
  markMatches,
  matchesCommand,
  runSliced,
  searchNames,
  searchText,
  TextIndex,
  toWords,
  type MeetingHit,
  type SlicedJob,
  type TextPart,
} from '../utils/palette';
import { SourceIcon } from './SourceIcon';

const RECENT_COUNT = 5;

export interface PaletteCommand {
  id: string;
  label: string;
  shortcut?: string;
  icon?: LucideIcon;
  /** Other words that should find it, separated by spaces. */
  keywords?: string;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  recordings: RecordingRecord[];
  commands: PaletteCommand[];
  onOpenRecording: (hit: MeetingHit) => void;
}

type Item = { key: string } & (
  | { hit: MeetingHit; command?: undefined }
  | { command: PaletteCommand; hit?: undefined }
);

const Marked: React.FC<{ parts: TextPart[] }> = ({ parts }) => (
  <>
    {parts.map((p, i) =>
      p.hit ? <mark key={i}>{p.text}</mark> : <React.Fragment key={i}>{p.text}</React.Fragment>
    )}
  </>
);

const meetingItems = (hits: MeetingHit[]): Item[] =>
  hits.map((hit) => ({ key: `meeting-${hit.recording.id}`, hit }));

const Palette: React.FC<Omit<CommandPaletteProps, 'open'>> = ({
  onClose,
  recordings,
  commands,
  onOpenRecording,
}) => {
  const [query, setQuery] = useState('');
  // Null means the first row, so results can arrive without moving a choice made by hand.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [textHits, setTextHits] = useState<{ query: string; hits: MeetingHit[] }>({
    query: '',
    hits: [],
  });
  const [index] = useState(() => new TextIndex());
  const jobRef = useRef<SlicedJob<MeetingHit[]> | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const normalized = query.trim().toLowerCase();
  const words = useMemo(() => toWords(normalized), [normalized]);
  const newestFirst = useMemo(
    () => [...recordings].sort((a, b) => b.startedAt - a.startedAt),
    [recordings]
  );
  const nameHits = useMemo(
    () =>
      words.length > 0
        ? searchNames(newestFirst, words)
        : newestFirst.slice(0, RECENT_COUNT).map((recording) => ({ recording })),
    [newestFirst, words]
  );
  const searchesText = normalized.length > 1;

  useEffect(() => {
    const skip = new Set(nameHits.map((h) => h.recording.id));
    const job = runSliced(
      searchText(index, newestFirst, searchesText ? words : [], skip),
      (hits) => setTextHits({ query: normalized, hits })
    );
    jobRef.current = job;
    return job.cancel;
  }, [index, newestFirst, nameHits, words, normalized, searchesText]);

  // Capture before the input takes focus; give it back unless something else took it.
  useLayoutEffect(() => {
    return () => {
      const previous = returnFocusRef.current;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  const inputRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (document.activeElement !== inputRef.current) {
      returnFocusRef.current = document.activeElement as HTMLElement | null;
    }
    inputRef.current?.focus();
  }, []);

  const settled = textHits.query === normalized;
  const groupsFor = (said: MeetingHit[]) => {
    const named = new Set(nameHits.map((h) => h.recording.id));
    return [
      { label: 'Meetings', items: meetingItems(nameHits) },
      {
        label: 'Actions',
        items: commands
          .filter((c) => matchesCommand(c, words))
          .map((command): Item => ({ key: `command-${command.id}`, command })),
      },
      // Last, because it arrives a moment later and must not push other rows down.
      {
        label: 'Said in meetings',
        items: searchesText ? meetingItems(said.filter((h) => !named.has(h.recording.id))) : [],
      },
    ].filter((g) => g.items.length > 0);
  };
  const groups = groupsFor(textHits.hits);
  const items = groups.flatMap((g) => g.items);
  const activeIndex = Math.max(0, items.findIndex((i) => i.key === activeKey));

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, normalized]);

  const choose = (item: Item | undefined) => {
    if (!item) return;
    if (item.hit) {
      // Going back into a text field would leave the arrow keys stuck there.
      if (returnFocusRef.current?.matches('input, textarea')) returnFocusRef.current = null;
      onClose();
      onOpenRecording(item.hit);
    } else {
      onClose();
      item.command.run();
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape' || (e.metaKey && e.key.toLowerCase() === 'k')) {
      e.preventDefault();
      onClose();
    } else if (e.key === 'Tab') {
      // The field is the only stop; rows are reached with the arrow keys.
      e.preventDefault();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length === 0) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActiveKey(items[(activeIndex + step + items.length) % items.length].key);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (settled || activeKey) {
        choose(items[activeIndex]);
      } else {
        // Typed and pressed at once: finish the search instead of opening an older result.
        const said = jobRef.current?.finish() ?? [];
        choose(groupsFor(said)[0]?.items[0]);
      }
    }
  };

  let position = -1;
  return (
    <div
      className="modal-scrim palette-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Quick switcher"
        onKeyDown={onKeyDown}
        // Keeps the caret in the field, which is where every key is handled.
        onMouseDown={(e) => {
          if (e.target !== inputRef.current) e.preventDefault();
        }}
      >
        <input
          ref={inputRef}
          className="palette-input"
          type="text"
          role="combobox"
          aria-label="Search meetings and actions"
          aria-expanded={items.length > 0}
          aria-controls="palette-list"
          aria-autocomplete="list"
          aria-activedescendant={items.length > 0 ? `palette-row-${activeIndex}` : undefined}
          placeholder="Search meetings and actions"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveKey(null);
          }}
        />
        <div
          ref={listRef}
          id="palette-list"
          className="palette-list"
          role="listbox"
          aria-label="Results"
        >
          {groups.map((group) => (
            <div key={group.label} className="palette-group" role="group" aria-label={group.label}>
              {group.items.map((item) => {
                const at = ++position;
                const { hit, command } = item;
                const Icon = command?.icon;
                return (
                  <div
                    key={item.key}
                    id={`palette-row-${at}`}
                    role="option"
                    aria-selected={at === activeIndex}
                    className="palette-row"
                    // Not mouseenter: scrolling with the keys must not move the choice.
                    onMouseMove={() => {
                      if (at !== activeIndex) setActiveKey(item.key);
                    }}
                    onClick={() => choose(item)}
                  >
                    <span className="palette-icon" aria-hidden="true">
                      {hit ? (
                        <SourceIcon source={hit.recording.source} size={15} />
                      ) : (
                        Icon && <Icon size={15} strokeWidth={1.75} />
                      )}
                    </span>
                    <span className="palette-text">
                      <span className="palette-label">
                        {hit ? (
                          <Marked
                            parts={markMatches(hit.recording.title || 'Untitled meeting', words)}
                          />
                        ) : (
                          command.label
                        )}
                      </span>
                      {hit?.snippet && (
                        <span className="palette-snippet">
                          <Marked parts={hit.snippet} />
                        </span>
                      )}
                    </span>
                    {hit ? (
                      <span className="palette-aside tabular">
                        {formatSidebarTime(hit.recording.startedAt)}
                      </span>
                    ) : (
                      command.shortcut && <kbd className="palette-aside">{command.shortcut}</kbd>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {items.length === 0 && settled && (
          <div className="palette-empty" role="status">
            No matches
          </div>
        )}
      </div>
    </div>
  );
};

export const CommandPalette: React.FC<CommandPaletteProps> = ({ open, ...props }) =>
  open ? <Palette {...props} /> : null;
