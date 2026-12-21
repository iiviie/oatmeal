import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, X, Minus, Plus } from 'lucide-react';
import { LOOKS, TEXT_SIZES, type Look } from '../utils/layout';
import {
  AppSettings,
  LocalModelStatus,
  NotesAgentAvailability,
  PermissionsState,
  TranscriptionSetup,
} from '@shared/types';

interface SettingsPopoverProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  permissions: PermissionsState;
  localModel: LocalModelStatus;
  notesAgents: NotesAgentAvailability;
  transcriptionSetup?: TranscriptionSetup;
  onUpdateSettings: (patch: Partial<AppSettings>) => void | Promise<unknown>;
  onRequestPermission: (kind: 'microphone' | 'systemAudio' | 'automation') => void;
  onOpenFolder: () => void;
  look?: Look;
  textSize?: number;
  onLook?: (look: Look) => void;
  onTextSize?: (step: -1 | 1) => void;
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

type AgentState = 'ready' | 'missing' | 'signed-out' | 'unknown';

const AGENTS = {
  codex: {
    label: 'Codex',
    company: 'OpenAI',
    install: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
    signIn: 'codex login',
  },
  claude: {
    label: 'Claude Code',
    company: 'Anthropic',
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    signIn: 'claude auth login',
  },
} as const;

type AgentKey = keyof typeof AGENTS;

const AGENT_STATE_LABEL: Record<AgentState, string> = {
  ready: 'Ready',
  missing: 'Not installed',
  'signed-out': 'Signed out',
  unknown: 'Installed',
};

function agentState(agent: AgentKey, a: NotesAgentAvailability): AgentState {
  const available = agent === 'codex' ? a.codexAvailable : a.claudeAvailable;
  const signedIn = agent === 'codex' ? a.codexSignedIn : a.claudeSignedIn;
  if (!available) return 'missing';
  if (signedIn === false) return 'signed-out';
  return signedIn ? 'ready' : 'unknown';
}

