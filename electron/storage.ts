import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { defaultSpeakerLabel, isRoomSpeaker } from '../shared/speakers';
import {
  AppSettings,
  MeetingNotes,
  RecordingRecord,
  TranscriptData,
  WaveformPeaks,
} from '../shared/types';
import { SETTING_CHOICES } from './ipcGuards';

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
    notesAgentProvider: 'auto',
    notesModel: '',
    notesWebhookUrl: '',
    setupCompleted: false,
  };
}

export function slugify(text: string): string {
  return (
    text
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+/, '')
      .slice(0, 36)
      .replace(/-+$/, '') || 'meeting'
  );
}

/** Write via a temp file + rename so a crash or full disk never leaves a half-written file. */
export function writeFileAtomic(filePath: string, data: string, mode = 0o644): void {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(tmpPath, 'w', mode);
    try {
      fs.writeFileSync(fd, data, 'utf-8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    throw err;
  }
}

/** True for a finished file, including one with LIST/ID3-style chunks after its audio. */
function endsInWholeChunks(fd: number, start: number, size: number): boolean {
  const head = Buffer.alloc(8);
  let pos = start;
  while (pos + 8 <= size) {
    fs.readSync(fd, head, 0, 8, pos);
    if (!/^[\x20-\x7e]{4}$/.test(head.toString('latin1', 0, 4))) return false;
    const chunkSize = head.readUInt32LE(4);
    pos += 8 + chunkSize + (chunkSize % 2);
  }
  return pos === size;
}

/**
 * Seconds of audio actually on disk (0 if none). With `repair`, header sizes left stale by
 * a killed writer are corrected so players can read the whole file.
 */
export function inspectWav(filePath: string, repair = false): number {
  let fd: number | null = null;
  try {
    try {
      fd = fs.openSync(filePath, repair ? 'r+' : 'r');
    } catch {
      // A read-only file must still count as audio
      repair = false;
      fd = fs.openSync(filePath, 'r');
    }
    const size = fs.fstatSync(fd).size;
    const head = Buffer.alloc(Math.min(size, 65536));
    fs.readSync(fd, head, 0, head.length, 0);
    if (head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WAVE') return 0;
    let byteRate = 0;
    let offset = 12;
    while (offset + 8 <= head.length) {
      const chunkId = head.toString('latin1', offset, offset + 4);
      const chunkSize = head.readUInt32LE(offset + 4);
      if (chunkId === 'fmt ' && offset + 20 <= head.length) byteRate = head.readUInt32LE(offset + 16);
      if (chunkId === 'data') {
        const dataBytes = size - offset - 8;
        if (chunkSize > 0 && endsInWholeChunks(fd, offset + 8 + chunkSize + (chunkSize % 2), size)) {
          return byteRate > 0 ? chunkSize / byteRate : 0;
        }
        if (repair && dataBytes > 0 && chunkSize !== dataBytes && size - 8 <= 0xffffffff) {
          const len = Buffer.alloc(4);
          len.writeUInt32LE(dataBytes);
          fs.writeSync(fd, len, 0, 4, offset + 4);
          len.writeUInt32LE(size - 8);
          fs.writeSync(fd, len, 0, 4, 4);
        }
        return byteRate > 0 ? dataBytes / byteRate : 0;
      }
      offset += 8 + chunkSize + (chunkSize % 2);
    }
  } catch {
    // missing or unreadable
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  return 0;
}

export interface SalvagedAudio {
  durationSec: number;
  hasSystem: boolean;
  hasMic: boolean;
  hasMixed: boolean;
}

/** Work out what an interrupted recording left behind and make the raw stems playable. */
export function salvageAudio(folderPath: string): SalvagedAudio {
  const systemSec = inspectWav(path.join(folderPath, 'system.wav'), true);
  const micSec = inspectWav(path.join(folderPath, 'mic.wav'), true);
  const mixedPath = path.join(folderPath, 'mixed.wav');
  const stemSec = Math.max(systemSec, micSec);
  let mixedSec = inspectWav(mixedPath, true);
  // A mix shorter than its stems was cut off mid-write; the stems hold the full audio.
  if (stemSec > 0 && mixedSec < stemSec - 1) {
    fs.rmSync(mixedPath, { force: true });
    mixedSec = 0;
  }
  return {
    durationSec: Math.max(stemSec, mixedSec),
    hasSystem: systemSec > 0,
    hasMic: micSec > 0,
    hasMixed: mixedSec > 0,
  };
}

const FOLDER_PATTERN = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})_(.*)$/;
const DRAFT_FILE = 'recording.json';
const RECOVERY_IDLE_MS = 15_000;

export function formatFolderTimestamp(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(
    d.getHours()
  )}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

export class LocalStorage {
  private readonly settingsPath: string;
  private readonly fallbackDir: string;
  private settings: AppSettings;
  // Set when the chosen folder (e.g. an unplugged drive) can't be used this session.
  private unavailableDir: string | null = null;
  private readonly sessionFolders = new Set<string>();

  constructor(userDataDir: string) {
    fs.mkdirSync(userDataDir, { recursive: true });
    this.settingsPath = path.join(userDataDir, 'settings.json');
    this.fallbackDir = path.join(userDataDir, 'Recordings');
    this.settings = this.loadSettings();
    const chosen = this.settings.recordingsDir;
    // The last one always works, even when macOS denies access to Documents
    const candidates = [chosen, getDefaultRecordingsDir(), this.fallbackDir];
    for (const dir of candidates) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.readdirSync(dir);
        this.settings.recordingsDir = dir;
        break;
      } catch (err) {
        console.error('Recordings folder unavailable, using the default:', err);
        this.unavailableDir = chosen;
      }
    }
    // Someone who already has recordings has used Oatmeal before, even without saved settings
    if (!fs.existsSync(this.settingsPath) && this.hasRecordings()) {
      this.settings.setupCompleted = true;
    }
  }

  private hasRecordings(): boolean {
    return this.listRecordingFolders().some((dir) => fs.existsSync(path.join(dir, 'meta.json')));
  }

  /** Where recordings can be: the current folder, plus the one used while it was unavailable. */
  public getRecordingDirs(): string[] {
    return [...new Set([this.settings.recordingsDir, this.fallbackDir])];
  }

  private listRecordingFolders(): string[] {
    return this.getRecordingDirs().flatMap((base) => {
      try {
        return fs
          .readdirSync(base, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => path.join(base, e.name));
      } catch {
        return [];
      }
    });
  }

  private loadSettings(): AppSettings {
    const defaults = getDefaultSettings();
    try {
      if (fs.existsSync(this.settingsPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.settingsPath, 'utf-8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('settings.json is not an object');
        }
        const known = defaults as unknown as Record<string, unknown>;
        for (const key of Object.keys(known)) {
          if (key in parsed && typeof parsed[key] !== typeof known[key]) delete parsed[key];
        }
        for (const [key, allowed] of Object.entries(SETTING_CHOICES)) {
          if (key in parsed && !(allowed as readonly unknown[]).includes(parsed[key])) {
            delete parsed[key];
          }
        }
        // Settings saved before the first-run screen existed belong to existing users
        const merged: AppSettings = { ...defaults, setupCompleted: true, ...parsed };
        if (!path.isAbsolute(merged.recordingsDir)) merged.recordingsDir = defaults.recordingsDir;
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
            writeFileAtomic(this.settingsPath, JSON.stringify(merged, null, 2), 0o600);
          } catch {
            // ignore
          }
        }
        return merged;
      }
    } catch {
      // Fall back to defaults, but keep the unreadable file so nothing is lost for good
      try {
        fs.copyFileSync(this.settingsPath, `${this.settingsPath}.corrupt`);
      } catch {
        // ignore
      }
      defaults.setupCompleted = true;
    }
    return defaults;
  }

  /** The chosen recordings folder, when it can't be used and another one stands in. */
  public getUnavailableDir(): string | null {
    return this.unavailableDir;
  }

  public getSettings(): AppSettings {
    return { ...this.settings };
  }

  public updateSettings(patch: Partial<AppSettings>): AppSettings {
    const next = { ...this.settings, ...patch };
    fs.mkdirSync(next.recordingsDir, { recursive: true });
    const unavailableDir = patch.recordingsDir ? null : this.unavailableDir;
    const persisted = unavailableDir ? { ...next, recordingsDir: unavailableDir } : next;
    writeFileAtomic(this.settingsPath, JSON.stringify(persisted, null, 2), 0o600);
    this.settings = next;
    this.unavailableDir = unavailableDir;
    return this.getSettings();
  }

  public createRecordingFolder(id: string, title: string, startedAt: number): string {
    const base = this.settings.recordingsDir;
    fs.mkdirSync(base, { recursive: true });
    const folderName = `${formatFolderTimestamp(startedAt)}_${slugify(title)}_${id.slice(0, 6)}`;
    const folderPath = path.join(base, folderName);
    this.sessionFolders.add(folderPath);
    fs.mkdirSync(folderPath, { recursive: true });
    try {
      // Lets a recording interrupted by a crash keep its id and title when recovered
      writeFileAtomic(path.join(folderPath, DRAFT_FILE), JSON.stringify({ id, title, startedAt }));
    } catch {
      // the folder name is enough to recover from
    }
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
    writeFileAtomic(metaPath, JSON.stringify(record, null, 2));
    fs.rmSync(path.join(record.folderPath, DRAFT_FILE), { force: true });
  }

  public saveTranscript(id: string, transcript: TranscriptData): RecordingRecord | null {
    const record = this.findRecordingById(id);
    if (!record) return null;
    const transcriptPath = path.join(record.folderPath, 'transcript.json');
    writeFileAtomic(transcriptPath, JSON.stringify(transcript, null, 2));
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
    writeFileAtomic(notesMdPath, markdown);
    writeFileAtomic(notesJsonPath, JSON.stringify(notes, null, 2));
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

  private readMeta(folderPath: string): RecordingRecord | null {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(folderPath, 'meta.json'), 'utf-8'));
      if (parsed && typeof parsed.id === 'string' && Number.isFinite(parsed.startedAt)) {
        return parsed as RecordingRecord;
      }
    } catch {
      // missing or corrupt
    }
    return null;
  }

  /** Another process, such as a recorder outliving a crash, may still be writing or mixing. */
  private isBeingWritten(folderPath: string): boolean {
    const lastWrite = Math.max(
      ...fs.readdirSync(folderPath).map((name) => fs.statSync(path.join(folderPath, name)).mtimeMs),
      0
    );
    return Date.now() - lastWrite < RECOVERY_IDLE_MS;
  }

  /**
   * Finishes recordings whose draft was never completed: repairs their WAV headers and
   * fills in the duration. Returns how many are still being written and need another try.
   */
  public recoverInterruptedRecordings(): number {
    let pending = 0;
    for (const rec of this.listRecordings()) {
      if (rec.durationSec > 0 || this.sessionFolders.has(rec.folderPath)) continue;
      try {
        if (this.isBeingWritten(rec.folderPath)) {
          pending++;
          continue;
        }
        const { durationSec } = salvageAudio(rec.folderPath);
        if (durationSec <= 0) continue;
        this.saveRecording({
          ...rec,
          durationSec,
          endedAt: rec.startedAt + Math.round(durationSec * 1000),
          peaks: this.loadPeaks(rec.folderPath),
        });
      } catch (err) {
        console.error('Could not recover recording:', err);
      }
    }
    return pending;
  }

  /** Rebuild meta.json for a folder that has audio but no usable metadata. */
  private recoverRecording(folderPath: string): RecordingRecord | null {
    const match = FOLDER_PATTERN.exec(path.basename(folderPath));
    if (!match || this.sessionFolders.has(folderPath)) return null;

    if (this.isBeingWritten(folderPath)) return null;

    const audio = salvageAudio(folderPath);
    if (!audio.hasMixed && !audio.hasSystem && !audio.hasMic) return null;

    const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
    const slug = match[7].replace(/_[^_]*$/, '').replace(/-/g, ' ').trim();
    let draft: { id?: unknown; title?: unknown; startedAt?: unknown } = {};
    try {
      draft = JSON.parse(fs.readFileSync(path.join(folderPath, DRAFT_FILE), 'utf-8')) ?? {};
    } catch {
      // older or damaged folder: use its name
    }
    const startedAt =
      typeof draft.startedAt === 'number'
        ? draft.startedAt
        : new Date(year, month - 1, day, hour, minute, second).getTime();
    const metaPath = path.join(folderPath, 'meta.json');
    if (fs.existsSync(metaPath)) fs.copyFileSync(metaPath, `${metaPath}.corrupt`);

    const record: RecordingRecord = {
      id: typeof draft.id === 'string' ? draft.id : crypto.randomUUID(),
      title:
        typeof draft.title === 'string' && draft.title
          ? draft.title
          : slug.charAt(0).toUpperCase() + slug.slice(1) || 'Recovered recording',
      source: 'manual',
      startedAt,
      endedAt: startedAt + Math.round(audio.durationSec * 1000),
      durationSec: Math.max(0.5, audio.durationSec),
      folderPath,
      files: {},
      peaks: this.loadPeaks(folderPath),
    };
    this.saveRecording(record);
    return record;
  }

  public listRecordings(): RecordingRecord[] {
    const records: RecordingRecord[] = [];

    for (const folderPath of this.listRecordingFolders()) {
      try {
        const parsed = this.readMeta(folderPath) ?? this.recoverRecording(folderPath);
        if (!parsed) continue;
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
        if (!parsed.peaks || !Array.isArray(parsed.peaks.all) || parsed.peaks.all.length === 0) {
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
    const trimmed = newTitle.replace(/\s+/g, ' ').trim() || 'Untitled meeting';
    const all = this.listRecordings();
    const target = all.find((r) => r.id === id);
    if (!target) return null;
    target.title = trimmed;
    this.saveRecording(target);
    return target;
  }

  /** An empty name goes back to "Person N". Notes that still say "Person N" take the name too. */
  public renameSpeaker(id: string, speaker: string, name: string): RecordingRecord | null {
    const record = this.findRecordingById(id);
    if (!record || !isRoomSpeaker(speaker)) return null;
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 60);
    const label = defaultSpeakerLabel(speaker);
    const names = { ...record.speakerNames };
    if (clean && clean !== label) names[speaker] = clean;
    else delete names[speaker];
    record.speakerNames = names;
    this.saveRecording(record);

    const markdown = record.notes?.markdown;
    const updated = markdown?.replace(new RegExp(`\\b${label}\\b`, 'g'), () => names[speaker] ?? label);
    return updated && updated !== markdown ? this.saveNotes(id, updated) : record;
  }

  public findRecordingById(id: string): RecordingRecord | null {
    return this.listRecordings().find((r) => r.id === id) ?? null;
  }
}
