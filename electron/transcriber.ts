import { execFile, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { pipeline } from 'stream';
import { promisify } from 'util';
import {
  AppSettings,
  LocalModelStatus,
  RecordingRecord,
  SpeakerRole,
  TranscriptData,
  TranscriptSegment,
  TranscriptionLanguage,
  TranscriptionProgress,
} from '../shared/types';

const execFileAsync = promisify(execFile);

const MODEL_FILENAME = 'ggml-large-v3-turbo-q5_0.bin';
const MODEL_URL =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin';
const MODEL_SIZE_MB = 574;
const RUMBLE_MODEL_ID = 'cagataydev/rumble-2-flash-mlx-8bit';

const HALLUCINATION_PATTERNS = [
  /^\[[^\]]*\]$/,
  /^\([^)]*\)$/,
  /^♪+$/,
  /^\.+$/,
  /^(you\.?|thank you\.?|thanks for watching\.?|thank you for watching\.?|bye\.?|goodbye\.?|subtitles by.*|amara\.org.*)$/i,
];

// MARK: - Binary Resolution (works cleanly inside packaged .app bundles where PATH is minimal)

export function findExecutable(name: string): string | null {
  const candidates = [
    `/opt/homebrew/bin/${name}`,
    `/usr/local/bin/${name}`,
    `/usr/bin/${name}`,
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  const envPath = (process.env.PATH || '').split(':');
  for (const dir of envPath) {
    const full = path.join(dir, name);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

// MARK: - Speaker Merging & Bleed Deduplication (Pure & Unit-Testable)

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `containment` is the share of `a`'s words that also appear in `b`. */
function tokenSimilarity(
  a: string,
  b: string
): { jaccard: number; containment: number; wordsInA: number } {
  const setA = new Set(normalizeText(a).split(' ').filter(Boolean));
  const setB = new Set(normalizeText(b).split(' ').filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return { jaccard: 0, containment: 0, wordsInA: setA.size };
  let inter = 0;
  for (const tok of setA) {
    if (setB.has(tok)) inter++;
  }
  const jaccard = inter / (setA.size + setB.size - inter);
  const containment = inter / setA.size;
  return { jaccard, containment, wordsInA: setA.size };
}

function overlapRatio(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  const overlap = Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
  const minDur = Math.max(0.1, Math.min(aEnd - aStart, bEnd - bStart));
  return overlap / minDur;
}

export function cleanTranscriptText(raw: string): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  if (!trimmed) return '';
  for (const pat of HALLUCINATION_PATTERNS) {
    if (pat.test(trimmed)) return '';
  }
  return trimmed;
}

/**
 * Combines `mic` ("you") and `system` ("them") segments into a chronological transcript.
 * Also filters out speaker-to-mic bleed duplicates when the user is on laptop speakers
 * (overlapping timestamps + similar text between `you` and `them`).
 */
export function mergeDualStemTranscripts(
  micSegments: TranscriptSegment[],
  systemSegments: TranscriptSegment[]
): TranscriptSegment[] {
  const cleanMic = micSegments
    .map((s) => ({ ...s, speaker: 'you' as SpeakerRole, text: cleanTranscriptText(s.text) }))
    .filter((s) => s.text.length > 0);

  const cleanSys = systemSegments
    .map((s) => ({ ...s, speaker: 'them' as SpeakerRole, text: cleanTranscriptText(s.text) }))
    .filter((s) => s.text.length > 0);

  // Suppress speaker-to-mic bleed: if a `mic` segment overlaps strongly in time with a
  // `system` segment AND shares >= 55% words (or >= 72% of the mic words appear in it),
  // it's remote audio leaking into the laptop mic. One or two word replies ("haan", "yes")
  // match long remote turns by chance, so those need near-identical text and timing.
  const filteredMic = cleanMic.filter((micSeg) => {
    for (const sysSeg of cleanSys) {
      const ov = overlapRatio(micSeg.startSec, micSeg.endSec, sysSeg.startSec, sysSeg.endSec);
      if (ov >= 0.5) {
        const { jaccard, containment, wordsInA } = tokenSimilarity(micSeg.text, sysSeg.text);
        if (wordsInA < 3) {
          if (jaccard >= 0.99 && Math.abs(micSeg.startSec - sysSeg.startSec) <= 0.6) return false;
          continue;
        }
        if (jaccard >= 0.55 || containment >= 0.72) {
          return false;
        }
      }
    }
    return true;
  });

  const combined = [...filteredMic, ...cleanSys].sort(
    (a, b) => a.startSec - b.startSec || a.endSec - b.endSec
  );

  // Coalesce consecutive short turns from the same speaker separated by <= 1.2s
  const merged: TranscriptSegment[] = [];
  for (const seg of combined) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.speaker === seg.speaker &&
      seg.startSec - prev.endSec <= 1.2 &&
      prev.text.length + seg.text.length < 420
    ) {
      prev.endSec = Math.max(prev.endSec, seg.endSec);
      prev.text = `${prev.text} ${seg.text}`.replace(/\s+/g, ' ').trim();
    } else {
      merged.push({ ...seg });
    }
  }

  return merged;
}

// MARK: - Audio Silence Check & 16kHz Preparation

/**
 * Inspects a 16-bit PCM WAV file using 100ms RMS windows to determine if it contains
 * sustained audible speech/audio (ignoring brief single-sample clicks or digital noise).
 */
export function hasAudibleEnergy(
  wavPath: string,
  rmsThreshold = 0.0045,
  minActiveWindows = 2
): boolean {
  if (!fs.existsSync(wavPath)) return false;
  const stat = fs.statSync(wavPath);
  if (stat.size <= 4096) return false;

  const fd = fs.openSync(wavPath, 'r');
  try {
    const header = Buffer.alloc(44);
    if (fs.readSync(fd, header, 0, 44, 0) < 44) return false;
    const channels = Math.max(1, header.readUInt16LE(22) || 1);
    const sampleRate = Math.max(8000, header.readUInt32LE(24) || 48000);
    const bytesPerSample = Math.max(2, (header.readUInt16LE(34) || 16) / 8);
    const frameBytes = channels * bytesPerSample;

    // 100ms window
    const windowFrames = Math.max(800, Math.floor(sampleRate * 0.1));
    const windowBytes = windowFrames * frameBytes;
    const buf = Buffer.alloc(windowBytes);

    const dataStart = 44;
    const dataBytes = stat.size - dataStart;
    if (dataBytes <= 0) return false;

    // Check every window: sampling a long meeting can miss someone who only spoke briefly
    const totalWindows = Math.max(1, Math.floor(dataBytes / windowBytes));
    let activeWindows = 0;

    for (let w = 0; w < totalWindows; w++) {
      const offset = dataStart + w * windowBytes;
      const toRead = Math.min(windowBytes, stat.size - offset);
      if (toRead < frameBytes * 100) break;
      const bytesRead = fs.readSync(fd, buf, 0, toRead, offset);

      let sumSq = 0;
      let count = 0;
      // Every 3rd sample for speed; an odd step still covers both stereo channels
      for (let i = 0; i + 1 < bytesRead; i += 6) {
        const s = buf.readInt16LE(i) / 32768;
        sumSq += s * s;
        count++;
      }
      if (count > 0) {
        const rms = Math.sqrt(sumSq / count);
        if (rms >= rmsThreshold) {
          activeWindows++;
          if (activeWindows >= minActiveWindows) return true;
        }
      }
    }
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Computes the RMS energy of a 16kHz mono 16-bit PCM WAV within [startSec, endSec].
 */
export function computeSegmentRMS16kMono(
  wavPath: string,
  startSec: number,
  endSec: number
): number {
  if (!fs.existsSync(wavPath)) return 0;
  const stat = fs.statSync(wavPath);
  const dataStart = 44;
  const sampleRate = 16000;
  const bytesPerFrame = 2;

  const startByte = dataStart + Math.max(0, Math.floor(startSec * sampleRate)) * bytesPerFrame;
  const endByte = Math.min(
    stat.size,
    dataStart + Math.max(Math.floor(startSec * sampleRate) + 1600, Math.ceil(endSec * sampleRate)) * bytesPerFrame
  );
  const length = endByte - startByte;
  if (length <= 0) return 0;

  const fd = fs.openSync(wavPath, 'r');
  try {
    const cap = Math.min(length, 16000 * 2 * 60); // cap at 60s sample per segment
    const buf = Buffer.alloc(cap);
    const bytesRead = fs.readSync(fd, buf, 0, cap, startByte);
    let sumSq = 0;
    let count = 0;
    for (let i = 0; i + 1 < bytesRead; i += 2) {
      const s = buf.readInt16LE(i) / 32768;
      sumSq += s * s;
      count++;
    }
    return count > 0 ? Math.sqrt(sumSq / count) : 0;
  } finally {
    fs.closeSync(fd);
  }
}

export function filterSilentSegments(
  wav16kPath: string,
  segments: TranscriptSegment[],
  minRms = 0.0055
): TranscriptSegment[] {
  return segments.filter((seg) => computeSegmentRMS16kMono(wav16kPath, seg.startSec, seg.endSec) >= minRms);
}

async function runTool(
  label: string,
  bin: string,
  args: string[],
  timeoutMs: number
): Promise<void> {
  const run = execFileAsync(bin, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 });
  const killChild = () => run.child.kill('SIGKILL');
  process.once('exit', killChild);
  try {
    await run;
  } catch (err) {
    const e = err as Error & { killed?: boolean; stderr?: string; code?: string | number };
    if (e.killed && e.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new Error(`${label} timed out after ${Math.round(timeoutMs / 60000)} min. Try again.`);
    }
    const detail = (e.stderr || '').trim().slice(-260) || e.message.slice(0, 260);
    throw new Error(`${label} failed: ${detail}`);
  } finally {
    process.removeListener('exit', killChild);
  }
}

async function convertTo16kMonoWav(
  ffmpegPath: string,
  inputWav: string,
  outputWav: string
): Promise<void> {
  await runTool(
    'Audio preparation (ffmpeg)',
    ffmpegPath,
    [
      '-nostdin',
      '-loglevel',
      'error',
      '-y',
      '-i',
      inputWav,
      '-ar',
      '16000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      outputWav,
    ],
    600000
  );
}

// MARK: - Whisper.cpp JSON Output Parser

interface WhisperJsonEntry {
  offsets?: { from: number; to: number };
  text?: string;
}

export function parseWhisperJson(jsonPath: string, speaker: SpeakerRole): TranscriptSegment[] {
  if (!fs.existsSync(jsonPath)) return [];
  const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as {
    transcription?: WhisperJsonEntry[];
  };
  const items = raw.transcription || [];
  const out: TranscriptSegment[] = [];

  for (const item of items) {
    const text = cleanTranscriptText(item.text || '');
    if (!text) continue;
    const fromMs = item.offsets?.from ?? 0;
    const toMs = item.offsets?.to ?? fromMs + 1000;
    out.push({
      id: crypto.randomUUID(),
      speaker,
      startSec: Math.max(0, fromMs / 1000),
      endSec: Math.max(fromMs / 1000, toMs / 1000),
      text,
    });
  }
  return out;
}

/** One chunk failing loses the whole transcript, so ride out rate limits and network blips. */
export async function postToSarvam(
  form: FormData,
  apiKey: string,
  retryDelayMs = 2000
): Promise<unknown> {
  const maxAttempts = 4;
  for (let attempt = 1; ; attempt++) {
    let failure: string;
    try {
      const resp = await fetch('https://api.sarvam.ai/speech-to-text', {
        method: 'POST',
        headers: { 'api-subscription-key': apiKey },
        body: form,
        signal: AbortSignal.timeout(90000),
      });
      if (resp.ok) return await resp.json();
      const body = (await resp.text()).slice(0, 180);
      if (resp.status === 401 || resp.status === 403) {
        failure = 'Sarvam rejected the API key. Check it in Settings.';
      } else if (resp.status === 429) {
        failure = `Sarvam rate limit or credits reached (429): ${body}`;
      } else {
        failure = `Sarvam API error (${resp.status}): ${body}`;
      }
      if (resp.status !== 429 && resp.status < 500) attempt = maxAttempts;
    } catch (err) {
      failure = `Could not reach Sarvam: ${(err as Error).message}`;
    }
    if (attempt >= maxAttempts) throw new Error(failure);
    await new Promise((r) => setTimeout(r, retryDelayMs * 2 ** (attempt - 1)));
  }
}

/**
 * Splits a chunk where the speaker paused, so the other side's replies land between turns.
 * Falls back to one turn when the timed words do not add up to the transcript.
 */
export function splitAtPauses(
  text: string,
  timestamps:
    | { words?: string[]; start_time_seconds?: number[]; end_time_seconds?: number[] }
    | null
    | undefined,
  chunkSec: number,
  pauseSec = 1.2
): { startSec: number; endSec: number; text: string }[] {
  const words = timestamps?.words || [];
  const starts = timestamps?.start_time_seconds || [];
  const ends = timestamps?.end_time_seconds || [];
  const whole = {
    startSec: starts[0] ?? 0,
    endSec: ends[ends.length - 1] ?? chunkSec,
    text,
  };
  if (
    words.length < 2 ||
    starts.length !== words.length ||
    ends.length !== words.length ||
    normalizeText(words.join(' ')) !== normalizeText(text)
  ) {
    return [whole];
  }

  const turns: { startSec: number; endSec: number; text: string }[] = [];
  // Prefer the transcript's own words: the timed ones can lack punctuation
  const tokens = text.split(' ');
  const source = tokens.length === words.length ? tokens : words;
  source.forEach((word, i) => {
    const prev = turns[turns.length - 1];
    if (prev && starts[i] - prev.endSec <= pauseSec) {
      prev.text = `${prev.text} ${word}`;
      prev.endSec = ends[i];
    } else {
      turns.push({ startSec: starts[i], endSec: ends[i], text: word });
    }
  });
  return turns.length > 1 ? turns : [whole];
}

function resolveRumbleScriptPath(): string {
  const candidates = [
    path.resolve(process.resourcesPath || '', 'native/rumble_transcribe.py'),
    path.resolve(__dirname, '../../../native/rumble_transcribe.py'),
    path.resolve(__dirname, '../../native/rumble_transcribe.py'),
    path.resolve(process.cwd(), 'native/rumble_transcribe.py'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[0];
}

// MARK: - Transcriber Orchestrator

export class TranscriberService {
  private readonly userDataDir: string;
  private readonly modelsDir: string;
  private readonly rumbleVenvDir: string;
  private downloadPromise: Promise<string> | null = null;
  private rumbleSetupPromise: Promise<string> | null = null;

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir;
    this.modelsDir = path.join(userDataDir, 'models');
    this.rumbleVenvDir = path.join(userDataDir, 'rumble-venv');
    fs.mkdirSync(this.modelsDir, { recursive: true });
  }

  public getModelPath(): string {
    return path.join(this.modelsDir, MODEL_FILENAME);
  }

  public getRumblePythonPath(): string {
    return path.join(this.rumbleVenvDir, 'bin', 'python');
  }

  /** An interrupted install leaves `python` behind without the packages, so check both. */
  private isRumbleVenvReady(): boolean {
    if (!fs.existsSync(this.getRumblePythonPath())) return false;
    try {
      const lib = path.join(this.rumbleVenvDir, 'lib');
      return fs.readdirSync(lib).some((dir) => {
        const site = path.join(lib, dir, 'site-packages');
        return (
          fs.existsSync(path.join(site, 'mlx_audio')) &&
          (fs.existsSync(path.join(site, 'soundfile.py')) ||
            fs.existsSync(path.join(site, 'soundfile')))
        );
      });
    } catch {
      return false;
    }
  }

  public isRumbleModelCached(): boolean {
    const hfCache = path.join(
      os.homedir(),
      '.cache',
      'huggingface',
      'hub',
      'models--cagataydev--rumble-2-flash-mlx-8bit',
      'snapshots'
    );
    try {
      if (!fs.existsSync(hfCache)) return false;
      const snaps = fs.readdirSync(hfCache);
      return snaps.length > 0;
    } catch {
      return false;
    }
  }

  public getLocalModelStatus(): LocalModelStatus {
    const modelPath = this.getModelPath();
    const downloaded = fs.existsSync(modelPath) && fs.statSync(modelPath).size > 200_000_000;
    return {
      rumbleVenvReady: this.isRumbleVenvReady(),
      rumbleModelCached: this.isRumbleModelCached(),
      whisperCliAvailable: Boolean(findExecutable('whisper-cli')),
      ffmpegAvailable: Boolean(findExecutable('ffmpeg')),
      modelDownloaded: downloaded,
      modelName: 'Whisper Large v3 Turbo',
      modelSizeMB: MODEL_SIZE_MB,
    };
  }

  private async ensureRumbleVenv(
    onStatus: (detail: string) => void
  ): Promise<string> {
    const py = this.getRumblePythonPath();
    if (!this.rumbleSetupPromise && this.isRumbleVenvReady()) return py;
    if (this.rumbleSetupPromise) return this.rumbleSetupPromise;

    this.rumbleSetupPromise = (async () => {
      const uv = findExecutable('uv');
      if (!uv) {
        throw new Error('uv is required to set up Rumble-2-Flash MLX (brew install uv).');
      }
      onStatus('Setting up Rumble-2-Flash MLX runtime (one-time)…');
      fs.mkdirSync(this.userDataDir, { recursive: true });
      if (!fs.existsSync(py)) {
        fs.rmSync(this.rumbleVenvDir, { recursive: true, force: true });
        await runTool('Rumble setup', uv, ['venv', '--python', '3.12', this.rumbleVenvDir], 600000);
      }
      await runTool(
        'Rumble setup',
        uv,
        ['pip', 'install', '--python', py, 'mlx-audio', 'soundfile'],
        900000
      );
      return py;
    })().finally(() => {
      this.rumbleSetupPromise = null;
    });

    return this.rumbleSetupPromise;
  }

  public async ensureLocalModel(
    onProgress: (pct: number, detail: string) => void
  ): Promise<string> {
    const target = this.getModelPath();
    if (fs.existsSync(target) && fs.statSync(target).size > 200_000_000) {
      return target;
    }
    if (this.downloadPromise) return this.downloadPromise;

    this.downloadPromise = this.downloadFileWithRedirects(MODEL_URL, target, onProgress).finally(
      () => {
        this.downloadPromise = null;
      }
    );
    return this.downloadPromise;
  }

  private downloadFileWithRedirects(
    url: string,
    destPath: string,
    onProgress: (pct: number, detail: string) => void,
    redirectDepth = 0
  ): Promise<string> {
    if (redirectDepth > 6) {
      return Promise.reject(new Error('Too many redirects while downloading Whisper model'));
    }

    const tmpPath = `${destPath}.download`;
    return new Promise((resolve, reject) => {
      const req = https.get(url, (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          const nextUrl = res.headers.location.startsWith('http')
            ? res.headers.location
            : new URL(res.headers.location, url).toString();
          void this.downloadFileWithRedirects(nextUrl, destPath, onProgress, redirectDepth + 1)
            .then(resolve)
            .catch(reject);
          return;
        }

        if (status !== 200) {
          res.resume();
          reject(new Error(`Model download failed with HTTP ${status}`));
          return;
        }

        const totalBytes = parseInt(res.headers['content-length'] || '0', 10);
        let received = 0;
        let lastPct = -1;

        const outStream = fs.createWriteStream(tmpPath);
        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (totalBytes > 0) {
            const pct = Math.min(99, Math.round((received / totalBytes) * 100));
            if (pct !== lastPct) {
              lastPct = pct;
              const mbDone = Math.round(received / (1024 * 1024));
              const mbTot = Math.round(totalBytes / (1024 * 1024));
              onProgress(pct, `Downloading Whisper Large v3 Turbo (${mbDone} / ${mbTot} MB)…`);
            }
          }
        });

        // pipeline (unlike pipe) also fails when the connection drops midway
        pipeline(res, outStream, (err) => {
          try {
            if (err) throw err;
            if (totalBytes > 0 && received !== totalBytes) throw new Error('file is incomplete');
            fs.renameSync(tmpPath, destPath);
          } catch (e) {
            fs.rmSync(tmpPath, { force: true });
            reject(
              new Error(`Whisper model download failed: ${(e as Error).message}. Check your connection and try again.`)
            );
            return;
          }
          onProgress(100, 'Whisper model ready');
          resolve(destPath);
        });
      });

      req.setTimeout(60000, () => req.destroy(new Error('connection stalled')));

      req.on('error', (err) => {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // ignore
        }
        reject(err);
      });
    });
  }

  public async transcribeRecording(
    recording: RecordingRecord,
    settings: AppSettings,
    emitProgress: (progress: TranscriptionProgress) => void
  ): Promise<TranscriptData> {
    const ffmpegPath = findExecutable('ffmpeg');
    if (!ffmpegPath) {
      throw new Error('ffmpeg is required for audio preparation. Install via: brew install ffmpeg');
    }

    // Fail rather than return an empty transcript, which would replace an existing one
    const stems = [recording.files.mic, recording.files.system];
    if (!stems.some((p) => p && fs.existsSync(p))) {
      throw new Error('The audio files for this recording could not be found.');
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-stt-'));
    const removeWorkDir = () => fs.rmSync(workDir, { recursive: true, force: true });
    // Quitting mid-run must not leave copies of the meeting audio in the temp folder
    process.once('exit', removeWorkDir);

    try {
      const hasMic = Boolean(recording.files.mic && hasAudibleEnergy(recording.files.mic));
      const hasSys = Boolean(recording.files.system && hasAudibleEnergy(recording.files.system));

      if (!hasMic && !hasSys) {
        return {
          segments: [],
          provider: settings.transcriptionProvider,
          language: settings.transcriptionLanguage,
          modelLabel:
            settings.transcriptionProvider === 'sarvam'
              ? 'Sarvam Saaras v4 (Hinglish)'
              : settings.transcriptionProvider === 'local-rumble'
                ? 'Rumble-2-Flash (MLX)'
                : 'Whisper Large v3 Turbo (Local)',
          createdAt: Date.now(),
        };
      }

      if (settings.transcriptionProvider === 'sarvam') {
        if (!settings.sarvamApiKey.trim()) {
          throw new Error('Add your Sarvam AI API key in Settings, or switch to Rumble-2-Flash.');
        }
        return await this.runSarvamDualStem(
          recording,
          settings,
          ffmpegPath,
          workDir,
          hasMic,
          hasSys,
          emitProgress
        );
      }

      if (settings.transcriptionProvider === 'local-rumble') {
        return await this.runLocalRumbleDualStem(
          recording,
          settings,
          ffmpegPath,
          workDir,
          hasMic,
          hasSys,
          emitProgress
        );
      }

      return await this.runLocalWhisperDualStem(
        recording,
        settings,
        ffmpegPath,
        workDir,
        hasMic,
        hasSys,
        emitProgress
      );
    } finally {
      process.removeListener('exit', removeWorkDir);
      removeWorkDir();
    }
  }

  // MARK: - Local Rumble-2-Flash (Apple Silicon MLX)

  private async runLocalRumbleDualStem(
    recording: RecordingRecord,
    settings: AppSettings,
    ffmpegPath: string,
    workDir: string,
    hasMic: boolean,
    hasSys: boolean,
    emitProgress: (progress: TranscriptionProgress) => void
  ): Promise<TranscriptData> {
    const scriptPath = resolveRumbleScriptPath();
    if (!fs.existsSync(scriptPath)) {
      throw new Error(`Rumble-2-Flash runner script missing at ${scriptPath}`);
    }

    const pyBin = await this.ensureRumbleVenv((detail) => {
      emitProgress({
        recordingId: recording.id,
        status: 'downloading-model',
        detail,
      });
    });

    const args = [scriptPath, '--language', settings.transcriptionLanguage, '--model', RUMBLE_MODEL_ID];
    let mic16k: string | undefined;
    let sys16k: string | undefined;

    if (hasMic && recording.files.mic) {
      mic16k = path.join(workDir, 'mic_16k.wav');
      await convertTo16kMonoWav(ffmpegPath, recording.files.mic, mic16k);
      args.push('--mic', mic16k);
    }

    if (hasSys && recording.files.system) {
      sys16k = path.join(workDir, 'sys_16k.wav');
      await convertTo16kMonoWav(ffmpegPath, recording.files.system, sys16k);
      args.push('--system', sys16k);
    }

    const outJson = path.join(workDir, 'rumble_out.json');
    args.push('--out', outJson);

    if (!this.isRumbleModelCached()) {
      emitProgress({
        recordingId: recording.id,
        status: 'downloading-model',
        detail: 'Downloading Rumble-2-Flash (~726 MB, one-time)…',
      });
    }

    await new Promise<void>((resolve, reject) => {
      const child = spawn(pyBin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH || ''}`,
          HF_HUB_DISABLE_PROGRESS_BARS: '1',
        },
      });

      const rl = readline.createInterface({ input: child.stdout });
      let stderrBuf = '';

      const killChild = () => child.kill('SIGKILL');
      process.once('exit', killChild);
      // The model download prints nothing, so only a very long silence counts as a hang
      const idleMs = 45 * 60000;
      let timedOut = false;
      const onIdle = () => {
        timedOut = true;
        killChild();
      };
      let idleTimer = setTimeout(onIdle, idleMs);
      const cleanup = () => {
        clearTimeout(idleTimer);
        process.removeListener('exit', killChild);
      };

      rl.on('line', (line) => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(onIdle, idleMs);
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) return;
        try {
          const ev = JSON.parse(trimmed) as {
            type?: string;
            stage?: string;
            detail?: string;
            speaker?: string;
            pct?: number;
          };
          if (ev.type === 'status') {
            const status =
              ev.stage === 'transcribing-mic'
                ? 'transcribing-mic'
                : ev.stage === 'transcribing-system'
                  ? 'transcribing-system'
                  : 'preparing';
            emitProgress({
              recordingId: recording.id,
              status,
              detail: ev.detail || 'Running Rumble-2-Flash…',
            });
          } else if (ev.type === 'progress') {
            emitProgress({
              recordingId: recording.id,
              status: ev.speaker === 'them' ? 'transcribing-system' : 'transcribing-mic',
              progressPct: ev.pct,
              detail:
                ev.speaker === 'them'
                  ? `Transcribing meeting audio (Them)…`
                  : `Transcribing your voice (You)…`,
            });
          }
        } catch {
          // ignore non-JSON stdout lines
        }
      });

      child.stderr.on('data', (chunk) => {
        stderrBuf = (stderrBuf + chunk.toString()).slice(-4000);
      });

      child.on('error', (err) => {
        cleanup();
        reject(new Error(`Could not start Rumble-2-Flash: ${err.message}`));
      });
      child.on('close', (code) => {
        cleanup();
        if (code === 0) resolve();
        else if (timedOut) reject(new Error('Rumble-2-Flash stopped responding. Try again.'));
        else reject(new Error(`Rumble-2-Flash exited (${code}): ${stderrBuf.slice(-260)}`));
      });
    });

    if (!fs.existsSync(outJson)) {
      throw new Error('Rumble-2-Flash completed without writing output JSON.');
    }

    const parsed = JSON.parse(fs.readFileSync(outJson, 'utf-8')) as {
      micSegments?: TranscriptSegment[];
      systemSegments?: TranscriptSegment[];
    };

    const rawMic = parsed.micSegments || [];
    const rawSys = parsed.systemSegments || [];

    const micSegments = mic16k ? filterSilentSegments(mic16k, rawMic, 0.003) : rawMic;
    const sysSegments = sys16k ? filterSilentSegments(sys16k, rawSys, 0.003) : rawSys;

    emitProgress({
      recordingId: recording.id,
      status: 'merging',
      detail: 'Aligning speakers (You & Them)…',
    });

    const merged = mergeDualStemTranscripts(micSegments, sysSegments);

    return {
      segments: merged,
      provider: 'local-rumble',
      language: settings.transcriptionLanguage,
      modelLabel: 'Rumble-2-Flash (MLX)',
      createdAt: Date.now(),
    };
  }

  private async runLocalWhisperDualStem(
    recording: RecordingRecord,
    settings: AppSettings,
    ffmpegPath: string,
    workDir: string,
    hasMic: boolean,
    hasSys: boolean,
    emitProgress: (progress: TranscriptionProgress) => void
  ): Promise<TranscriptData> {
    const whisperCli = findExecutable('whisper-cli');
    if (!whisperCli) {
      throw new Error(
        'whisper-cli not found. Install locally with: brew install whisper-cpp'
      );
    }

    const modelPath = await this.ensureLocalModel((pct, detail) => {
      emitProgress({
        recordingId: recording.id,
        status: 'downloading-model',
        progressPct: pct,
        detail,
      });
    });

    const langFlag =
      settings.transcriptionLanguage === 'en'
        ? 'en'
        : settings.transcriptionLanguage === 'hi'
          ? 'hi'
          : 'auto';

    const promptText =
      settings.transcriptionLanguage === 'hinglish'
        ? 'This is a natural bilingual Hindi and English (Hinglish) conversation in a work meeting. Transcribe Hindi and English accurately as spoken.'
        : settings.transcriptionLanguage === 'hi'
          ? 'यह एक हिंदी और अंग्रेजी मीटिंग की बातचीत है।'
          : 'This is a clear work meeting conversation.';

    let micSegments: TranscriptSegment[] = [];
    let sysSegments: TranscriptSegment[] = [];

    if (hasMic && recording.files.mic) {
      emitProgress({
        recordingId: recording.id,
        status: 'transcribing-mic',
        detail: 'Transcribing your voice (You)…',
      });
      const mic16k = path.join(workDir, 'mic_16k.wav');
      await convertTo16kMonoWav(ffmpegPath, recording.files.mic, mic16k);
      const outPrefix = path.join(workDir, 'mic_out');
      await this.execWhisper(whisperCli, modelPath, mic16k, outPrefix, langFlag, promptText);
      micSegments = filterSilentSegments(mic16k, parseWhisperJson(`${outPrefix}.json`, 'you'));
    }

    if (hasSys && recording.files.system) {
      emitProgress({
        recordingId: recording.id,
        status: 'transcribing-system',
        detail: 'Transcribing meeting audio (Them)…',
      });
      const sys16k = path.join(workDir, 'sys_16k.wav');
      await convertTo16kMonoWav(ffmpegPath, recording.files.system, sys16k);
      const outPrefix = path.join(workDir, 'sys_out');
      await this.execWhisper(whisperCli, modelPath, sys16k, outPrefix, langFlag, promptText);
      sysSegments = filterSilentSegments(sys16k, parseWhisperJson(`${outPrefix}.json`, 'them'));
    }

    emitProgress({
      recordingId: recording.id,
      status: 'merging',
      detail: 'Aligning speakers (You & Them)…',
    });

    const merged = mergeDualStemTranscripts(micSegments, sysSegments);

    return {
      segments: merged,
      provider: 'local-whisper',
      language: settings.transcriptionLanguage,
      modelLabel: 'Whisper Large v3 Turbo (Local)',
      createdAt: Date.now(),
    };
  }

  private async execWhisper(
    whisperCli: string,
    modelPath: string,
    wavPath: string,
    outPrefix: string,
    lang: string,
    promptText: string
  ): Promise<void> {
    // Allow twice real time so long meetings are not cut off (16kHz mono 16-bit = 32 bytes/ms)
    const audioMs = fs.statSync(wavPath).size / 32;
    await runTool(
      'Whisper transcription',
      whisperCli,
      [
        '-m',
        modelPath,
        '-f',
        wavPath,
        '-l',
        lang,
        '--prompt',
        promptText,
        '-nth',
        '0.65',
        '-sns',
        '-t',
        '6',
        '-oj',
        '-of',
        outPrefix,
      ],
      Math.max(600000, Math.round(audioMs * 2))
    );
  }

  // MARK: - Sarvam AI (saaras:v4 codemix — best-in-class cloud Hinglish)

  private async runSarvamDualStem(
    recording: RecordingRecord,
    settings: AppSettings,
    ffmpegPath: string,
    workDir: string,
    hasMic: boolean,
    hasSys: boolean,
    emitProgress: (progress: TranscriptionProgress) => void
  ): Promise<TranscriptData> {
    let micSegments: TranscriptSegment[] = [];
    let sysSegments: TranscriptSegment[] = [];

    if (hasMic && recording.files.mic) {
      emitProgress({
        recordingId: recording.id,
        status: 'transcribing-mic',
        detail: 'Transcribing your voice via Sarvam Hinglish…',
      });
      micSegments = await this.transcribeStemWithSarvam(
        ffmpegPath,
        recording.files.mic,
        path.join(workDir, 'mic_chunks'),
        'you',
        settings.sarvamApiKey.trim(),
        settings.transcriptionLanguage,
        (progressPct) =>
          emitProgress({
            recordingId: recording.id,
            status: 'transcribing-mic',
            progressPct,
            detail: 'Transcribing your voice via Sarvam Hinglish…',
          })
      );
    }

    if (hasSys && recording.files.system) {
      emitProgress({
        recordingId: recording.id,
        status: 'transcribing-system',
        detail: 'Transcribing meeting audio via Sarvam Hinglish…',
      });
      sysSegments = await this.transcribeStemWithSarvam(
        ffmpegPath,
        recording.files.system,
        path.join(workDir, 'sys_chunks'),
        'them',
        settings.sarvamApiKey.trim(),
        settings.transcriptionLanguage,
        (progressPct) =>
          emitProgress({
            recordingId: recording.id,
            status: 'transcribing-system',
            progressPct,
            detail: 'Transcribing meeting audio via Sarvam Hinglish…',
          })
      );
    }

    emitProgress({
      recordingId: recording.id,
      status: 'merging',
      detail: 'Aligning speakers (You & Them)…',
    });

    const merged = mergeDualStemTranscripts(micSegments, sysSegments);
    return {
      segments: merged,
      provider: 'sarvam',
      language: settings.transcriptionLanguage,
      modelLabel: 'Sarvam Saaras v4 (Hinglish)',
      createdAt: Date.now(),
    };
  }

  private async transcribeStemWithSarvam(
    ffmpegPath: string,
    inputWav: string,
    chunkDir: string,
    speaker: SpeakerRole,
    apiKey: string,
    language: TranscriptionLanguage,
    onProgress: (pct: number) => void
  ): Promise<TranscriptSegment[]> {
    fs.mkdirSync(chunkDir, { recursive: true });
    const chunkSec = 25;
    const pattern = path.join(chunkDir, 'chunk_%04d.wav');

    // Split into 25s 16kHz mono chunks (Sarvam REST limit is 30s per call)
    await runTool(
      'Audio preparation (ffmpeg)',
      ffmpegPath,
      [
        '-nostdin',
        '-loglevel',
        'error',
        '-y',
        '-i',
        inputWav,
        '-ar',
        '16000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        '-f',
        'segment',
        '-segment_time',
        String(chunkSec),
        pattern,
      ],
      600000
    );

    const files = fs
      .readdirSync(chunkDir)
      .filter((f) => f.endsWith('.wav'))
      .sort();

    const segments: TranscriptSegment[] = [];
    const mode = language === 'hinglish' ? 'codemix' : 'transcribe';
    const langCode = language === 'en' ? 'en-IN' : language === 'hi' ? 'hi-IN' : 'unknown';

    for (let i = 0; i < files.length; i++) {
      onProgress(Math.round((i / files.length) * 100));
      const chunkPath = path.join(chunkDir, files[i]);
      if (!hasAudibleEnergy(chunkPath)) continue;

      const offsetSec = i * chunkSec;
      const bytes = fs.readFileSync(chunkPath);
      const form = new FormData();
      form.append('file', new Blob([bytes], { type: 'audio/wav' }), files[i]);
      form.append('model', 'saaras:v4');
      form.append('mode', mode);
      form.append('language_code', langCode);
      form.append('with_timestamps', 'true');

      const data = (await postToSarvam(form, apiKey)) as {
        transcript?: string;
        timestamps?: {
          words?: string[];
          start_time_seconds?: number[];
          end_time_seconds?: number[];
        };
      };

      const text = cleanTranscriptText(data.transcript || '');
      if (!text) continue;

      for (const turn of splitAtPauses(text, data.timestamps, chunkSec)) {
        segments.push({
          id: crypto.randomUUID(),
          speaker,
          startSec: offsetSec + turn.startSec,
          endSec: offsetSec + Math.max(turn.startSec + 0.3, turn.endSec),
          text: turn.text,
        });
      }
    }

    return segments;
  }
}
