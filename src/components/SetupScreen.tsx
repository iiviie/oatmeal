import React, { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import {
  AppSettings,
  LocalModelStatus,
  NotesAgentAvailability,
  PermissionsState,
  TranscriptionSetup,
} from '@shared/types';

type PermissionKind = 'microphone' | 'systemAudio' | 'automation';

const LOW_DISK_GB = 3;

interface RowAction {
  label: string;
  ariaLabel?: string;
  run: () => void;
}

interface RowView {
  status: string;
  ok?: boolean;
  why: string;
  help?: string;
  warn?: boolean;
  progressPct?: number;
  busy?: boolean;
  action?: 'prepare' | 'use-whisper' | 'settings' | 'recheck';
  actionLabel?: string;
}

export function describeTranscription(
  settings: AppSettings,
  model: LocalModelStatus,
  setup: TranscriptionSetup | undefined,
  canPrepare: boolean
): RowView {
  const why = 'Turns each recording into text you can read and search.';
  if (settings.transcriptionProvider === 'sarvam') {
    const hasKey = Boolean(settings.sarvamApiKey.trim());
    return {
      why: 'Sarvam transcribes in the cloud, so your audio is uploaded to Sarvam.',
      status: hasKey ? 'Ready' : 'Needs an API key',
      ok: hasKey,
      warn: !hasKey,
      action: 'settings',
      actionLabel: hasKey ? 'Change' : 'Add key',
    };
  }

  const isRumble = settings.transcriptionProvider === 'local-rumble';
  const noWhisper = !model.whisperCliAvailable;
  if ((isRumble && model.appleSilicon === false && noWhisper) || (!isRumble && noWhisper)) {
    return {
      why,
      status: isRumble ? 'Not available on Intel' : 'Whisper is not installed',
      warn: true,
      help: `${isRumble ? 'The default speech model needs an Apple Silicon Mac. ' : ''}Whisper needs the free whisper-cpp tool: with Homebrew, run “brew install whisper-cpp”. You can also choose another engine in Settings. Recording works either way.`,
      action: 'settings',
      actionLabel: 'Choose engine',
    };
  }
  if (isRumble && model.appleSilicon === false) {
    return {
      why,
      status: 'Not available on Intel',
      warn: true,
      help: 'The default speech model needs an Apple Silicon Mac. Whisper can run on this one, more slowly. Recording works either way.',
      action: 'use-whisper',
      actionLabel: 'Use Whisper',
    };
  }

  if (setup?.stage === 'installing-runtime' || setup?.stage === 'downloading-model') {
    return {
      why,
      status: setup.stage === 'installing-runtime' ? 'Preparing' : 'Downloading',
      busy: true,
      progressPct: setup.progressPct,
      help: `${setup.detail ? `${setup.detail} ` : ''}You can start using Oatmeal; this continues in the background.`,
    };
  }

  const installed = isRumble
    ? model.rumbleVenvReady && model.rumbleModelCached
    : model.whisperCliAvailable && model.modelDownloaded;
  if (installed) {
    return { why: `${why} It runs on this Mac.`, status: 'Ready', ok: true };
  }

  const size = isRumble ? 'about 726 MB plus its runtime' : `about ${model.modelSizeMB} MB`;
  const lowDisk = model.freeDiskGB !== undefined && model.freeDiskGB < LOW_DISK_GB;
  const diskNote = lowDisk
    ? `Only ${model.freeDiskGB!.toFixed(1)} GB is free on this Mac. Free up at least ${LOW_DISK_GB} GB before downloading.`
    : undefined;

  if (setup?.stage === 'error') {
    return {
      why,
      status: 'Setup did not finish',
      warn: true,
      help: [
        setup.error || 'Check your internet connection, then try again.',
        diskNote,
        'Your recordings are safe and can be transcribed later.',
      ]
        .filter(Boolean)
        .join(' '),
      action: canPrepare ? 'prepare' : 'settings',
      actionLabel: canPrepare ? 'Try again' : 'Settings',
    };
  }

  return {
    why: `${why} One-time download, ${size}. It then runs on this Mac.`,
    status: lowDisk ? 'Low disk space' : 'Not downloaded',
    warn: lowDisk,
    help: diskNote ?? (canPrepare ? undefined : 'It downloads the first time you transcribe.'),
    action: canPrepare ? 'prepare' : undefined,
    actionLabel: 'Download',
  };
}

export function describeNotes(settings: AppSettings, agents: NotesAgentAvailability): RowView {
  const byHand = 'You can still copy a prompt into any AI chat, or write notes by hand.';
  const provider = settings.notesAgentProvider;
  if (provider === 'off') {
    return { why: byHand, status: 'Off', action: 'settings', actionLabel: 'Change' };
  }
  if (provider === 'webhook') {
    const hasUrl = Boolean(settings.notesWebhookUrl.trim());
    return {
      why: 'Transcripts are sent to your webhook, which writes the notes.',
      status: hasUrl ? 'Webhook' : 'Needs a webhook URL',
      ok: hasUrl,
      warn: !hasUrl,
      action: 'settings',
      actionLabel: hasUrl ? 'Change' : 'Add URL',
    };
  }

  const info = {
    codex: {
      name: 'Codex',
      company: 'OpenAI',
      found: agents.codexAvailable,
      signedIn: agents.codexSignedIn,
    },
    claude: {
      name: 'Claude',
      company: 'Anthropic',
      found: agents.claudeAvailable,
      signedIn: agents.claudeSignedIn,
    },
  };
  const candidates = provider === 'auto' ? [info.codex, info.claude] : [info[provider]];
  const usable = candidates.find((a) => a.found && a.signedIn !== false);
  const prefix = provider === 'auto' ? 'Automatic: ' : '';
  if (usable) {
    return {
      why: `${usable.name} writes notes ${
        settings.autoGenerateNotes ? 'after each transcript' : 'when you ask'
      }. The transcript is sent to ${usable.company}.`,
      status: `${prefix}${usable.name} found`,
      ok: true,
      action: 'settings',
      actionLabel: 'Change',
    };
  }

  const signedOut = candidates.find((a) => a.found);
  if (signedOut) {
    return {
      why: byHand,
      status: `${signedOut.name} is signed out`,
      help: `Open Terminal, run “${signedOut.name.toLowerCase()}” and sign in, then check again.`,
      action: 'recheck',
      actionLabel: 'Check again',
    };
  }
  return {
    why: byHand,
    status: provider === 'auto' ? 'Automatic: none found' : `${info[provider].name} not found`,
    help: 'Install and sign in to the Codex or Claude command-line app to have notes written for you.',
    action: 'recheck',
    actionLabel: 'Check again',
  };
}

const PERMISSIONS: Array<{
  kind: PermissionKind;
  title: string;
  tag: string;
  why: string;
  help: string;
}> = [
  {
    kind: 'microphone',
    title: 'Microphone',
    tag: 'Required',
    why: 'Records your side of the conversation.',
    help: 'macOS asks only once. In System Settings › Privacy & Security › Microphone, turn on Oatmeal, then come back here.',
  },
  {
    kind: 'systemAudio',
    title: 'System audio',
    tag: 'Recommended',
    why: 'Needed to hear other people. Without it, only your voice is recorded.',
    help: 'In System Settings › Privacy & Security › Screen & System Audio Recording, turn on Oatmeal. If macOS asks, quit and reopen Oatmeal.',
  },
  {
    kind: 'automation',
    title: 'Browser access',
    tag: 'Optional',
    why: 'Lets Oatmeal notice when a Google Meet call is open. You can always start recording yourself.',
    help: 'Open your browser first, then try again. If you said no before, turn it on in System Settings › Privacy & Security › Automation, under Oatmeal.',
  },
];

const SetupRow: React.FC<{
  title: string;
  tag?: string;
  view: RowView;
  action?: RowAction;
  disabled?: boolean;
}> = ({ title, tag, view, action, disabled }) => (
  <li className="setup-row">
    <div className="setup-row-main">
      <div className="setup-row-title">
        <span>{title}</span>
        {tag && <span className="setup-tag">{tag}</span>}
      </div>
      <p className="setup-why">{view.why}</p>
      {view.help && <p className={`setup-help ${view.warn ? 'warn' : ''}`}>{view.help}</p>}
      {view.busy && (
        <div
          className="setup-progress"
          role="progressbar"
          aria-label={`${title} progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={
            view.progressPct === undefined ? undefined : Math.round(view.progressPct)
          }
        >
          <div
            className={`setup-progress-fill ${view.progressPct === undefined ? 'waiting' : ''}`}
            style={
              view.progressPct === undefined
                ? undefined
                : { width: `${Math.min(100, Math.max(0, view.progressPct))}%` }
            }
          />
        </div>
      )}
    </div>
    <div className="setup-row-side">
      <span
        className={`setup-status tabular ${view.ok ? 'ok' : view.warn ? 'warn' : ''}`}
        role="status"
      >
        {view.ok && <Check size={13} strokeWidth={2.2} />}
        {view.status}
        {view.busy && view.progressPct !== undefined && ` ${Math.round(view.progressPct)}%`}
      </span>
      {action && (
        <button
          type="button"
          className="perm-allow-btn"
          aria-label={action.ariaLabel}
          disabled={disabled}
          onClick={action.run}
        >
          {action.label}
        </button>
      )}
    </div>
  </li>
);

export interface SetupScreenProps {
  settings: AppSettings;
  permissions: PermissionsState;
  localModel: LocalModelStatus;
  notesAgents: NotesAgentAvailability;
  transcriptionSetup?: TranscriptionSetup;
  onRequestPermission: (kind: PermissionKind) => Promise<unknown>;
  onPrepareTranscription?: () => Promise<unknown>;
  onRefresh: () => Promise<unknown>;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<unknown>;
  onOpenSettings: () => void;
  onDone: () => void;
}

export const SetupScreen: React.FC<SetupScreenProps> = ({
  settings,
  permissions,
  localModel,
  notesAgents,
  transcriptionSetup,
  onRequestPermission,
  onPrepareTranscription,
  onRefresh,
  onUpdateSettings,
  onOpenSettings,
  onDone,
}) => {
  const [pending, setPending] = useState<string | null>(null);
  const [asked, setAsked] = useState<Partial<Record<PermissionKind, boolean>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;

  // Permissions and CLIs are changed in other apps, so look again on return.
  useEffect(() => {
    const refresh = () => {
      if (pendingRef.current) return;
      refreshRef.current().catch((err) => console.error('Setup refresh failed', err));
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  const run = async (key: string, action: () => Promise<unknown>, message: string) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(key);
    setFailure(null);
    try {
      await action();
    } catch (err) {
      console.error(message, err);
      setFailure(message);
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  };

  const prepare = () => {
    if (!onPrepareTranscription) return;
    setFailure(null);
    // Not run(): the download may last minutes and must not block the other rows.
    onPrepareTranscription().catch((err) => {
      console.error('Transcription setup failed', err);
      setFailure('Transcription could not be set up. You can try again, or do it later.');
    });
  };

  const actionFor = (view: RowView): RowAction | undefined => {
    if (!view.action || !view.actionLabel) return undefined;
    const label = view.actionLabel;
    switch (view.action) {
      case 'prepare':
        return { label, ariaLabel: `${label}: transcription model`, run: prepare };
      case 'use-whisper':
        return {
          label,
          run: () =>
            void run(
              'whisper',
              () => onUpdateSettings({ transcriptionProvider: 'local-whisper' }),
              'Could not save that change. Please try again.'
            ),
        };
      case 'settings':
        return { label, ariaLabel: `${label} in Settings`, run: onOpenSettings };
      case 'recheck':
        return {
          label: pending === 'recheck' ? 'Checking…' : label,
          run: () => void run('recheck', onRefresh, 'Could not check again.'),
        };
    }
  };

  const transcription = describeTranscription(
    settings,
    localModel,
    transcriptionSetup,
    Boolean(onPrepareTranscription)
  );
  const notes = describeNotes(settings, notesAgents);

  return (
    <div className="detail-scroll">
      <div className="setup-column">
        <h1 className="setup-title">Set up Oatmeal</h1>
        <p className="setup-intro">
          Oatmeal records your calls and turns them into text. Everything here can wait, and you can
          change it later in Settings.
        </p>

        {failure && (
          <p className="setup-help warn" role="alert">
            {failure}
          </p>
        )}

        <ul className="setup-list">
          {PERMISSIONS.map((p) => {
            const status = permissions[p.kind];
            const granted = status === 'authorized';
            const blocked = status === 'denied' || (!granted && asked[p.kind] === true);
            const restricted = status === 'restricted';
            const isPending = pending === p.kind;
            const view: RowView = {
              why: p.why,
              ok: granted,
              warn: (blocked || restricted) && !isPending,
              status: granted
                ? 'Allowed'
                : isPending
                  ? 'Waiting for macOS'
                  : restricted
                    ? 'Restricted'
                    : status === 'denied'
                      ? 'Turned off'
                      : 'Not allowed yet',
              help: isPending
                ? undefined
                : restricted
                  ? 'This Mac is managed, and its administrator controls this permission.'
                  : blocked
                    ? p.help
                    : undefined,
            };
            return (
              <SetupRow
                key={p.kind}
                title={p.title}
                tag={p.tag}
                view={view}
                disabled={pending !== null}
                action={
                  granted || restricted
                    ? undefined
                    : {
                        label: status === 'denied' ? 'Open Settings' : blocked ? 'Try again' : 'Allow',
                        ariaLabel:
                          status === 'denied'
                            ? `Open System Settings for ${p.title}`
                            : `Allow ${p.title}`,
                        run: () =>
                          void run(
                            p.kind,
                            async () => {
                              await onRequestPermission(p.kind);
                              setAsked((prev) => ({ ...prev, [p.kind]: true }));
                            },
                            'Could not ask macOS for access. Please try again.'
                          ),
                      }
                }
              />
            );
          })}
          <SetupRow
            title="Transcription"
            view={transcription}
            action={actionFor(transcription)}
            disabled={transcription.action === 'use-whisper' && pending !== null}
          />
          <SetupRow
            title="Notes"
            tag="Optional"
            view={notes}
            action={actionFor(notes)}
            disabled={notes.action === 'recheck' && pending !== null}
          />
        </ul>

        <p className="setup-privacy">
          Recordings stay on this Mac. Data goes elsewhere only with these options: notes by Codex
          (OpenAI) or Claude (Anthropic) send the transcript, a webhook sends it to your URL, and
          Sarvam transcription uploads the audio.
        </p>

        <button type="button" className="empty-cta" onClick={onDone}>
          Start using Oatmeal
        </button>
      </div>
    </div>
  );
};
