export type MeetingSource = 'google-meet' | 'slack-huddle' | 'manual';

export type AudioTrackMode = 'all' | 'system' | 'mic';

export interface WaveformPeaks {
  all: number[];
  system: number[];
  mic: number[];
}

export interface RecordingFiles {
  mixed?: string;
  system?: string;
  mic?: string;
  peaks?: string;
}

export interface RecordingRecord {
  id: string;
  title: string;
  source: MeetingSource;
  meetingCode?: string;
  meetingUrl?: string;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  folderPath: string;
  files: RecordingFiles;
  peaks: WaveformPeaks;
  micDevice?: string;
}

export interface DetectedMeeting {
  meetingKey: string;
  source: Exclude<MeetingSource, 'manual'>;
  title: string;
  meetingCode?: string;
  meetingUrl?: string;
  browser?: string;
  detectedAt: number;
}

export interface ActiveRecordingState {
  id: string;
  title: string;
  source: MeetingSource;
  meetingKey?: string;
  meetingCode?: string;
  startedAt: number;
  elapsedSec: number;
  micActive: boolean;
  systemActive: boolean;
  micDevice?: string;
  autoTriggered: boolean;
}

export interface CountdownAlertState {
  phase: 'countdown' | 'started';
  meetingKey: string;
  source: Exclude<MeetingSource, 'manual'>;
  title: string;
  meetingCode?: string;
  totalSec: number;
  remainingMs: number;
}

export type PermissionStatus = 'authorized' | 'denied' | 'notDetermined' | 'restricted';

export interface PermissionsState {
  microphone: PermissionStatus;
  systemAudio: PermissionStatus;
  automation: PermissionStatus;
  defaultInputDevice: string;
}

export interface AppSettings {
  watcherEnabled: boolean;
  autoRecordCountdown: boolean;
  countdownSeconds: number;
  recordingsDir: string;
}

export interface WatcherStatus {
  enabled: boolean;
  autoRecord: boolean;
  state: 'listening' | 'paused' | 'recording' | 'needs-permission';
  activeDetection: DetectedMeeting | null;
  defaultInputDevice: string;
}

export interface AudioLevels {
  mic: number;
  system: number;
  elapsedSec: number;
  micFrames: number;
  systemFrames: number;
}

export interface AppStateSnapshot {
  recordings: RecordingRecord[];
  activeRecording: ActiveRecordingState | null;
  watcher: WatcherStatus;
  permissions: PermissionsState;
  settings: AppSettings;
}

export interface OatmealBridge {
  getState: () => Promise<AppStateSnapshot>;
  startManualRecording: (title?: string) => Promise<ActiveRecordingState | null>;
  stopRecording: () => Promise<RecordingRecord | null>;
  updateActiveTitle: (title: string) => Promise<void>;
  renameRecording: (id: string, title: string) => Promise<RecordingRecord | null>;
  deleteRecording: (id: string) => Promise<boolean>;
  revealInFinder: (targetPath: string) => Promise<void>;
  openRecordingsFolder: () => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  refreshPermissions: () => Promise<PermissionsState>;
  requestPermission: (kind: 'microphone' | 'systemAudio' | 'automation') => Promise<PermissionsState>;
  simulateMeeting: (source: 'google-meet' | 'slack-huddle') => Promise<void>;
  // Alert window actions
  cancelCountdown: () => Promise<void>;
  startCountdownNow: () => Promise<void>;
  stopFromAlert: () => Promise<void>;
  getAlertState: () => Promise<CountdownAlertState | null>;
  // Subscriptions
  onStateChange: (cb: (state: AppStateSnapshot) => void) => () => void;
  onAudioLevels: (cb: (levels: AudioLevels) => void) => () => void;
  onAlertState: (cb: (alert: CountdownAlertState | null) => void) => () => void;
}