const CommandRow: React.FC<{ label: string; command: string }> = ({ label, command }) => {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);

  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 1800);
    return () => clearTimeout(timer);
  }, [result]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  };

  return (
    <div className="row-extra">
      <div className="row-sub">{label}</div>
      <div className="command">
        <code title={command}>{command}</code>
        <button
          type="button"
          className="btn"
          aria-label={`Copy command: ${label}`}
          onClick={() => void copy()}
        >
          <span aria-live="polite">
            {result === 'copied' ? 'Copied' : result === 'failed' ? 'Copy failed' : 'Copy'}
          </span>
        </button>
      </div>
    </div>
  );
};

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
      className="field"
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
  transcriptionSetup,
  onUpdateSettings,
  onRequestPermission,
  onOpenFolder,
  look = 'oat',
  textSize = 15,
  onLook,
  onTextSize,
}) => {
  const [tab, setTab] = useState<SettingsTab>('general');
  const [showAllPerms, setShowAllPerms] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // Coming back from Terminal after an install or sign-in
    const recheck = () => void window.oatmeal?.refreshSetup?.().catch(() => undefined);
    window.addEventListener('focus', recheck);
    return () => window.removeEventListener('focus', recheck);
  }, [open]);

  useEffect(() => setPrepareError(null), [settings.transcriptionProvider]);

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

  const prepare = async () => {
    if (!window.oatmeal.prepareTranscription) return;
    setPreparing(true);
    setPrepareError(null);
    try {
      await window.oatmeal.prepareTranscription();
    } catch {
      setPrepareError('The download did not finish. Check your internet connection and try again.');
    } finally {
      setPreparing(false);
    }
  };

  const checkAgain = async () => {
    setChecking(true);
    try {
      await window.oatmeal.refreshSetup?.();
      setCheckFailed(false);
    } catch {
      setCheckFailed(true);
    } finally {
      setChecking(false);
    }
  };

  const checkAgainButton = (
    <button
      type="button"
      className="btn"
      disabled={checking}
      onClick={() => void checkAgain()}
    >
      {checking ? 'Checking…' : checkFailed ? 'Check failed, try again' : 'Check again'}
    </button>
  );

  const engine = settings.transcriptionProvider;
  const rumbleUnsupported = localModel.appleSilicon === false;
  const engineBlocked =
    (engine === 'local-rumble' && rumbleUnsupported) ||
    (engine === 'local-whisper' && !localModel.whisperCliAvailable) ||
    (engine === 'sarvam' && !settings.sarvamApiKey.trim());
  const engineReady =
    !engineBlocked &&
    (engine === 'sarvam' ||
      (engine === 'local-rumble'
        ? localModel.rumbleVenvReady && localModel.rumbleModelCached
        : localModel.modelDownloaded));
  const setupStage = transcriptionSetup?.stage;
  const settingUp =
    !engineReady &&
    !engineBlocked &&
    (preparing || setupStage === 'installing-runtime' || setupStage === 'downloading-model');
  const setupPct =
    settingUp && typeof transcriptionSetup?.progressPct === 'number'
      ? Math.max(0, Math.min(100, Math.round(transcriptionSetup.progressPct)))
      : null;
  const setupError =
    settingUp || engineReady || engineBlocked
      ? null
      : ((setupStage === 'error' ? transcriptionSetup?.error : null) ?? prepareError);
  const engineNeedsGB =
    engine === 'local-rumble'
      ? localModel.rumbleVenvReady
        ? 1.5
        : 3
      : localModel.modelSizeMB / 1000 + 1;
  const lowDisk =
    engine !== 'sarvam' &&
    !engineReady &&
    localModel.freeDiskGB !== undefined &&
    localModel.freeDiskGB < engineNeedsGB;

  const provider = settings.notesAgentProvider;
  const codexState = agentState('codex', notesAgents);
  const claudeState = agentState('claude', notesAgents);
  const agentStates = { codex: codexState, claude: claudeState };
  const usable = (state: AgentState) => state === 'ready' || state === 'unknown';
  const activeAgent: AgentKey | null =
    provider === 'codex' || provider === 'claude'
      ? provider
      : provider === 'auto'
        ? usable(codexState)
          ? 'codex'
          : usable(claudeState)
            ? 'claude'
            : null
        : null;
  const shownAgents: AgentKey[] =
    provider === 'auto'
      ? ['codex', 'claude']
      : provider === 'codex' || provider === 'claude'
        ? [provider]
        : [];
  const lastUnready = shownAgents.filter((a) => agentStates[a] !== 'ready').pop();
  const agentsToFix =
    activeAgent && usable(agentStates[activeAgent])
      ? []
      : shownAgents.filter((a) => !usable(agentStates[a]));

  const webhookUrl = settings.notesWebhookUrl.trim();
  const webhookInvalid = webhookUrl !== '' && !isHttpUrl(webhookUrl);

  const shortDir = settings.recordingsDir.replace(/^\/Users\/[^/]+/, '~');

  const permRows: Array<{
    key: 'systemAudio' | 'microphone' | 'automation';
    label: string;
    granted: boolean;
  }> = [
    { key: 'systemAudio', label: 'System audio', granted: permissions.systemAudio === 'authorized' },
    { key: 'microphone', label: 'Microphone', granted: permissions.microphone === 'authorized' },
    { key: 'automation', label: 'Browser access', granted: permissions.automation === 'authorized' },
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
          <div className="segmented" role="tablist" aria-label="Settings sections">
            {TABS.map((t) => (
              <button
                key={t.key}
                id={`settings-tab-${t.key}`}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                aria-controls="settings-panel"
                tabIndex={tab === t.key ? 0 : -1}
                className={`seg ${tab === t.key ? 'active' : ''}`}
                onClick={() => setTab(t.key)}
                onKeyDown={onTabKeyDown}
              >
                {t.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="icon-btn"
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
            <div className="footnote warn" role="alert">
              Couldn’t save that change. Please try again.
            </div>
          )}
          {tab === 'general' ? (
            <>
              <div className="row-group">
                <div className="row">
                  <span>Look</span>
                  <div className="segmented" role="group" aria-label="Look">
                    {LOOKS.map((name) => (
                      <button
                        key={name}
                        type="button"
                        className={`seg ${look === name ? 'active' : ''}`}
                        aria-pressed={look === name}
                        onClick={() => onLook?.(name)}
                      >
                        {name === 'oat' ? 'Oat' : 'Graphite'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="row">
                  <span>Text size</span>
                  <div className="stepper" role="group" aria-label="Text size">
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="Smaller text"
                      title="Smaller (⌘−)"
                      disabled={textSize <= TEXT_SIZES[0]}
                      onClick={() => onTextSize?.(-1)}
                    >
                      <Minus size={14} strokeWidth={1.75} />
                    </button>
                    <span className="tabular" aria-live="polite">{textSize}</span>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="Bigger text"
                      title="Bigger (⌘+)"
                      disabled={textSize >= TEXT_SIZES[TEXT_SIZES.length - 1]}
                      onClick={() => onTextSize?.(1)}
                    >
                      <Plus size={14} strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              </div>

              <div className="row-group">
                <div className="row">
                  <span>Notice Meet and Slack calls</span>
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

                <div className={`row ${!settings.watcherEnabled ? 'disabled' : ''}`}>
                  <span>
                    {Math.max(3, settings.countdownSeconds || 5)}-second countdown, then record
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

                <div className="row">
                  <span>Launch at login</span>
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

              <div className="row-group">
                {allPermsGranted && !showAllPerms ? (
                  <button
                    type="button"
                    className="row"
                    onClick={() => setShowAllPerms(true)}
                  >
                    <span>Permissions</span>
                    <span className="ok-label">
                      <Check size={13} strokeWidth={2.2} />
                      <span>All allowed</span>
                      <ChevronRight size={13} />
                    </span>
                  </button>
                ) : (
                  permRows.map((p) => (
                    <div key={p.key} className="row">
                      <span>{p.label}</span>
                      {p.granted ? (
                        <span className="ok-label">
                          <Check size={13} strokeWidth={2.2} />
                          Allowed
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="btn"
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

              <div className="row-group">
                <div className="row">
                  <span>Recordings</span>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={onOpenFolder}
                    title={settings.recordingsDir}
                  >
                    <span>{shortDir}</span>
                    <ChevronRight size={13} />
                  </button>
                </div>
              </div>

              <div className="row-group">
                <div className="row">
                  <span>Setup</span>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      void save({ setupCompleted: false });
                      onClose();
                    }}
                  >
                    <span>Run again</span>
                    <ChevronRight size={13} />
                  </button>
                </div>
              </div>
            </>
          ) : tab === 'transcription' ? (
            <>
              <div className="row-group">
                <div className="row">
                  <span>Transcribe automatically</span>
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

              <div className="row-group">
                <div className="row">
                  <span>Engine</span>
                  <div className="segmented">
                    <button
                      type="button"
                      aria-pressed={settings.transcriptionProvider === 'local-rumble'}
                      className={`seg ${settings.transcriptionProvider === 'local-rumble' ? 'active' : ''}`}
                      disabled={rumbleUnsupported}
                      title={rumbleUnsupported ? 'Needs a Mac with Apple silicon' : undefined}
                      onClick={() => void save({ transcriptionProvider: 'local-rumble' })}
                    >
                      Rumble 2
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.transcriptionProvider === 'local-whisper'}
                      className={`seg ${settings.transcriptionProvider === 'local-whisper' ? 'active' : ''} ${localModel.whisperCliAvailable ? '' : 'unavailable'}`}
                      title={localModel.whisperCliAvailable ? undefined : 'whisper-cpp is not installed'}
                      onClick={() => void save({ transcriptionProvider: 'local-whisper' })}
                    >
                      Whisper
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.transcriptionProvider === 'sarvam'}
                      className={`seg ${settings.transcriptionProvider === 'sarvam' ? 'active' : ''}`}
                      onClick={() => void save({ transcriptionProvider: 'sarvam' })}
                    >
                      Sarvam
                    </button>
                  </div>
                </div>

                <div className="row">
                  <span>Language</span>
                  <div className="segmented">
                    <button
                      type="button"
                      aria-pressed={settings.transcriptionLanguage === 'hinglish'}
                      className={`seg ${settings.transcriptionLanguage === 'hinglish' ? 'active' : ''}`}
                      onClick={() => void save({ transcriptionLanguage: 'hinglish' })}
                    >
                      Hinglish
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.transcriptionLanguage === 'en'}
                      className={`seg ${settings.transcriptionLanguage === 'en' ? 'active' : ''}`}
                      onClick={() => void save({ transcriptionLanguage: 'en' })}
                    >
                      English
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.transcriptionLanguage === 'hi'}
                      className={`seg ${settings.transcriptionLanguage === 'hi' ? 'active' : ''}`}
                      onClick={() => void save({ transcriptionLanguage: 'hi' })}
                    >
                      Hindi
                    </button>
                  </div>
                </div>

                {settings.transcriptionProvider === 'sarvam' && (
                  <div className="row">
                    <span>API key</span>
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

                <div className="row">
                  <span>Status</span>
                  {settingUp ? (
                    <span className="row-side">
                      {setupPct === null ? 'Setting up…' : `Setting up… ${setupPct}%`}
                    </span>
                  ) : engineReady ? (
                    <span className="ok-label">
                      <Check size={13} strokeWidth={2.2} />
                      Ready
                    </span>
                  ) : engine === 'sarvam' ? (
                    <span className="row-side">Needs an API key</span>
                  ) : engineBlocked ? (
                    <span className="row-side">
                      {engine === 'local-whisper' ? 'Not installed' : 'Not available on this Mac'}
                      {engine === 'local-whisper' && checkAgainButton}
                    </span>
                  ) : (
                    <button type="button" className="btn" onClick={() => void prepare()}>
                      {setupError ? 'Try again' : 'Download'}
                    </button>
                  )}
                </div>

                {settingUp && (
                  <div
                    className="progress"
                    role="progressbar"
                    aria-label="Transcription setup"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={setupPct ?? undefined}
                  >
                    <span style={{ width: `${setupPct ?? 0}%` }} />
                  </div>
                )}

                {engine === 'local-whisper' && !localModel.whisperCliAvailable && (
                  <CommandRow
                    label="Run in Terminal (needs Homebrew)"
                    command="brew install whisper-cpp"
                  />
                )}
              </div>

              {setupError && (
                <div className="footnote warn" role="alert">
                  {setupError}
                </div>
              )}
              {lowDisk && (
                <div className="footnote warn">
                  Only {localModel.freeDiskGB?.toFixed(1)} GB free. This engine needs about{' '}
                  {engineNeedsGB.toFixed(1)} GB to set up.
                </div>
              )}
              <div className="footnote">
                {settingUp
                  ? `${(transcriptionSetup?.detail || 'Downloading').replace(/[.\u2026]+$/, '')}. You can close this window.`
                  : engine === 'sarvam'
                    ? 'Uploads the call audio to Sarvam, a cloud service.'
                    : engineBlocked
                      ? 'Calls are still recorded, and can be transcribed later.'
                      : engineReady
                        ? 'Audio stays on this Mac.'
                        : `One-time download, about ${engine === 'local-rumble' ? '726 MB plus its runtime' : `${localModel.modelSizeMB} MB`}. Audio stays on this Mac.`}
                {rumbleUnsupported && ' Rumble 2 needs a Mac with Apple silicon.'}
              </div>
            </>
          ) : (
            <>
              <div className="row-group">
                <div className="row">
                  <span>Write notes automatically</span>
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

              <div className="row-group">
                <div className="row">
                  <span>Agent</span>
                  <div className="segmented">
                    <button
                      type="button"
                      aria-pressed={settings.notesAgentProvider === 'auto'}
                      className={`seg ${settings.notesAgentProvider === 'auto' ? 'active' : ''}`}
                      onClick={() => void save({ notesAgentProvider: 'auto' })}
                    >
                      Automatic
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.notesAgentProvider === 'codex'}
                      className={`seg ${settings.notesAgentProvider === 'codex' ? 'active' : ''}`}
                      onClick={() => void save({ notesAgentProvider: 'codex' })}
                    >
                      Codex
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.notesAgentProvider === 'claude'}
                      className={`seg ${settings.notesAgentProvider === 'claude' ? 'active' : ''}`}
                      onClick={() => void save({ notesAgentProvider: 'claude' })}
                    >
                      Claude
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.notesAgentProvider === 'webhook'}
                      className={`seg ${settings.notesAgentProvider === 'webhook' ? 'active' : ''}`}
                      onClick={() => void save({ notesAgentProvider: 'webhook' })}
                    >
                      Webhook
                    </button>
                  </div>
                </div>

                {shownAgents.map((agent) => (
                  <div key={agent} className="row">
                    <span>{AGENTS[agent].label}</span>
                    {agentStates[agent] === 'ready' ? (
                      <span className="ok-label">
                        <Check size={13} strokeWidth={2.2} />
                        Ready
                      </span>
                    ) : (
                      <span className="row-side">
                        {AGENT_STATE_LABEL[agentStates[agent]]}
                        {agent === lastUnready && checkAgainButton}
                      </span>
                    )}
                  </div>
                ))}

                {agentsToFix.map((agent) => (
                  <CommandRow
                    key={`${agent}-${agentStates[agent]}`}
                    label={
                      agentStates[agent] === 'missing'
                        ? `Run in Terminal, then “${AGENTS[agent].signIn}”`
                        : 'Run in Terminal'
                    }
                    command={
                      agentStates[agent] === 'missing'
                        ? AGENTS[agent].install
                        : AGENTS[agent].signIn
                    }
                  />
                ))}

                {(settings.notesAgentProvider === 'codex' ||
                  settings.notesAgentProvider === 'claude') && (
                  <div className="row">
                    <span>Model</span>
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

                <div className="row">
                  <span>Webhook</span>
                  <SettingInput
                    key="notesWebhookUrl"
                    type="url"
                    label="Webhook URL"
                    placeholder={
                      settings.notesAgentProvider === 'webhook'
                        ? 'https://…'
                        : 'Optional'
                    }
                    value={settings.notesWebhookUrl}
                    invalid={webhookInvalid}
                    onCommit={(value) => void save({ notesWebhookUrl: value })}
                  />
                </div>
              </div>

              <div className="footnote">
                {activeAgent && usable(agentStates[activeAgent])
                  ? `${provider === 'auto' ? `Using ${AGENTS[activeAgent].label}. ` : ''}Sends the transcript to ${AGENTS[activeAgent].company}, on your own account.`
                  : shownAgents.length > 0
                    ? provider === 'auto'
                      ? 'Only notes need one of these.'
                      : 'Only notes need this. Everything else still works.'
                    : provider === 'off'
                      ? 'Choose an agent to generate notes.'
                      : webhookUrl
                        ? 'Receives the transcript, and can return {"markdown"}.'
                        : 'Add a URL that receives the transcript.'}
                {provider !== 'webhook' &&
                  webhookUrl &&
                  ' The webhook receives it too.'}
              </div>
              {webhookInvalid && (
                <div className="footnote warn" role="alert">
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
