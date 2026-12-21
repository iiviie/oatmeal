import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, X } from 'lucide-react';
import {
  AppSettings,
  LocalModelStatus,
  NotesAgentAvailability,
  PermissionsState,
} from '@shared/types';

interface SettingsPopoverProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  permissions: PermissionsState;
  localModel: LocalModelStatus;
  notesAgents: NotesAgentAvailability;
  onUpdateSettings: (patch: Partial<AppSettings>) => void | Promise<unknown>;
  onRequestPermission: (kind: 'microphone' | 'systemAudio' | 'automation') => void;
  onOpenFolder: () => void;
}

type SettingsTab = 'general' | 'transcription' | 'notes';

const TABS: Array<{ key: SettingsTab; label: string }> = [
  { key: 'general', label: 'General' },
  { key: 'transcription', label: 'Transcription' },
  { key: 'notes', label: 'Notes' },
];

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

interface SettingInputProps {
  type: 'text' | 'password' | 'url';
  label: string;
  placeholder: string;
  value: string;
  invalid?: boolean;
  onCommit: (value: string) => void;
}

/** Keeps typing local and saves on blur, Enter, or when the sheet closes. */
const SettingInput: React.FC<SettingInputProps> = ({
  type,
  label,
  placeholder,
  value,
  invalid,
  onCommit,
}) => {
  const [draft, setDraft] = useState(value);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (!dirtyRef.current) setDraft(value);
  }, [value]);

  const commit = () => {
    dirtyRef.current = false;
    const next = draft.trim();
    if (next !== draft) setDraft(next);
    if (next !== value) onCommit(next);
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;

  useEffect(() => {
    const flush = () => commitRef.current();
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  return (
    <input
      type={type}
      className="sheet-key-input"
      aria-label={label}
      aria-invalid={invalid || undefined}
      placeholder={placeholder}
      autoComplete="off"
      autoCapitalize="off"
      autoCorrect="off"
      spellCheck={false}
      value={draft}
      onChange={(e) => {
        dirtyRef.current = true;
        setDraft(e.target.value);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) commit();
      }}
    />
  );
};

export const SettingsPopover: React.FC<SettingsPopoverProps> = ({
  open,
  onClose,
  settings,
  permissions,
  localModel,
  notesAgents,
  onUpdateSettings,
  onRequestPermission,
  onOpenFolder,
}) => {
  const [tab, setTab] = useState<SettingsTab>('general');
  const [showAllPerms, setShowAllPerms] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    sheetRef.current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, [open]);

  if (!open) return null;

  const save = async (patch: Partial<AppSettings>) => {
    try {
      await onUpdateSettings(patch);
      setSaveFailed(false);
    } catch {
      setSaveFailed(true);
    }
  };

  const onSheetKeyDown = (e: React.KeyboardEvent) => {
    // The dashboard's own shortcuts must not act on the recording behind the sheet
    if (e.key.startsWith('Arrow') || (e.metaKey && e.key === 'Backspace')) e.stopPropagation();
    if (e.key !== 'Tab' || !sheetRef.current) return;

    const items = Array.from(
      sheetRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')
    ).filter((el) => el.tabIndex >= 0);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const current = document.activeElement;
    if (e.shiftKey && (current === first || current === sheetRef.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && current === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const onTabKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const step = e.key === 'ArrowRight' ? 1 : -1;
    const idx = TABS.findIndex((t) => t.key === tab);
    const next = TABS[(idx + step + TABS.length) % TABS.length];
    setTab(next.key);
    document.getElementById(`settings-tab-${next.key}`)?.focus();
  };

  const webhookUrl = settings.notesWebhookUrl.trim();
  const webhookInvalid = webhookUrl !== '' && !isHttpUrl(webhookUrl);

  const shortDir = settings.recordingsDir.replace(/^\/Users\/[^/]+/, '~');

  const permRows: Array<{
    key: 'systemAudio' | 'microphone' | 'automation';
    label: string;
    granted: boolean;
  }> = [
    { key: 'systemAudio', label: 'System Audio', granted: permissions.systemAudio === 'authorized' },
    { key: 'microphone', label: 'Microphone', granted: permissions.microphone === 'authorized' },
    { key: 'automation', label: 'Browser Automation', granted: permissions.automation === 'authorized' },
  ];

  const allPermsGranted = permRows.every((p) => p.granted);

  return (
    <div
      className="modal-scrim"
      onMouseDown={(e) => {
        // Not onClick: a text selection dragged out of a field would close the sheet
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="settings-sheet"
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        tabIndex={-1}
        onKeyDown={onSheetKeyDown}
      >
        <div className="sheet-header">
          <div className="sheet-tabs" role="tablist" aria-label="Settings sections">
            {TABS.map((t) => (
              <button
                key={t.key}
                id={`settings-tab-${t.key}`}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                aria-controls="settings-panel"
                tabIndex={tab === t.key ? 0 : -1}
                className={`sheet-tab ${tab === t.key ? 'active' : ''}`}
                onClick={() => setTab(t.key)}
                onKeyDown={onTabKeyDown}
              >
                {t.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="sheet-close"
            onClick={onClose}
            aria-label="Close settings"
          >
            <X size={15} strokeWidth={1.8} />
          </button>
        </div>

        <div
          className="sheet-body"
          id="settings-panel"
          role="tabpanel"
          aria-labelledby={`settings-tab-${tab}`}
        >
          {saveFailed && (
            <div className="sheet-footnote sheet-warning" role="alert">
              Couldn’t save that change. Please try again.
            </div>
          )}
          {tab === 'general' ? (
            <>
              <div className="sheet-group">
                <div className="sheet-row">
                  <span className="sheet-label">Detect Meet &amp; Slack Huddles</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.watcherEnabled}
                    aria-label="Detect Meet and Slack Huddles"
                    className={`mac-toggle ${settings.watcherEnabled ? 'on' : ''}`}
                    onClick={() => void save({ watcherEnabled: !settings.watcherEnabled })}
                  >
                    <span className="mac-toggle-knob" />
                  </button>
                </div>

                <div className={`sheet-row ${!settings.watcherEnabled ? 'disabled' : ''}`}>
                  <span className="sheet-label">
                    {Math.max(3, settings.countdownSeconds || 5)}-second auto-record alert
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.autoRecordCountdown}
                    aria-label="Auto-record alert"
                    disabled={!settings.watcherEnabled}
                    className={`mac-toggle ${settings.autoRecordCountdown ? 'on' : ''}`}
                    onClick={() =>
                      void save({ autoRecordCountdown: !settings.autoRecordCountdown })
                    }
                  >
                    <span className="mac-toggle-knob" />
                  </button>
                </div>

                <div className="sheet-row">
                  <span className="sheet-label">Launch at login</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.openAtLogin}
                    aria-label="Launch at login"
                    className={`mac-toggle ${settings.openAtLogin ? 'on' : ''}`}
                    onClick={() => void save({ openAtLogin: !settings.openAtLogin })}
                  >
                    <span className="mac-toggle-knob" />
                  </button>
                </div>
              </div>

              <div className="sheet-group">
                {allPermsGranted && !showAllPerms ? (
                  <button
                    type="button"
                    className="sheet-row sheet-row-clickable"
                    onClick={() => setShowAllPerms(true)}
                  >
                    <span className="sheet-label">macOS Permissions</span>
                    <span className="perm-summary">
                      <Check size={13} strokeWidth={2.2} />
                      <span>All allowed</span>
                      <ChevronRight size={13} className="perm-chevron" />
                    </span>
                  </button>
                ) : (
                  permRows.map((p) => (
                    <div key={p.key} className="sheet-row">
                      <span className="sheet-label">{p.label}</span>
                      {p.granted ? (
                        <span className="perm-allowed">
                          <Check size={13} strokeWidth={2.2} />
                          Allowed
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="perm-allow-btn"
                          aria-label={`Allow ${p.label}`}
                          onClick={() => onRequestPermission(p.key)}
                        >
                          Allow
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>

              <div className="sheet-group">
                <div className="sheet-row">
                  <span className="sheet-label">Recordings</span>
                  <button
                    type="button"
                    className="sheet-folder-btn"
                    onClick={onOpenFolder}
                    title={settings.recordingsDir}
                  >
                    <span>{shortDir}</span>
                    <ChevronRight size={13} />
                  </button>
                </div>
              </div>
            </>
          ) : tab === 'transcription' ? (
            <>
              <div className="sheet-group">
                <div className="sheet-row">
                  <span className="sheet-label">Auto-transcribe after calls</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.autoTranscribe}
                    aria-label="Auto-transcribe after calls"
                    className={`mac-toggle ${settings.autoTranscribe ? 'on' : ''}`}
                    onClick={() => void save({ autoTranscribe: !settings.autoTranscribe })}
                  >
                    <span className="mac-toggle-knob" />
                  </button>
                </div>
              </div>

              <div className="sheet-group">
                <div className="sheet-row">
                  <span className="sheet-label">Engine</span>
                  <div className="inline-segmented">
                    <button
                      type="button"
                      aria-pressed={settings.transcriptionProvider === 'local-rumble'}
                      className={`inline-seg-btn ${settings.transcriptionProvider === 'local-rumble' ? 'active' : ''}`}
                      onClick={() => void save({ transcriptionProvider: 'local-rumble' })}
                    >
                      Rumble 2
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.transcriptionProvider === 'local-whisper'}
                      className={`inline-seg-btn ${settings.transcriptionProvider === 'local-whisper' ? 'active' : ''}`}
                      onClick={() => void save({ transcriptionProvider: 'local-whisper' })}
                    >
                      Whisper
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.transcriptionProvider === 'sarvam'}
                      className={`inline-seg-btn ${settings.transcriptionProvider === 'sarvam' ? 'active' : ''}`}
                      onClick={() => void save({ transcriptionProvider: 'sarvam' })}
                    >
                      Sarvam AI
                    </button>
                  </div>
                </div>

                <div className="sheet-row">
                  <span className="sheet-label">Language</span>
                  <div className="inline-segmented">
                    <button
                      type="button"
                      aria-pressed={settings.transcriptionLanguage === 'hinglish'}
                      className={`inline-seg-btn ${settings.transcriptionLanguage === 'hinglish' ? 'active' : ''}`}
                      onClick={() => void save({ transcriptionLanguage: 'hinglish' })}
                    >
                      Hinglish
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.transcriptionLanguage === 'en'}
                      className={`inline-seg-btn ${settings.transcriptionLanguage === 'en' ? 'active' : ''}`}
                      onClick={() => void save({ transcriptionLanguage: 'en' })}
                    >
                      English
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.transcriptionLanguage === 'hi'}
                      className={`inline-seg-btn ${settings.transcriptionLanguage === 'hi' ? 'active' : ''}`}
                      onClick={() => void save({ transcriptionLanguage: 'hi' })}
                    >
                      Hindi
                    </button>
                  </div>
                </div>

                {settings.transcriptionProvider === 'sarvam' && (
                  <div className="sheet-row">
                    <span className="sheet-label">API Key</span>
                    <SettingInput
                      key="sarvamApiKey"
                      type="password"
                      label="Sarvam API key"
                      placeholder="Sarvam subscription key"
                      value={settings.sarvamApiKey}
                      onCommit={(value) => void save({ sarvamApiKey: value })}
                    />
                  </div>
                )}
              </div>

              <div className="sheet-footnote">
                {settings.transcriptionProvider === 'local-rumble'
                  ? localModel.rumbleVenvReady && localModel.rumbleModelCached
                    ? 'Rumble-2-Flash · 0.5B MLX on Metal GPU (3–6× faster, Hinglish)'
                    : 'Rumble-2-Flash (~726 MB MLX) sets up automatically on first run'
                  : settings.transcriptionProvider === 'local-whisper'
                    ? localModel.whisperCliAvailable
                      ? localModel.modelDownloaded
                        ? 'Whisper Large v3 Turbo · Local on Metal GPU'
                        : `Downloads Whisper Large v3 Turbo (~${localModel.modelSizeMB} MB) on first use`
                      : 'Install whisper-cpp via Homebrew to enable Whisper'
                    : settings.sarvamApiKey.trim()
                      ? 'Sarvam Saaras v4 · Cloud, sends call audio to Sarvam · Hindi + English'
                      : 'Add your Sarvam API key to use this engine. Call audio is sent to Sarvam.'}
              </div>
            </>
          ) : (
            <>
              <div className="sheet-group">
                <div className="sheet-row">
                  <span className="sheet-label">Auto-generate after transcription</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.autoGenerateNotes}
                    aria-label="Auto-generate notes after transcription"
                    className={`mac-toggle ${settings.autoGenerateNotes ? 'on' : ''}`}
                    onClick={() =>
                      void save({ autoGenerateNotes: !settings.autoGenerateNotes })
                    }
                  >
                    <span className="mac-toggle-knob" />
                  </button>
                </div>
              </div>

              <div className="sheet-group">
                <div className="sheet-row">
                  <span className="sheet-label">Agent</span>
                  <div className="inline-segmented">
                    <button
                      type="button"
                      aria-pressed={settings.notesAgentProvider === 'codex'}
                      className={`inline-seg-btn ${settings.notesAgentProvider === 'codex' ? 'active' : ''}`}
                      onClick={() => void save({ notesAgentProvider: 'codex' })}
                    >
                      Codex
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.notesAgentProvider === 'claude'}
                      className={`inline-seg-btn ${settings.notesAgentProvider === 'claude' ? 'active' : ''}`}
                      onClick={() => void save({ notesAgentProvider: 'claude' })}
                    >
                      Claude
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.notesAgentProvider === 'webhook'}
                      className={`inline-seg-btn ${settings.notesAgentProvider === 'webhook' ? 'active' : ''}`}
                      onClick={() => void save({ notesAgentProvider: 'webhook' })}
                    >
                      Webhook
                    </button>
                  </div>
                </div>

                {(settings.notesAgentProvider === 'codex' ||
                  settings.notesAgentProvider === 'claude') && (
                  <div className="sheet-row">
                    <span className="sheet-label">Model</span>
                    <SettingInput
                      key="notesModel"
                      type="text"
                      label="Notes model"
                      placeholder="Default model"
                      value={settings.notesModel}
                      onCommit={(value) => void save({ notesModel: value })}
                    />
                  </div>
                )}

                <div className="sheet-row">
                  <span className="sheet-label">Webhook URL</span>
                  <SettingInput
                    key="notesWebhookUrl"
                    type="url"
                    label="Webhook URL"
                    placeholder={
                      settings.notesAgentProvider === 'webhook'
                        ? 'https://… (required)'
                        : 'Optional POST URL'
                    }
                    value={settings.notesWebhookUrl}
                    invalid={webhookInvalid}
                    onCommit={(value) => void save({ notesWebhookUrl: value })}
                  />
                </div>
              </div>

              <div className="sheet-footnote">
                {settings.notesAgentProvider === 'codex'
                  ? notesAgents.codexAvailable
                    ? 'Runs headless codex exec automatically when transcription finishes.'
                    : 'Codex CLI not found in ~/.local/bin/codex.'
                  : settings.notesAgentProvider === 'claude'
                    ? notesAgents.claudeAvailable
                      ? 'Runs headless claude -p automatically when transcription finishes.'
                      : 'Claude Code CLI not found in ~/.local/bin/claude.'
                    : settings.notesAgentProvider === 'off'
                      ? 'Choose an agent to generate notes.'
                      : webhookUrl
                        ? 'POSTs meeting JSON to your webhook; saves {"markdown"} if returned.'
                        : 'Add a webhook URL to generate notes this way.'}
              </div>
              {webhookInvalid && (
                <div className="sheet-footnote sheet-warning" role="alert">
                  The webhook URL must start with https:// or http://
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
