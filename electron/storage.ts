import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  AppSettings,
  MeetingNotes,
  RecordingRecord,
  TranscriptData,
  WaveformPeaks,
} from '../shared/types';

const DEFAULT_PEAKS: WaveformPeaks = {
  all: new Array(120).fill(0.08),
  system: new Array(120).fill(0.06),
  mic: new Array(120).fill(0.06),
};

export function getDefaultRecordingsDir(): string {
  return path.join(os.homedir(), 'Documents', 'Oatmeal');
}

export function getDefaultSettings(): AppSettings {
  return {
    watcherEnabled: true,
    autoRecordCountdown: true,
    countdownSeconds: 5,
    recordingsDir: getDefaultRecordingsDir(),
    openAtLogin: true,
    autoTranscribe: true,
    transcriptionProvider: 'local-rumble',
    transcriptionLanguage: 'hinglish',
    sarvamApiKey: '',
    rumbleDefaultApplied: true,
    autoGenerateNotes: true,
    notesAgentProvider: 'codex',
    notesModel: '',
    notesWebhookUrl: '',
  };
}

export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'meeting'
  );
}

export function formatFolderTimestamp(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(
    d.getHours()
  )}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

export class LocalStorage {
  private readonly settingsPath: string;
  private settings: AppSettings;

  constructor(userDataDir: string) {
    fs.mkdirSync(userDataDir, { recursive: true });
    this.settingsPath = path.join(userDataDir, 'settings.json');
    this.settings = this.loadSettings();
    fs.mkdirSync(this.settings.recordingsDir, { recursive: true });
  }

