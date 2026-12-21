import { contextBridge, ipcRenderer } from 'electron';
import {
  AppSettings,
  AppStateSnapshot,
  AudioLevels,
  CountdownAlertState,
  OatmealBridge,
  TranscriptionProgress,
  ViewCommand,
} from '../shared/types';

const api: OatmealBridge = {
  getState: () => ipcRenderer.invoke('oatmeal:get-state'),
  startManualRecording: (title?: string, inPerson?: boolean) =>
    ipcRenderer.invoke('oatmeal:start-manual', title, inPerson),
  renameSpeaker: (id: string, speaker: string, name: string) =>
    ipcRenderer.invoke('oatmeal:rename-speaker', id, speaker, name),
  stopRecording: () => ipcRenderer.invoke('oatmeal:stop-recording'),
  updateActiveTitle: (title: string) => ipcRenderer.invoke('oatmeal:update-active-title', title),
  renameRecording: (id: string, title: string) =>
    ipcRenderer.invoke('oatmeal:rename-recording', id, title),
  deleteRecording: (id: string) => ipcRenderer.invoke('oatmeal:delete-recording', id),
  revealInFinder: (targetPath: string) => ipcRenderer.invoke('oatmeal:reveal-in-finder', targetPath),
  openRecordingsFolder: () => ipcRenderer.invoke('oatmeal:open-recordings-folder'),
  updateSettings: (patch: Partial<AppSettings>) =>
    ipcRenderer.invoke('oatmeal:update-settings', patch),
  refreshPermissions: () => ipcRenderer.invoke('oatmeal:refresh-permissions'),
  requestPermission: (kind) => ipcRenderer.invoke('oatmeal:request-permission', kind),
  simulateMeeting: (source) => ipcRenderer.invoke('oatmeal:simulate-meeting', source),
  transcribeRecording: (id: string) => ipcRenderer.invoke('oatmeal:transcribe-recording', id),
  saveNotes: (id: string, markdown: string) =>
    ipcRenderer.invoke('oatmeal:save-notes', id, markdown),
  generateNotes: (id: string) => ipcRenderer.invoke('oatmeal:generate-notes', id),
  prepareTranscription: () => ipcRenderer.invoke('oatmeal:prepare-transcription'),
  refreshSetup: () => ipcRenderer.invoke('oatmeal:refresh-setup'),
  getNotesPrompt: (id: string) => ipcRenderer.invoke('oatmeal:get-notes-prompt', id),
  cancelCountdown: () => ipcRenderer.invoke('oatmeal:cancel-countdown'),
  startCountdownNow: () => ipcRenderer.invoke('oatmeal:start-countdown-now'),
  stopFromAlert: () => ipcRenderer.invoke('oatmeal:stop-from-alert'),
  getAlertState: () => ipcRenderer.invoke('oatmeal:get-alert-state'),

  onStateChange: (cb: (state: AppStateSnapshot) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AppStateSnapshot) => cb(state);
    ipcRenderer.on('oatmeal:state', handler);
    return () => ipcRenderer.removeListener('oatmeal:state', handler);
  },
  onAudioLevels: (cb: (levels: AudioLevels) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, levels: AudioLevels) => cb(levels);
    ipcRenderer.on('oatmeal:levels', handler);
    return () => ipcRenderer.removeListener('oatmeal:levels', handler);
  },
  onAlertState: (cb: (alert: CountdownAlertState | null) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, alert: CountdownAlertState | null) =>
      cb(alert);
    ipcRenderer.on('oatmeal:alert-state', handler);
    return () => ipcRenderer.removeListener('oatmeal:alert-state', handler);
  },
  onCommand: (cb: (command: ViewCommand) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, command: ViewCommand) => cb(command);
    ipcRenderer.on('oatmeal:command', handler);
    return () => ipcRenderer.removeListener('oatmeal:command', handler);
  },
  onTranscriptionProgress: (cb: (progress: TranscriptionProgress) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: TranscriptionProgress) =>
      cb(progress);
    ipcRenderer.on('oatmeal:transcription-progress', handler);
    return () => ipcRenderer.removeListener('oatmeal:transcription-progress', handler);
  },
};

contextBridge.exposeInMainWorld('oatmeal', api);
