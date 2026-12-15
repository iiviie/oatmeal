import React from 'react';
import { Check } from 'lucide-react';
import { AppSettings, LocalModelStatus, PermissionsState } from '@shared/types';

interface SettingsPopoverProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  permissions: PermissionsState;
  localModel: LocalModelStatus;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onRequestPermission: (kind: 'microphone' | 'systemAudio' | 'automation') => void;
  onOpenFolder: () => void;
  onSimulateMeeting: (source: 'google-meet' | 'slack-huddle') => void;
}

export const SettingsPopover: React.FC<SettingsPopoverProps> = ({
  open,
  onClose,
  settings,
  permissions,
  localModel,
  onUpdateSettings,
  onRequestPermission,
  onOpenFolder,
  onSimulateMeeting,
}) => {
  if (!open) return null;

  const shortDir = settings.recordingsDir.replace(/^\/Users\/[^/]+/, '~');

  return (
    <>
      <div className="popover-backdrop" onClick={onClose} />
      <div className="settings-popover" role="dialog" aria-label="Detection and Settings">
        <div className="popover-section">
          <div className="popover-eyebrow">Detection &amp; Background</div>

          <div className="setting-row">
            <div className="setting-text">
              <span className="setting-title">Listen for Meet &amp; Huddles</span>
              <span className="setting-sub">Watches Chrome, Brave, Safari &amp; Slack</span>
            </div>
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

          <div className={`setting-row ${!settings.watcherEnabled ? 'disabled' : ''}`}>
            <div className="setting-text">
              <span className="setting-title">Auto-record with 5s alert</span>
              <span className="setting-sub">Cancellable top-right countdown</span>
            </div>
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

          <div className="setting-row">
            <div className="setting-text">
              <span className="setting-title">Launch at login</span>
              <span className="setting-sub">Closing window keeps Oatmeal in menu bar</span>
            </div>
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

        <div className="popover-section">
          <div className="popover-eyebrow">Transcription (Hindi + English)</div>

          <div className="setting-row">
            <div className="setting-text">
              <span className="setting-title">Auto-transcribe meetings</span>
              <span className="setting-sub">Labels Mic as You, Call as Them</span>
            </div>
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

          <div className="setting-stack">
            <span className="setting-sub">Engine</span>
            <div className="mini-segmented">
              <button
                type="button"
                className={`mini-seg-btn ${settings.transcriptionProvider === 'local-whisper' ? 'active' : ''}`}
                onClick={() => onUpdateSettings({ transcriptionProvider: 'local-whisper' })}
              >
                Local Whisper
              </button>
              <button
                type="button"
                className={`mini-seg-btn ${settings.transcriptionProvider === 'sarvam' ? 'active' : ''}`}
                onClick={() => onUpdateSettings({ transcriptionProvider: 'sarvam' })}
              >
                Sarvam AI (Hinglish)
              </button>
            </div>
          </div>

          <div className="setting-stack">
            <span className="setting-sub">Language</span>
            <div className="mini-segmented">
              <button
                type="button"
                className={`mini-seg-btn ${settings.transcriptionLanguage === 'hinglish' ? 'active' : ''}`}
                onClick={() => onUpdateSettings({ transcriptionLanguage: 'hinglish' })}
              >
                Hinglish
              </button>
              <button
                type="button"
                className={`mini-seg-btn ${settings.transcriptionLanguage === 'en' ? 'active' : ''}`}
                onClick={() => onUpdateSettings({ transcriptionLanguage: 'en' })}
              >
                English
              </button>
              <button
                type="button"
                className={`mini-seg-btn ${settings.transcriptionLanguage === 'hi' ? 'active' : ''}`}
                onClick={() => onUpdateSettings({ transcriptionLanguage: 'hi' })}
              >
                Hindi
              </button>
            </div>
          </div>

          {settings.transcriptionProvider === 'local-whisper' ? (
            <div className="model-hint">
              {localModel.whisperCliAvailable
                ? localModel.modelDownloaded
                  ? `${localModel.modelName} ready locally on Metal GPU.`
                  : `${localModel.modelName} (~${localModel.modelSizeMB} MB) downloads once on first run.`
                : 'Install whisper-cpp via Homebrew for local Metal transcription.'}
            </div>
          ) : (
            <div className="setting-stack">
              <span className="setting-sub">Sarvam API Key (saaras:v4 codemix)</span>
              <input
                type="password"
                className="compact-input"
                placeholder="Paste api-subscription-key…"
                value={settings.sarvamApiKey}
                onChange={(e) => onUpdateSettings({ sarvamApiKey: e.target.value })}
              />
            </div>
          )}
        </div>

        <div className="popover-section">
          <div className="popover-eyebrow">macOS Permissions</div>

          <div className="setting-row">
            <div className="setting-text">
              <span className="setting-title">System Audio</span>
              <span className="setting-sub">Captures people speaking in your call</span>
            </div>
            {permissions.systemAudio === 'authorized' ? (
              <span className="perm-allowed">
                <Check size={13} strokeWidth={2.2} />
                Allowed
              </span>
            ) : (
              <button
                type="button"
                className="perm-allow-btn"
                onClick={() => onRequestPermission('systemAudio')}
              >
                Allow
              </button>
            )}
          </div>

          <div className="setting-row">
            <div className="setting-text">
              <span className="setting-title">Microphone</span>
              <span className="setting-sub">Captures your voice ({permissions.defaultInputDevice})</span>
            </div>
            {permissions.microphone === 'authorized' ? (
              <span className="perm-allowed">
                <Check size={13} strokeWidth={2.2} />
                Allowed
              </span>
            ) : (
              <button
                type="button"
                className="perm-allow-btn"
                onClick={() => onRequestPermission('microphone')}
              >
                Allow
              </button>
            )}
          </div>

          <div className="setting-row">
            <div className="setting-text">
              <span className="setting-title">Browser Automation</span>
              <span className="setting-sub">Reads Meet URL &amp; tab title</span>
            </div>
            {permissions.automation === 'authorized' ? (
              <span className="perm-allowed">
                <Check size={13} strokeWidth={2.2} />
                Allowed
              </span>
            ) : (
              <button
                type="button"
                className="perm-allow-btn"
                onClick={() => onRequestPermission('automation')}
              >
                Allow
              </button>
            )}
          </div>
        </div>

        <div className="popover-section">
          <div className="popover-eyebrow">Preview Auto-Record Alert</div>
          <div className="test-alert-row">
            <button
              type="button"
              className="subtle-chip-btn"
              onClick={() => {
                onClose();
                onSimulateMeeting('google-meet');
              }}
            >
              Test Meet alert
            </button>
            <button
              type="button"
              className="subtle-chip-btn"
              onClick={() => {
                onClose();
                onSimulateMeeting('slack-huddle');
              }}
            >
              Test Huddle alert
            </button>
          </div>
        </div>

        <div className="popover-footer">
          <span className="popover-path" title={settings.recordingsDir}>
            Saved in {shortDir}
          </span>
          <button type="button" className="popover-link" onClick={onOpenFolder}>
            Open folder
          </button>
        </div>
      </div>
    </>
  );
};
