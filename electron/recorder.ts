import { ChildProcess, spawn } from 'child_process';
import { EventEmitter } from 'events';
import readline from 'readline';
import { AudioLevels } from '../shared/types';
import { salvageAudio } from './storage';

export interface RecorderStartInfo {
  micActive: boolean;
  systemActive: boolean;
  micDevice: string;
  outDir: string;
}

export interface RecorderStopResult {
  durationSec: number;
  hasSystem: boolean;
  hasMic: boolean;
  hasMixed: boolean;
  outDir: string;
}

export class NativeRecorder extends EventEmitter {
  private proc: ChildProcess | null = null;
  private stopPromise: Promise<RecorderStopResult> | null = null;
  private resolvedStop: ((res: RecorderStopResult) => void) | null = null;
  private lastResult: RecorderStopResult | null = null;
  private startTime = 0;
  private outDir = '';
  private warnings: string[] = [];

  constructor(private readonly helperBinaryPath: string) {
    super();
  }

  public isRunning(): boolean {
    return this.proc !== null;
  }

  public getWarnings(): string[] {
    return [...this.warnings];
  }

  public start(outDir: string, micOnly = false): Promise<RecorderStartInfo> {
    if (this.proc) {
      return Promise.reject(new Error('Recorder is already running'));
    }

    this.outDir = outDir;
    this.startTime = Date.now();
    this.warnings = [];
    this.lastResult = null;
    this.stopPromise = null;

    return new Promise<RecorderStartInfo>((resolve, reject) => {
      let settled = false;
      let started = false;

      const child = spawn(this.helperBinaryPath, ['record', '--out-dir', outDir, ...(micOnly ? ['--mic-only'] : [])], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.proc = child;
      // An EPIPE from a dead helper would otherwise crash the whole app
      child.stdin.on('error', () => {});

      const rl = readline.createInterface({ input: child.stdout });

      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(trimmed);
        } catch {
          return;
        }

        if (msg.type === 'started' && !settled) {
          settled = true;
          started = true;
          resolve({
            micActive: Boolean(msg.micActive),
            systemActive: Boolean(msg.systemActive),
            micDevice: String(msg.micDevice || 'Microphone'),
            outDir: String(msg.outDir || outDir),
          });
        } else if (msg.type === 'levels') {
          const levels: AudioLevels = {
            mic: Number(msg.mic) || 0,
            system: Number(msg.system) || 0,
            elapsedSec: Number(msg.elapsedSec) || (Date.now() - this.startTime) / 1000,
            micFrames: Number(msg.micFrames) || 0,
            systemFrames: Number(msg.systemFrames) || 0,
          };
          this.emit('levels', levels);
        } else if (msg.type === 'warning') {
          const text = String(msg.message || msg.code || 'Recording warning');
          this.warnings.push(text);
          this.emit('warning', text);
        } else if (msg.type === 'stopped') {
          const res: RecorderStopResult = {
            durationSec: Number(msg.durationSec) || (Date.now() - this.startTime) / 1000,
            hasSystem: Boolean(msg.hasSystem),
            hasMic: Boolean(msg.hasMic),
            hasMixed: Boolean(msg.hasMixed),
            outDir: String(msg.outDir || this.outDir),
          };
          this.lastResult = res;
        } else if (msg.type === 'error' && !settled) {
          settled = true;
          reject(new Error(String(msg.message || 'Recorder failed to start')));
        }
      });

      child.stderr.on('data', (chunk) => {
        const text = chunk.toString().trim();
        if (text) this.emit('stderr', text);
      });

      child.on('error', (err) => {
        this.proc = null;
        if (!settled) {
          settled = true;
          reject(err);
        }
        this.finishStop();
      });

      child.on('close', () => {
        this.proc = null;
        if (!settled) {
          settled = true;
          reject(new Error('Native recorder exited before starting'));
        }
        const unexpected = started && !this.stopPromise;
        this.finishStop();
        this.stopPromise = null;
        if (unexpected) this.emit('unexpected-exit');
      });
    });
  }

  /** The helper's own result, or whatever audio it left on disk if it died before reporting. */
  private getResult(): RecorderStopResult {
    if (!this.lastResult) {
      this.lastResult = { ...salvageAudio(this.outDir), outDir: this.outDir };
    }
    return this.lastResult;
  }

  private finishStop(): void {
    const resolve = this.resolvedStop;
    this.resolvedStop = null;
    resolve?.(this.getResult());
  }

  public stop(): Promise<RecorderStopResult> {
    if (!this.proc) {
      // The helper died mid-recording: report what it saved so it isn't discarded as empty
      if (this.outDir) return Promise.resolve(this.getResult());
      return Promise.resolve({
        durationSec: 0,
        hasSystem: false,
        hasMic: false,
        hasMixed: false,
        outDir: this.outDir,
      });
    }
    if (this.stopPromise) return this.stopPromise;

    const child = this.proc;
    this.stopPromise = new Promise<RecorderStopResult>((resolve) => {
      this.resolvedStop = resolve;

      try {
        child.stdin?.write('stop\n');
        child.stdin?.end();
      } catch {
        child.kill('SIGTERM');
      }

      // Mixing time grows with length. SIGTERM lets the helper finish its mix; SIGKILL would lose it
      const elapsedMs = Date.now() - this.startTime;
      let forceTimer: NodeJS.Timeout | undefined;
      const killTimer = setTimeout(() => {
        child.kill('SIGTERM');
        forceTimer = setTimeout(() => child.kill('SIGKILL'), 60_000);
      }, 30_000 + elapsedMs * 0.05);

      child.once('close', () => {
        clearTimeout(killTimer);
        clearTimeout(forceTimer);
      });
    });

    return this.stopPromise;
  }
}
