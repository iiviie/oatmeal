import React, { useState } from 'react';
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
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onRequestPermission: (kind: 'microphone' | 'systemAudio' | 'automation') => void;
  onOpenFolder: () => void;
}

type SettingsTab = 'general' | 'transcription' | 'notes';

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

  if (!open) return null;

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
    <div className="modal-scrim" onClick={onClose}>
      <div
        className="settings-sheet"
        role="dialog"
        aria-label="Settings"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <div className="sheet-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'general'}
              className={`sheet-tab ${tab === 'general' ? 'active' : ''}`}
              onClick={() => setTab('general')}
            >
              General
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'transcription'}
              className={`sheet-tab ${tab === 'transcription' ? 'active' : ''}`}
              onClick={() => setTab('transcription')}
            >
              Transcription
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'notes'}
              className={`sheet-tab ${tab === 'notes' ? 'active' : ''}`}
              onClick={() => setTab('notes')}
            >
              Notes
            </button>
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

        <div className="sheet-body">
          {tab === 'general' ? (
            <>
              <div className="sheet-group">
                <div className="sheet-row">
                  <span className="sheet-label">Detect Meet &amp; Slack Huddles</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.watcherEnabled}
                    className={`mac-toggle ${settings.watcherEnabled ? 'on' : ''}`}
                    onClick={() => onUpdateSettings({ watcherEnabled: !settings.watcherEnabled })}
                  >
                    <span className="mac-toggle-knob" />
                  </button>
                </div>

                <div className={`sheet-row ${!settings.watcherEnabled ? 'disabled' : ''}`}>
                  <span className="sheet-label">5-second auto-record alert</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.autoRecordCountdown}
                    className={`mac-toggle ${settings.autoRecordCountdown ? 'on' : ''}`}
                    onClick={() =>
                      onUpdateSettings({ autoRecordCountdown: !settings.autoRecordCountdown })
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
                    className={`mac-toggle ${settings.openAtLogin ? 'on' : ''}`}
                    onClick={() => onUpdateSettings({ openAtLogin: !settings.openAtLogin })}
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
                    className={`mac-toggle ${settings.autoTranscribe ? 'on' : ''}`}
                    onClick={() => onUpdateSettings({ autoTranscribe: !settings.autoTranscribe })}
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
                      className={`inline-seg-btn ${settings.transcriptionProvider === 'local-rumble' ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ transcriptionProvider: 'local-rumble' })}
                    >
                      Rumble 2
                    </button>
                    <button
                      type="button"
                      className={`inline-seg-btn ${settings.transcriptionProvider === 'local-whisper' ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ transcriptionProvider: 'local-whisper' })}
                    >
                      Whisper
                    </button>
                    <button
                      type="button"
                      className={`inline-seg-btn ${settings.transcriptionProvider === 'sarvam' ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ transcriptionProvider: 'sarvam' })}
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
                      className={`inline-seg-btn ${settings.transcriptionLanguage === 'hinglish' ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ transcriptionLanguage: 'hinglish' })}
                    >
                      Hinglish
                    </button>
                    <button
                      type="button"
                      className={`inline-seg-btn ${settings.transcriptionLanguage === 'en' ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ transcriptionLanguage: 'en' })}
                    >
                      English
                    </button>
                    <button
                      type="button"
                      className={`inline-seg-btn ${settings.transcriptionLanguage === 'hi' ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ transcriptionLanguage: 'hi' })}
                    >
                      Hindi
                    </button>
                  </div>
                </div>

                {settings.transcriptionProvider === 'sarvam' && (
                  <div className="sheet-row">
                    <span className="sheet-label">API Key</span>
                    <input
                      type="password"
                      className="sheet-key-input"
                      placeholder="Sarvam subscription key"
                      value={settings.sarvamApiKey}
                      onChange={(e) => onUpdateSettings({ sarvamApiKey: e.target.value })}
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
                    : 'Sarvam Saaras v4 · Built for Hindi + English code-mixing'}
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
                    className={`mac-toggle ${settings.autoGenerateNotes ? 'on' : ''}`}
                    onClick={() =>
                      onUpdateSettings({ autoGenerateNotes: !settings.autoGenerateNotes })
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
                      className={`inline-seg-btn ${settings.notesAgentProvider === 'codex' ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ notesAgentProvider: 'codex' })}
                    >
                      Codex
                    </button>
                    <button
                      type="button"
                      className={`inline-seg-btn ${settings.notesAgentProvider === 'claude' ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ notesAgentProvider: 'claude' })}
                    >
                      Claude
                    </button>
                    <button
                      type="button"
                      className={`inline-seg-btn ${settings.notesAgentProvider === 'webhook' ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ notesAgentProvider: 'webhook' })}
                    >
                      Webhook
                    </button>
                  </div>
                </div>

                {(settings.notesAgentProvider === 'codex' ||
                  settings.notesAgentProvider === 'claude') && (
                  <div className="sheet-row">
                    <span className="sheet-label">Model</span>
                    <input
                      type="text"
                      className="sheet-key-input"
                      placeholder="Default model"
                      value={settings.notesModel}
                      onChange={(e) => onUpdateSettings({ notesModel: e.target.value })}
                    />
                  </div>
                )}

                <div className="sheet-row">
                  <span className="sheet-label">Webhook URL</span>
                  <input
                    type="url"
                    className="sheet-key-input"
                    placeholder={
                      settings.notesAgentProvider === 'webhook'
                        ? 'https://… (required)'
                        : 'Optional POST URL'
                    }
                    value={settings.notesWebhookUrl}
                    onChange={(e) => onUpdateSettings({ notesWebhookUrl: e.target.value })}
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
                    : 'POSTs meeting JSON to your webhook; saves {"markdown"} if returned.'}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
