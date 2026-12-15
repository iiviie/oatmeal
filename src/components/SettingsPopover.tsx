import React from 'react';
import { Check } from 'lucide-react';
import { AppSettings, PermissionsState } from '@shared/types';

interface SettingsPopoverProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  permissions: PermissionsState;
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
      <div className="settings-popover" role="dialog" aria-label="Detection and Permissions">
        <div className="popover-section">
          <div className="setting-row">
            <div className="setting-text">
              <span className="setting-title">Listen for Meet & Huddles</span>
              <span className="setting-sub">Watches Chrome, Brave, Safari & Slack</span>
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
              <span className="setting-sub">Reads Meet URL & tab title</span>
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
