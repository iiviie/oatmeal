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
  TranscriptionSetup,
} from '../shared/types';

const execFileAsync = promisify(execFile);

const MODEL_FILENAME = 'ggml-large-v3-turbo-q5_0.bin';
const MODEL_URL =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin';
const MODEL_SIZE_MB = 574;
const RUMBLE_MODEL_ID = 'cagataydev/rumble-2-flash-mlx-8bit';
const RUMBLE_MODEL_BYTES = 726_000_000;
// Tells up to eight people apart by voice. Pinned, so a changed upload can't change behaviour.
const SPEAKER_MODEL_ID = 'mlx-community/Nemotron-3-Diarization';
const SPEAKER_MODEL_REVISION = '59ed2dbfc1346dcea9d423c71306a3a2499c568f';
const SPEAKER_MODEL_BYTES = 199_000_000;

// Checksum from the official release: uv-aarch64-apple-darwin.tar.gz.sha256.
// Keep in step with scripts/setup-rumble-env.sh.
const UV_VERSION = '0.14.0';
const UV_URL = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-aarch64-apple-darwin.tar.gz`;
const UV_SHA256 = '9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1';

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
    path.join(os.homedir(), '.local/bin', name),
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

function requireWhisperCli(): string {
  const cli = findExecutable('whisper-cli');
  if (cli) return cli;
  throw new Error(
    'Whisper is not installed on this Mac. Choose Rumble (Apple Silicon) or Sarvam in Settings, or install it with Homebrew: brew install whisper-cpp'
  );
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

/** Joins short neighbouring turns by the same speaker that are at most 1.2s apart. */
function joinTurns(sorted: TranscriptSegment[]): TranscriptSegment[] {
  const merged: TranscriptSegment[] = [];
  for (const seg of sorted) {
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

export interface SpeakerTurn {
  speaker: SpeakerRole;
  startSec: number;
  endSec: number;
}

/** Gives each segment the person who spoke most of it, or the nearest one if nobody overlaps. */
export function assignSpeakers(
  segments: TranscriptSegment[],
  turns: SpeakerTurn[]
): TranscriptSegment[] {
  return segments.map((seg) => {
    const spoken = new Map<SpeakerRole, number>();
    let nearest: SpeakerTurn | undefined;
    let nearestGap = Infinity;
    for (const turn of turns) {
      const overlap = Math.min(seg.endSec, turn.endSec) - Math.max(seg.startSec, turn.startSec);
      if (overlap > 0) spoken.set(turn.speaker, (spoken.get(turn.speaker) ?? 0) + overlap);
      if (-overlap < nearestGap) {
        nearestGap = -overlap;
        nearest = turn;
      }
    }
    const most = [...spoken].sort((x, y) => y[1] - x[1])[0]?.[0];
    return { ...seg, speaker: most ?? nearest?.speaker ?? 'person-1' };
  });
}

/** Everyone in a room shares one mic, so there is no second stem to compare against. */
export function buildRoomTranscript(segments: TranscriptSegment[]): TranscriptSegment[] {
  return joinTurns(
    segments
      .map((s) => ({ ...s, text: cleanTranscriptText(s.text) }))
      .filter((s) => s.text.length > 0)
      .sort((x, y) => x.startSec - y.startSec || x.endSec - y.endSec)
  );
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

  return joinTurns(combined);
}

// MARK: - Audio Silence Check & 16kHz Preparation

/** afconvert pads its header to 4096 bytes and ffmpeg adds a LIST chunk, so find the data chunk. */
function wavDataStart(fd: number): number {
  const head = Buffer.alloc(8192);
  const n = fs.readSync(fd, head, 0, head.length, 0);
  let pos = 12;
  while (pos + 8 <= n) {
    if (head.toString('latin1', pos, pos + 4) === 'data') return pos + 8;
    const size = head.readUInt32LE(pos + 4);
    pos += 8 + size + (size % 2);
  }
  return 44;
}

function wavChannels(wavPath: string): number | null {
  const head = Buffer.alloc(8192);
  const fd = fs.openSync(wavPath, 'r');
  try {
    const n = fs.readSync(fd, head, 0, head.length, 0);
    let pos = 12;
    while (pos + 12 <= n) {
      if (head.toString('latin1', pos, pos + 4) === 'fmt ') return head.readUInt16LE(pos + 10);
      const size = head.readUInt32LE(pos + 4);
      pos += 8 + size + (size % 2);
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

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

    const dataStart = wavDataStart(fd);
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
  const sampleRate = 16000;
  const bytesPerFrame = 2;

  const fd = fs.openSync(wavPath, 'r');
  try {
    const dataStart = wavDataStart(fd);
    const startByte = dataStart + Math.max(0, Math.floor(startSec * sampleRate)) * bytesPerFrame;
    const endByte = Math.min(
      stat.size,
      dataStart + Math.max(Math.floor(startSec * sampleRate) + 1600, Math.ceil(endSec * sampleRate)) * bytesPerFrame
    );
    const length = endByte - startByte;
    if (length <= 0) return 0;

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
  timeoutMs: number,
  env?: NodeJS.ProcessEnv
): Promise<void> {
  const run = execFileAsync(bin, args, {
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    env: env ?? process.env,
  });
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

export async function convertTo16kMonoWav(
  ffmpegPath: string | null,
  inputWav: string,
  outputWav: string
): Promise<void> {
  if (!ffmpegPath) {
    // Built into macOS, so recordings convert without Homebrew
    await runTool(
      'Audio preparation',
      '/usr/bin/afconvert',
      // afconvert rejects --mix (-50) when there is only one channel to mix
      [
        '-f',
        'WAVE',
        '-d',
        'LEI16@16000',
        '-c',
        '1',
        ...(wavChannels(inputWav) === 1 ? [] : ['--mix']),
        inputWav,
        outputWav,
      ],
      600000
    );
    return;
  }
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

function writeWav16kMono(filePath: string, pcm: Buffer): void {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(filePath, Buffer.concat([header, pcm]));
}

export function cutWav16kMono(wavPath: string, outPath: string, startSec: number, endSec: number): void {
  const fd = fs.openSync(wavPath, 'r');
  try {
    const from = Math.max(0, Math.round(startSec * 16000)) * 2;
    const pcm = Buffer.alloc(Math.max(0, Math.round(endSec * 16000) * 2 - from));
    const n = fs.readSync(fd, pcm, 0, pcm.length, wavDataStart(fd) + from);
    writeWav16kMono(outPath, pcm.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
}

export function splitWav16kMono(wavPath: string, outDir: string, chunkSec: number): string[] {
  const names: string[] = [];
  const fd = fs.openSync(wavPath, 'r');
  try {
    const buf = Buffer.alloc(chunkSec * 32000);
    let pos = wavDataStart(fd);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n < 2) return names;
      pos += n;
      const name = `chunk_${String(names.length).padStart(4, '0')}.wav`;
      writeWav16kMono(path.join(outDir, name), buf.subarray(0, n));
      names.push(name);
    }
  } finally {
    fs.closeSync(fd);
  }
}

// MARK: - First-run Setup Helpers

/** Why Rumble cannot run on this Mac, or null when it can. */
export function rumbleBlocker(
  cpuModel = os.cpus()[0]?.model || '',
  darwinMajor = parseInt(os.release(), 10)
): string | null {
  if (!cpuModel.includes('Apple')) {
    return 'Rumble needs a Mac with Apple Silicon (M1 or later). Choose Whisper or Sarvam in Settings instead.';
  }
  if (darwinMajor < 23) {
    return 'Rumble needs macOS 14 or later. Update macOS, or choose Whisper or Sarvam in Settings.';
  }
  return null;
}

export function describeSetupError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/ENOSPC|no space left/i.test(msg)) {
    return 'Your Mac ran out of disk space. Free up a few GB and try again.';
  }
  // Before the offline check: uv wraps certificate failures in "error sending request"
  if (/certificate|UnknownIssuer|SSL|"http:" not supported|timed out/i.test(msg)) {
    return 'This network is blocking the download. Sign in to the Wi-Fi or try another network, then try again.';
  }
  if (
    /ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|stalled|dns error|error sending request|connection ?error|max retries|LocalEntryNotFound|failed to fetch/i.test(
      msg
    )
  ) {
    return 'The download could not finish. Check your internet connection and try again.';
  }
  return msg;
}

export async function verifySha256(filePath: string, expected: string): Promise<void> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk as Buffer);
  if (hash.digest('hex') !== expected) {
    fs.rmSync(filePath, { force: true });
    throw new Error('A downloaded setup file did not match its checksum, so it was deleted. Try again.');
  }
}

function dirSize(dir: string): number {
  try {
    return fs
      .readdirSync(dir)
      .reduce((sum, name) => sum + fs.lstatSync(path.join(dir, name)).size, 0);
  } catch {
    return 0;
  }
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

interface SarvamReply {
  transcript?: string;
  timestamps?: {
    words?: string[];
    start_time_seconds?: number[];
    end_time_seconds?: number[];
  };
}

/** Sarvam accepts at most 30s of audio per call. */
async function sendToSarvam(
  wavPath: string,
  apiKey: string,
  language: TranscriptionLanguage
): Promise<SarvamReply> {
  const form = new FormData();
  form.append(
    'file',
    new Blob([fs.readFileSync(wavPath)], { type: 'audio/wav' }),
    path.basename(wavPath)
  );
  form.append('model', 'saaras:v4');
  form.append('mode', language === 'hinglish' ? 'codemix' : 'transcribe');
  form.append(
    'language_code',
    language === 'en' ? 'en-IN' : language === 'hi' ? 'hi-IN' : 'unknown'
  );
  form.append('with_timestamps', 'true');
  return (await postToSarvam(form, apiKey)) as SarvamReply;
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
  private setupPromise: Promise<void> | null = null;
  private setupListeners = new Set<(s: TranscriptionSetup) => void>();
  private lastSetup: TranscriptionSetup = { stage: 'idle' };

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
  /** Exists only while packages are being installed, so an interrupted install is never taken as ready. */
  private getInstallMarkerPath(): string {
    return path.join(this.rumbleVenvDir, '.installing');
  }

  private isRumbleVenvReady(): boolean {
    if (!fs.existsSync(this.getRumblePythonPath())) return false;
    if (fs.existsSync(this.getInstallMarkerPath())) return false;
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

  private getRumbleCacheDir(): string {
    return path.join(
      os.homedir(),
      '.cache/huggingface/hub/models--cagataydev--rumble-2-flash-mlx-8bit'
    );
  }

  /** The weights are linked into a snapshot only once fully downloaded. */
  public isRumbleModelCached(): boolean {
    const snapshots = path.join(this.getRumbleCacheDir(), 'snapshots');
    try {
      return fs
        .readdirSync(snapshots)
        .some((snap) => fs.existsSync(path.join(snapshots, snap, 'model.safetensors')));
    } catch {
      return false;
    }
  }

  private getFreeDiskGB(): number | undefined {
    try {
      const st = fs.statfsSync(this.userDataDir);
      return Math.round((st.bavail * st.bsize) / 1e8) / 10;
    } catch {
      return undefined;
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
      appleSilicon: (os.cpus()[0]?.model || '').includes('Apple'),
      freeDiskGB: this.getFreeDiskGB(),
    };
  }

  /**
   * Installs everything the default engine needs. Reports the 'error' stage and rejects on
   * failure. Callers that arrive while an install is running join it.
   */
  public async prepare(onProgress: (s: TranscriptionSetup) => void): Promise<void> {
    if (!this.setupPromise) {
      this.lastSetup = { stage: 'idle' };
      this.setupPromise = this.runSetup().finally(() => {
        this.setupPromise = null;
        this.setupListeners.clear();
      });
    } else if (this.lastSetup.stage !== 'idle') {
      onProgress(this.lastSetup);
    }
    this.setupListeners.add(onProgress);
    return this.setupPromise;
  }

  private reportSetup(setup: TranscriptionSetup): void {
    this.lastSetup = setup;
    for (const listener of this.setupListeners) listener(setup);
  }

  private async runSetup(): Promise<void> {
    await Promise.resolve(); // let the first caller subscribe
    try {
      const blocker = rumbleBlocker();
      if (blocker) throw new Error(blocker);

      const needsRuntime = !this.isRumbleVenvReady();
      const needsModel = !this.isRumbleModelCached();
      if (needsRuntime || needsModel) {
        const needGB = needsRuntime ? 3 : 1.5;
        const freeGB = this.getFreeDiskGB();
        if (freeGB !== undefined && freeGB < needGB) {
          throw new Error(
            `Setup needs about ${needGB} GB of free disk space and this Mac has ${freeGB} GB. Free up space and try again.`
          );
        }
      }
      if (needsRuntime) await this.installRumbleRuntime();
      if (needsModel) await this.downloadRumbleModel();
      this.reportSetup({ stage: 'ready', progressPct: 100, detail: 'Transcription is ready' });
    } catch (err) {
      const error = describeSetupError(err);
      this.reportSetup({ stage: 'error', error });
      throw new Error(error);
    }
  }

  private async ensureUv(): Promise<{ uv: string; env: NodeJS.ProcessEnv }> {
    const installed = findExecutable('uv');
    if (installed) return { uv: installed, env: process.env };

    const toolsDir = path.join(this.userDataDir, 'tools', `uv-${UV_VERSION}`);
    const uv = path.join(toolsDir, 'uv');
    // Use uv's own Python: a clean Mac's /usr/bin/python3 only prompts for developer tools
    const env = { ...process.env, UV_PYTHON_PREFERENCE: 'only-managed' };
    if (fs.existsSync(uv)) return { uv, env };

    fs.mkdirSync(toolsDir, { recursive: true });
    const archive = path.join(toolsDir, 'uv.tar.gz');
    await this.downloadFileWithRedirects(UV_URL, archive, (pct) =>
      this.reportSetup({
        stage: 'installing-runtime',
        progressPct: Math.round(pct * 0.1),
        detail: 'Downloading the setup tool…',
      })
    );
    await verifySha256(archive, UV_SHA256);
    // Unpack aside and rename, so an interrupted unpack never leaves a half-written uv
    const unpackDir = fs.mkdtempSync(path.join(toolsDir, 'unpack-'));
    try {
      await runTool(
        'Setup',
        '/usr/bin/tar',
        ['-xzf', archive, '-C', unpackDir, '--strip-components', '1'],
        120000
      );
      fs.renameSync(path.join(unpackDir, 'uv'), uv);
    } finally {
      fs.rmSync(unpackDir, { recursive: true, force: true });
      fs.rmSync(archive, { force: true });
    }
    return { uv, env };
  }

  private async installRumbleRuntime(): Promise<void> {
    const py = this.getRumblePythonPath();
    this.reportSetup({
      stage: 'installing-runtime',
      progressPct: 0,
      detail: 'Setting up transcription (one time)…',
    });
    fs.mkdirSync(this.userDataDir, { recursive: true });
    const { uv, env } = await this.ensureUv();
    if (!fs.existsSync(py)) {
      this.reportSetup({ stage: 'installing-runtime', progressPct: 10, detail: 'Installing Python…' });
      fs.rmSync(this.rumbleVenvDir, { recursive: true, force: true });
      await runTool('Setup', uv, ['venv', '--python', '3.12', this.rumbleVenvDir], 600000, env);
    }
    this.reportSetup({
      stage: 'installing-runtime',
      progressPct: 30,
      detail: 'Installing transcription software…',
    });
    fs.writeFileSync(this.getInstallMarkerPath(), '');
    await runTool(
      'Setup',
      uv,
      // Wheels only: a source build would need Xcode's compiler, which a clean Mac lacks
      ['pip', 'install', '--python', py, '--only-binary', ':all:', 'mlx-audio>=0.6.12', 'soundfile'],
      1800000,
      env
    );
    fs.rmSync(this.getInstallMarkerPath(), { force: true });
    if (!this.isRumbleVenvReady()) {
      throw new Error('Setup finished but some transcription software is missing. Try again.');
    }
  }

  private async downloadRumbleModel(): Promise<void> {
    await this.downloadModel(
      'Speech model download',
      [RUMBLE_MODEL_ID],
      this.getRumbleCacheDir(),
      RUMBLE_MODEL_BYTES,
      (progressPct, mb) =>
        this.reportSetup({
          stage: 'downloading-model',
          progressPct,
          detail: `Downloading the speech model (${mb}, one time)…`,
        })
    );
  }

  private async downloadModel(
    label: string,
    repoAndRevision: string[],
    cacheDir: string,
    totalBytes: number,
    onProgress: (pct: number, mb: string) => void
  ): Promise<void> {
    const report = () => {
      const bytes = Math.min(dirSize(path.join(cacheDir, 'blobs')), totalBytes);
      onProgress(
        Math.min(99, Math.round((bytes / totalBytes) * 100)),
        `${Math.round(bytes / 1e6)} of ${totalBytes / 1e6} MB`
      );
    };
    report();
    const timer = setInterval(report, 1000);
    try {
      await runTool(
        label,
        this.getRumblePythonPath(),
        [
          '-c',
          'import sys; from huggingface_hub import snapshot_download; snapshot_download(sys.argv[1], revision=(sys.argv[2:] or [None])[0])',
          ...repoAndRevision,
        ],
        2 * 3600000,
        // Plain HTTP writes into the cache as it goes, which is what the progress reads
        { ...process.env, HF_HUB_DISABLE_PROGRESS_BARS: '1', HF_HUB_DISABLE_XET: '1' }
      );
    } finally {
      clearInterval(timer);
    }
  }

  private runtimeFindsSpeakers(): boolean {
    if (!this.isRumbleVenvReady()) return false;
    const lib = path.join(this.rumbleVenvDir, 'lib');
    return fs
      .readdirSync(lib)
      .some((dir) =>
        fs.existsSync(path.join(lib, dir, 'site-packages/mlx_audio/vad/models/nemotron_diarization'))
      );
  }

  /** Installs whatever telling people apart needs, and returns the model's folder. */
  private async ensureSpeakerModel(
    onProgress: (detail: string, pct?: number) => void
  ): Promise<string> {
    const blocker = rumbleBlocker();
    if (blocker) throw new Error('Telling people apart needs a Mac with Apple Silicon and macOS 14 or later.');
    await this.setupPromise?.catch(() => undefined);

    const cacheDir = path.join(
      os.homedir(),
      '.cache/huggingface/hub',
      `models--${SPEAKER_MODEL_ID.replace('/', '--')}`
    );
    const folder = path.join(cacheDir, 'snapshots', SPEAKER_MODEL_REVISION);
    const downloaded = () =>
      ['config.json', 'model.safetensors'].every((f) => fs.existsSync(path.join(folder, f)));
    try {
      if (!this.runtimeFindsSpeakers()) {
        const listener = (s: TranscriptionSetup) =>
          onProgress(s.detail || 'Setting up speaker detection…', s.progressPct);
        this.setupListeners.add(listener);
        try {
          await this.installRumbleRuntime();
        } finally {
          this.setupListeners.delete(listener);
          this.lastSetup = { stage: 'idle' };
        }
      }
      if (!downloaded()) {
        await this.downloadModel(
          'Speaker model download',
          [SPEAKER_MODEL_ID, SPEAKER_MODEL_REVISION],
          cacheDir,
          SPEAKER_MODEL_BYTES,
          (pct, mb) => onProgress(`Downloading speaker detection (${mb}, one time)…`, pct)
        );
      }
    } catch (err) {
      throw new Error(describeSetupError(err));
    }
    if (!downloaded()) throw new Error('The speaker model did not download completely. Try again.');
    return folder;
  }

  public async ensureLocalModel(
    onProgress: (pct: number, detail: string) => void
  ): Promise<string> {
    requireWhisperCli(); // before spending 574 MB on a model nothing can run
    const target = this.getModelPath();
    if (fs.existsSync(target) && fs.statSync(target).size > 200_000_000) {
      return target;
    }
    if (this.downloadPromise) return this.downloadPromise;

    this.downloadPromise = this.downloadFileWithRedirects(MODEL_URL, target, onProgress)
      .catch((err) => {
        throw new Error(describeSetupError(err));
      })
      .finally(() => {
        this.downloadPromise = null;
      });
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
              new Error(`Download failed: ${(e as Error).message}. Check your connection and try again.`)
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
      }

      if (recording.source === 'in-person' && hasMic) {
        return await this.transcribeRoom(recording, settings, ffmpegPath, workDir, emitProgress);
      }

      if (settings.transcriptionProvider === 'sarvam') {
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

  // MARK: - Meetings in one room

  /** The mic holds everyone, so find who speaks when before reading the words. */
  private async transcribeRoom(
    recording: RecordingRecord,
    settings: AppSettings,
    ffmpegPath: string | null,
    workDir: string,
    emitProgress: (progress: TranscriptionProgress) => void
  ): Promise<TranscriptData> {
    const recordingId = recording.id;
    const provider = settings.transcriptionProvider;
    const setupProgress = (detail?: string, progressPct?: number) =>
      emitProgress({ recordingId, status: 'downloading-model', progressPct, detail });

    if (provider === 'local-rumble') {
      await this.prepare((setup) => {
        if (setup.stage !== 'installing-runtime' && setup.stage !== 'downloading-model') return;
        setupProgress(setup.detail, setup.progressPct);
      });
    }
    if (provider === 'local-whisper') requireWhisperCli();
    const speakerModel = await this.ensureSpeakerModel(setupProgress);

    const mic16k = path.join(workDir, 'room_16k.wav');
    await convertTo16kMonoWav(ffmpegPath, recording.files.mic!, mic16k);
    const outJson = path.join(workDir, 'room_out.json');
    const args = [
      resolveRumbleScriptPath(),
      '--language',
      settings.transcriptionLanguage,
      '--model',
      RUMBLE_MODEL_ID,
      '--mic',
      mic16k,
      '--speaker-model',
      speakerModel,
      '--out',
      outJson,
    ];
    if (provider !== 'local-rumble') args.push('--speakers-only');
    await this.runRumbleScript(args, recordingId, emitProgress);
    const found = JSON.parse(fs.readFileSync(outJson, 'utf-8')) as {
      micSegments?: TranscriptSegment[];
      turns?: SpeakerTurn[];
    };

    let segments = found.micSegments ?? [];
    let modelLabel = 'Rumble-2-Flash (MLX)';
    const reading = (progressPct?: number) =>
      emitProgress({
        recordingId,
        status: 'transcribing-mic',
        progressPct,
        detail: 'Transcribing the room…',
      });
    if (provider === 'local-whisper') {
      modelLabel = 'Whisper Large v3 Turbo (Local)';
      reading();
      const words = await this.whisperStem(settings, mic16k, workDir, 'room', 'person-1', recordingId, emitProgress);
      segments = assignSpeakers(words, found.turns ?? []);
    } else if (provider === 'sarvam') {
      modelLabel = 'Sarvam Saaras v4 (Hinglish)';
      const turns = found.turns ?? [];
      for (const [i, turn] of turns.entries()) {
        reading(Math.round((i / turns.length) * 100));
        const file = path.join(workDir, 'turn.wav');
        cutWav16kMono(mic16k, file, turn.startSec, turn.endSec);
        if (!hasAudibleEnergy(file)) continue;
        const data = await sendToSarvam(file, settings.sarvamApiKey.trim(), settings.transcriptionLanguage);
        const text = cleanTranscriptText(data.transcript || '');
        if (text) segments.push({ id: crypto.randomUUID(), ...turn, text });
      }
    }

    emitProgress({ recordingId, status: 'merging', detail: 'Finishing the transcript…' });
    return {
      segments: buildRoomTranscript(segments),
      provider,
      language: settings.transcriptionLanguage,
      modelLabel,
      createdAt: Date.now(),
    };
  }

  // MARK: - Local Rumble-2-Flash (Apple Silicon MLX)

  private async runRumbleScript(
    args: string[],
    recordingId: string,
    emitProgress: (progress: TranscriptionProgress) => void
  ): Promise<void> {
    const room = args.includes('--speaker-model');
    await new Promise<void>((resolve, reject) => {
      const child = spawn(this.getRumblePythonPath(), args, {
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
      // Loading and long turns print nothing, so only a very long silence counts as a hang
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
                  : ev.stage === 'finding-speakers'
                    ? 'finding-speakers'
                    : 'preparing';
            emitProgress({
              recordingId,
              status,
              detail: ev.detail || 'Running Rumble-2-Flash…',
            });
          } else if (ev.type === 'progress') {
            emitProgress({
              recordingId,
              status:
                ev.speaker === 'them'
                  ? 'transcribing-system'
                  : ev.speaker === 'room'
                    ? 'finding-speakers'
                    : 'transcribing-mic',
              progressPct: ev.pct,
              detail:
                ev.speaker === 'them'
                  ? 'Transcribing meeting audio (Them)…'
                  : ev.speaker === 'room'
                    ? 'Working out who is speaking…'
                    : room
                      ? 'Transcribing the room…'
                      : 'Transcribing your voice (You)…',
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
  }

  private async runLocalRumbleDualStem(
    recording: RecordingRecord,
    settings: AppSettings,
    ffmpegPath: string | null,
    workDir: string,
    hasMic: boolean,
    hasSys: boolean,
    emitProgress: (progress: TranscriptionProgress) => void
  ): Promise<TranscriptData> {
    const scriptPath = resolveRumbleScriptPath();
    if (!fs.existsSync(scriptPath)) {
      throw new Error(`Rumble-2-Flash runner script missing at ${scriptPath}`);
    }

    await this.prepare((setup) => {
      if (setup.stage !== 'installing-runtime' && setup.stage !== 'downloading-model') return;
      emitProgress({
        recordingId: recording.id,
        status: 'downloading-model',
        progressPct: setup.progressPct,
        detail: setup.detail,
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

    await this.runRumbleScript(args, recording.id, emitProgress);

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
    ffmpegPath: string | null,
    workDir: string,
    hasMic: boolean,
    hasSys: boolean,
    emitProgress: (progress: TranscriptionProgress) => void
  ): Promise<TranscriptData> {
    requireWhisperCli();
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
      micSegments = await this.whisperStem(settings, mic16k, workDir, 'mic', 'you', recording.id, emitProgress);
    }

    if (hasSys && recording.files.system) {
      emitProgress({
        recordingId: recording.id,
        status: 'transcribing-system',
        detail: 'Transcribing meeting audio (Them)…',
      });
      const sys16k = path.join(workDir, 'sys_16k.wav');
      await convertTo16kMonoWav(ffmpegPath, recording.files.system, sys16k);
      sysSegments = await this.whisperStem(settings, sys16k, workDir, 'sys', 'them', recording.id, emitProgress);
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

  private async whisperStem(
    settings: AppSettings,
    wav16k: string,
    workDir: string,
    name: string,
    speaker: SpeakerRole,
    recordingId: string,
    emitProgress: (progress: TranscriptionProgress) => void
  ): Promise<TranscriptSegment[]> {
    const whisperCli = requireWhisperCli();

    const modelPath = await this.ensureLocalModel((pct, detail) => {
      emitProgress({
        recordingId,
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

    const outPrefix = path.join(workDir, `${name}_out`);
    await this.execWhisper(whisperCli, modelPath, wav16k, outPrefix, langFlag, promptText);
    return filterSilentSegments(wav16k, parseWhisperJson(`${outPrefix}.json`, speaker));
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
    ffmpegPath: string | null,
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
    ffmpegPath: string | null,
    inputWav: string,
    chunkDir: string,
    speaker: SpeakerRole,
    apiKey: string,
    language: TranscriptionLanguage,
    onProgress: (pct: number) => void
  ): Promise<TranscriptSegment[]> {
    fs.mkdirSync(chunkDir, { recursive: true });
    const chunkSec = 25;
    const full = path.join(chunkDir, 'full.wav');
    await convertTo16kMonoWav(ffmpegPath, inputWav, full);

    // Split into 25s 16kHz mono chunks (Sarvam REST limit is 30s per call)
    const files = splitWav16kMono(full, chunkDir, chunkSec);

    const segments: TranscriptSegment[] = [];
    for (let i = 0; i < files.length; i++) {
      onProgress(Math.round((i / files.length) * 100));
      const chunkPath = path.join(chunkDir, files[i]);
      if (!hasAudibleEnergy(chunkPath)) continue;

      const offsetSec = i * chunkSec;
      const data = await sendToSarvam(chunkPath, apiKey, language);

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
