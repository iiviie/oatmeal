/** 'in-person' is a meeting in one room, recorded with the mic alone. */
export type MeetingSource = 'google-meet' | 'slack-huddle' | 'manual' | 'in-person';

export type AudioTrackMode = 'all' | 'system' | 'mic';

/** People in a room are told apart by voice and numbered in the order they first speak. */
export type SpeakerRole = 'you' | 'them' | `person-${number}`;

export type TranscriptionProvider = 'local-rumble' | 'local-whisper' | 'sarvam';

export type TranscriptionLanguage = 'hinglish' | 'en' | 'hi';

export type NotesAgentProvider = 'auto' | 'codex' | 'claude' | 'webhook' | 'off';

export interface NotesGenerationProgress {
  recordingId: string;
  status: 'generating' | 'done' | 'error';
  detail?: string;
  error?: string;
}

export interface NotesAgentAvailability {
  codexAvailable: boolean;
  claudeAvailable: boolean;
  /** Undefined when sign-in could not be determined. */
  codexSignedIn?: boolean;
  claudeSignedIn?: boolean;
}

export interface TranscriptionSetup {
  stage: 'idle' | 'installing-runtime' | 'downloading-model' | 'ready' | 'error';
  progressPct?: number;
  detail?: string;
  error?: string;
}

export interface TranscriptSegment {
  id: string;
  speaker: SpeakerRole;
  startSec: number;
  endSec: number;
  text: string;
}

export interface TranscriptData {
  segments: TranscriptSegment[];
  provider: TranscriptionProvider;
  language: TranscriptionLanguage;
  modelLabel: string;
  createdAt: number;
}

export interface MeetingNotes {
  markdown: string;
  updatedAt: number;
  generatedBy?: string;
}

export interface TranscriptionProgress {
  recordingId: string;
  status:
    | 'downloading-model'
    | 'preparing'
    | 'finding-speakers'
    | 'transcribing-mic'
    | 'transcribing-system'
    | 'merging'
    | 'done'
    | 'error';
  progressPct?: number;
  detail?: string;
  error?: string;
}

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
  transcript?: string;
  notes?: string;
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
  transcript?: TranscriptData;
  notes?: MeetingNotes;
  /** Names given to the people in the room, by speaker. */
  speakerNames?: Record<string, string>;
}

export interface DetectedMeeting {
  meetingKey: string;
  source: Exclude<MeetingSource, 'manual' | 'in-person'>;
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
  source: Exclude<MeetingSource, 'manual' | 'in-person'>;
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
  openAtLogin: boolean;
  autoTranscribe: boolean;
  transcriptionProvider: TranscriptionProvider;
  transcriptionLanguage: TranscriptionLanguage;
  sarvamApiKey: string;
  rumbleDefaultApplied?: boolean;
  autoGenerateNotes: boolean;
  notesAgentProvider: NotesAgentProvider;
  notesModel: string;
  notesWebhookUrl: string;
  setupCompleted?: boolean;
}

export interface LocalModelStatus {
  rumbleVenvReady: boolean;
  rumbleModelCached: boolean;
  whisperCliAvailable: boolean;
  ffmpegAvailable: boolean;
  modelDownloaded: boolean;
  modelName: string;
  modelSizeMB: number;
  appleSilicon?: boolean;
  freeDiskGB?: number;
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
  localModel: LocalModelStatus;
  notesAgents: NotesAgentAvailability;
  activeTranscriptions: Record<string, TranscriptionProgress>;
  activeNotesJobs: Record<string, NotesGenerationProgress>;
  transcriptionSetup?: TranscriptionSetup;
}

export interface OatmealBridge {
  getState: () => Promise<AppStateSnapshot>;
  startManualRecording: (title?: string, inPerson?: boolean) => Promise<ActiveRecordingState | null>;
  stopRecording: () => Promise<RecordingRecord | null>;
  updateActiveTitle: (title: string) => Promise<void>;
  renameRecording: (id: string, title: string) => Promise<RecordingRecord | null>;
  renameSpeaker: (id: string, speaker: string, name: string) => Promise<RecordingRecord | null>;
  deleteRecording: (id: string) => Promise<boolean>;
  revealInFinder: (targetPath: string) => Promise<void>;
  openRecordingsFolder: () => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  refreshPermissions: () => Promise<PermissionsState>;
  requestPermission: (kind: 'microphone' | 'systemAudio' | 'automation') => Promise<PermissionsState>;
  simulateMeeting: (source: 'google-meet' | 'slack-huddle') => Promise<void>;
  transcribeRecording: (id: string) => Promise<TranscriptData | null>;
  saveNotes: (id: string, markdown: string) => Promise<RecordingRecord | null>;
  generateNotes: (id: string) => Promise<RecordingRecord | null>;
  /** Installs the selected engine's runtime and model ahead of the first meeting. */
  prepareTranscription?: () => Promise<void>;
  /** Re-checks CLIs, tools and permissions. */
  refreshSetup?: () => Promise<void>;
  /** Full notes prompt with transcript, for pasting into any AI chat. */
  getNotesPrompt?: (id: string) => Promise<string | null>;
  // Alert window actions
  cancelCountdown: () => Promise<void>;
  startCountdownNow: () => Promise<void>;
  stopFromAlert: () => Promise<void>;
  getAlertState: () => Promise<CountdownAlertState | null>;
  // Subscriptions
  onStateChange: (cb: (state: AppStateSnapshot) => void) => () => void;
  onAudioLevels: (cb: (levels: AudioLevels) => void) => () => void;
  onAlertState: (cb: (alert: CountdownAlertState | null) => void) => () => void;
  onTranscriptionProgress: (cb: (progress: TranscriptionProgress) => void) => () => void;
  onCommand?: (cb: (command: ViewCommand) => void) => () => void;
}

/** View actions the menu bar and the window's own shortcuts share. */
export type ViewCommand =
  | 'toggle-sidebar'
  | 'toggle-player'
  | 'text-bigger'
  | 'text-smaller'
  | 'text-reset'
  | 'calendar'
  | 'palette'
  | 'search';
