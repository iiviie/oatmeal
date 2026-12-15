import { ChildProcess, spawn } from 'child_process';
import { EventEmitter } from 'events';
import readline from 'readline';
import { AudioLevels } from '../shared/types';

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

  public start(outDir: string): Promise<RecorderStartInfo> {
    if (this.proc) {
      return Promise.reject(new Error('Recorder is already running'));
    }

    this.outDir = outDir;
    this.startTime = Date.now();
    this.warnings = [];

    return new Promise<RecorderStartInfo>((resolve, reject) => {
      let settled = false;

      const child = spawn(this.helperBinaryPath, ['record', '--out-dir', outDir], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.proc = child;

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
          if (this.resolvedStop) {
            this.resolvedStop(res);
            this.resolvedStop = null;
          }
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
        if (this.resolvedStop) {
          this.resolvedStop({
            durationSec: (Date.now() - this.startTime) / 1000,
            hasSystem: false,
            hasMic: false,
            hasMixed: false,
            outDir: this.outDir,
          });
          this.resolvedStop = null;
        }
      });

      child.on('close', () => {
        this.proc = null;
        if (!settled) {
          settled = true;
          reject(new Error('Native recorder exited before starting'));
        }
        if (this.resolvedStop) {
          this.resolvedStop({
            durationSec: (Date.now() - this.startTime) / 1000,
            hasSystem: false,
            hasMic: false,
            hasMixed: false,
            outDir: this.outDir,
          });
          this.resolvedStop = null;
        }
        this.stopPromise = null;
      });
    });
  }

  public stop(): Promise<RecorderStopResult> {
    if (!this.proc) {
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

      // Safety fallback in case helper takes too long to finalize
      const killTimer = setTimeout(() => {
        if (this.proc === child) {
          child.kill('SIGTERM');
        }
      }, 8000);

      child.once('close', () => clearTimeout(killTimer));
    });

    return this.stopPromise;
  }
}