  private loadSettings(): AppSettings {
    const defaults = getDefaultSettings();
    try {
      if (fs.existsSync(this.settingsPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.settingsPath, 'utf-8'));
        const merged: AppSettings = { ...defaults, ...parsed };
        // Avoid collision with ~/oatmeal source repo on case-insensitive macOS APFS
        if (
          merged.recordingsDir &&
          merged.recordingsDir.toLowerCase() === path.join(os.homedir(), 'oatmeal').toLowerCase() &&
          fs.existsSync(path.join(merged.recordingsDir, '.git'))
        ) {
          merged.recordingsDir = defaults.recordingsDir;
        }
        // One-time migration from legacy default local-whisper -> local-rumble
        if (!parsed.rumbleDefaultApplied && merged.transcriptionProvider === 'local-whisper') {
          merged.transcriptionProvider = 'local-rumble';
          merged.rumbleDefaultApplied = true;
          try {
            fs.writeFileSync(this.settingsPath, JSON.stringify(merged, null, 2));
          } catch {
            // ignore
          }
        }
        return merged;
      }
    } catch {
      // ignore corrupted settings and reset to defaults
    }
    return defaults;
  }

  public getSettings(): AppSettings {
    return { ...this.settings };
  }

  public updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.settings = { ...this.settings, ...patch };
    fs.mkdirSync(this.settings.recordingsDir, { recursive: true });
    fs.writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2));
    return this.getSettings();
  }

  public createRecordingFolder(id: string, title: string, startedAt: number): string {
    const base = this.settings.recordingsDir;
    fs.mkdirSync(base, { recursive: true });
    const folderName = `${formatFolderTimestamp(startedAt)}_${slugify(title)}_${id.slice(0, 6)}`;
    const folderPath = path.join(base, folderName);
    fs.mkdirSync(folderPath, { recursive: true });
    return folderPath;
  }

  public loadPeaks(folderPath: string): WaveformPeaks {
    const peaksFile = path.join(folderPath, 'peaks.json');
    try {
      if (fs.existsSync(peaksFile)) {
        const parsed = JSON.parse(fs.readFileSync(peaksFile, 'utf-8'));
        if (Array.isArray(parsed.all)) {
          return {
            all: parsed.all,
            system: Array.isArray(parsed.system) ? parsed.system : DEFAULT_PEAKS.system,
            mic: Array.isArray(parsed.mic) ? parsed.mic : DEFAULT_PEAKS.mic,
          };
        }
      }
    } catch {
      // fall through
    }
    return DEFAULT_PEAKS;
  }

  public saveRecording(record: RecordingRecord): void {
    const metaPath = path.join(record.folderPath, 'meta.json');
    fs.writeFileSync(metaPath, JSON.stringify(record, null, 2));
  }

  public saveTranscript(id: string, transcript: TranscriptData): RecordingRecord | null {
    const record = this.findRecordingById(id);
    if (!record) return null;
    const transcriptPath = path.join(record.folderPath, 'transcript.json');
    fs.writeFileSync(transcriptPath, JSON.stringify(transcript, null, 2));
    record.transcript = transcript;
    record.files.transcript = transcriptPath;
    this.saveRecording(record);
    return record;
  }

  public loadTranscript(folderPath: string): TranscriptData | undefined {
    const transcriptPath = path.join(folderPath, 'transcript.json');
    try {
      if (fs.existsSync(transcriptPath)) {
        const parsed = JSON.parse(fs.readFileSync(transcriptPath, 'utf-8')) as TranscriptData;
        if (Array.isArray(parsed.segments)) return parsed;
      }
    } catch {
      // ignore unreadable transcript
    }
    return undefined;
  }

  public saveNotes(id: string, markdown: string, generatedBy?: string): RecordingRecord | null {
    const record = this.findRecordingById(id);
    if (!record) return null;
    const notesMdPath = path.join(record.folderPath, 'notes.md');
    const notesJsonPath = path.join(record.folderPath, 'notes.json');
    const existingGen = record.notes?.generatedBy;
    const notes: MeetingNotes = {
      markdown,
      updatedAt: Date.now(),
      generatedBy: generatedBy ?? existingGen,
    };
    fs.writeFileSync(notesMdPath, markdown, 'utf-8');
    fs.writeFileSync(notesJsonPath, JSON.stringify(notes, null, 2), 'utf-8');
    record.notes = notes;
    record.files.notes = notesMdPath;
    this.saveRecording(record);
    return record;
  }

  public loadNotes(folderPath: string): MeetingNotes | undefined {
    const notesJsonPath = path.join(folderPath, 'notes.json');
    const notesMdPath = path.join(folderPath, 'notes.md');
    try {
      if (fs.existsSync(notesMdPath)) {
        const md = fs.readFileSync(notesMdPath, 'utf-8');
        let meta: Partial<MeetingNotes> = {};
        if (fs.existsSync(notesJsonPath)) {
          try {
            meta = JSON.parse(fs.readFileSync(notesJsonPath, 'utf-8')) as Partial<MeetingNotes>;
          } catch {
            // ignore
          }
        }
        return {
          markdown: md,
          updatedAt: meta.updatedAt || fs.statSync(notesMdPath).mtimeMs,
          generatedBy: meta.generatedBy,
        };
      }
      if (fs.existsSync(notesJsonPath)) {
        const parsed = JSON.parse(fs.readFileSync(notesJsonPath, 'utf-8')) as MeetingNotes;
        if (typeof parsed.markdown === 'string') return parsed;
      }
    } catch {
      // ignore unreadable notes
    }
    return undefined;
  }

  public listRecordings(): RecordingRecord[] {
    const base = this.settings.recordingsDir;
    if (!fs.existsSync(base)) return [];
    const entries = fs.readdirSync(base, { withFileTypes: true });
    const records: RecordingRecord[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const folderPath = path.join(base, entry.name);
      const metaPath = path.join(folderPath, 'meta.json');
      if (!fs.existsSync(metaPath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as RecordingRecord;
        // Refresh absolute paths & peaks in case folder moved or peaks exist
        const mixedPath = path.join(folderPath, 'mixed.wav');
        const systemPath = path.join(folderPath, 'system.wav');
        const micPath = path.join(folderPath, 'mic.wav');
        const peaksPath = path.join(folderPath, 'peaks.json');
        const transcriptPath = path.join(folderPath, 'transcript.json');
        const notesMdPath = path.join(folderPath, 'notes.md');

        parsed.folderPath = folderPath;
        parsed.files = {
          mixed: fs.existsSync(mixedPath) && fs.statSync(mixedPath).size > 44 ? mixedPath : undefined,
          system: fs.existsSync(systemPath) && fs.statSync(systemPath).size > 44 ? systemPath : undefined,
          mic: fs.existsSync(micPath) && fs.statSync(micPath).size > 44 ? micPath : undefined,
          peaks: fs.existsSync(peaksPath) ? peaksPath : undefined,
          transcript: fs.existsSync(transcriptPath) ? transcriptPath : undefined,
          notes: fs.existsSync(notesMdPath) ? notesMdPath : undefined,
        };
        if (!parsed.peaks || !Array.isArray(parsed.peaks.all)) {
          parsed.peaks = this.loadPeaks(folderPath);
        }
        if (!parsed.transcript) {
          parsed.transcript = this.loadTranscript(folderPath);
        }
        parsed.notes = this.loadNotes(folderPath) ?? parsed.notes;
        records.push(parsed);
      } catch {
        // skip unreadable folder
      }
    }

    records.sort((a, b) => b.startedAt - a.startedAt);
    return records;
  }

  public renameRecording(id: string, newTitle: string): RecordingRecord | null {
    const trimmed = newTitle.trim() || 'Untitled meeting';
    const all = this.listRecordings();
    const target = all.find((r) => r.id === id);
    if (!target) return null;
    target.title = trimmed;
    this.saveRecording(target);
    return target;
  }

  public findRecordingById(id: string): RecordingRecord | null {
    return this.listRecordings().find((r) => r.id === id) ?? null;
  }
}
