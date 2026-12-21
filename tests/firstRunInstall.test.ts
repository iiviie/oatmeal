import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDefaultSettings } from '../electron/storage';
import { describeSetupError, TranscriberService } from '../electron/transcriber';
import type { RecordingRecord, TranscriptionSetup } from '../shared/types';

// Any download attempt fails the way an offline Mac does
vi.mock('https', async () => {
  const { EventEmitter } = await import('events');
  const get = () => {
    const req = Object.assign(new EventEmitter(), { setTimeout: vi.fn(), destroy: vi.fn() });
    setImmediate(() => req.emit('error', new Error('getaddrinfo ENOTFOUND github.com')));
    return req;
  };
  return { default: { get }, get };
});

const HIDDEN = /^\/(opt\/homebrew|usr\/local)\//;
const real = { existsSync: fs.existsSync };
const env = { HOME: process.env.HOME, PATH: process.env.PATH };
let root: string;
let home: string;
let userData: string;

/** Stands in for `uv` and for the Python it installs. Logs each step it is asked to do. */
const FAKE_UV = (log: string) => `#!/bin/sh
echo "$1 $2" >> "${log}"
if [ "$1" = venv ]; then
  for last in "$@"; do :; done
  mkdir -p "$last/bin" "$last/lib/python3.12/site-packages"
  cat > "$last/bin/python" <<'PY'
#!/bin/sh
if [ "$1" = -c ]; then
  snap="$HOME/.cache/huggingface/hub/models--cagataydev--rumble-2-flash-mlx-8bit/snapshots/a"
  mkdir -p "$snap"; echo x > "$snap/model.safetensors"; echo model >> "${log}"
  exit 0
fi
while [ $# -gt 0 ]; do [ "$1" = --out ] && out="$2"; shift; done
echo '{"micSegments":[{"id":"1","speaker":"you","startSec":0,"endSec":1,"text":"hello from the first meeting"}],"systemSegments":[]}' > "$out"
PY
  chmod +x "$last/bin/python"
else
  site="$(dirname "$4")/../lib/python3.12/site-packages"
  mkdir -p "$site/mlx_audio"; touch "$site/soundfile.py"
  # Stopped partway: these two packages landed, the rest did not
  [ -e "${log}.fail" ] && { rm "${log}.fail"; echo "network error" >&2; exit 1; }
  exit 0
fi
`;

function installFakeUv(): string {
  const log = path.join(root, 'steps');
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'uv'), FAKE_UV(log), { mode: 0o755 });
  return log;
}

const steps = (log: string) => fs.readFileSync(log, 'utf-8').trim().split('\n');

function firstRecording(): RecordingRecord {
  const folderPath = path.join(home, 'Documents', 'Oatmeal', 'first');
  fs.mkdirSync(folderPath, { recursive: true });
  const mic = path.join(folderPath, 'mic.wav');
  const wav = Buffer.alloc(44 + 96000);
  wav.write('RIFF', 0, 'latin1');
  wav.writeUInt32LE(36 + 96000, 4);
  wav.write('WAVEfmt ', 8, 'latin1');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(48000, 24);
  wav.writeUInt32LE(96000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'latin1');
  wav.writeUInt32LE(96000, 40);
  for (let i = 0; i < 48000; i++) wav.writeInt16LE(i % 120 < 60 ? 9000 : -9000, 44 + i * 2);
  fs.writeFileSync(mic, wav);
  return {
    id: 'first',
    title: 'First meeting',
    source: 'manual',
    startedAt: 1,
    endedAt: 1001,
    durationSec: 1,
    folderPath,
    files: { mic },
    peaks: { all: [], system: [], mic: [] },
  };
}

const settings = () => ({ ...getDefaultSettings(), transcriptionProvider: 'local-rumble' as const });

describe.runIf(process.platform === 'darwin' && process.arch === 'arm64')(
  'first transcription without Homebrew',
  () => {
    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-install-'));
      home = path.join(root, 'Zoë दिव्या');
      userData = path.join(home, 'Library', 'Application Support', 'oatmeal');
      fs.mkdirSync(userData, { recursive: true });
      process.env.HOME = home;
      process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
      if (os.homedir() !== home) throw new Error('HOME is not isolated');
      vi.spyOn(fs, 'existsSync').mockImplementation(
        (p) => !HIDDEN.test(String(p)) && real.existsSync(p)
      );
    });

    afterEach(() => {
      vi.restoreAllMocks();
      Object.assign(process.env, env);
      fs.rmSync(root, { recursive: true, force: true });
    });

    it('sets itself up and transcribes, with a space and accents in the path and no ffmpeg', async () => {
      const log = installFakeUv();
      const progress: string[] = [];
      const transcript = await new TranscriberService(userData).transcribeRecording(
        firstRecording(),
        settings(),
        (p) => progress.push(p.status)
      );
      expect(transcript.segments.map((s) => s.text)).toEqual(['hello from the first meeting']);
      expect(progress).toContain('downloading-model');
      expect(steps(log)).toEqual(['venv --python', 'pip install', 'model']);
    });

    it('shares one install between setup and a meeting that ends meanwhile', async () => {
      const log = installFakeUv();
      const service = new TranscriberService(userData);
      const stages: string[] = [];
      const setup = service.prepare((s: TranscriptionSetup) => stages.push(s.stage));
      const meeting = service.transcribeRecording(firstRecording(), settings(), () => {});
      await Promise.all([setup, meeting]);
      expect(steps(log).filter((s) => s === 'pip install')).toHaveLength(1);
      expect(stages.at(-1)).toBe('ready');
    });

    it('recovers when the install stopped halfway', async () => {
      const log = installFakeUv();
      fs.writeFileSync(`${log}.fail`, '');
      await expect(new TranscriberService(userData).prepare(() => {})).rejects.toThrow();
      // A new service is what a relaunched app gets
      const service = new TranscriberService(userData);
      expect(service.getLocalModelStatus().rumbleVenvReady).toBe(false);
      await service.prepare(() => {});
      expect(service.getLocalModelStatus().rumbleVenvReady).toBe(true);
    });

    it('explains being offline in plain words and leaves nothing half-downloaded', async () => {
      const seen: TranscriptionSetup[] = [];
      const service = new TranscriberService(userData);
      const failure = await service.prepare((s) => seen.push(s)).catch((e: Error) => e);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toMatch(/internet|connection/i);
      expect((failure as Error).message).not.toMatch(/ENOTFOUND|getaddrinfo|brew/);
      expect(seen.at(-1)?.stage).toBe('error');
      const left = fs.readdirSync(userData, { recursive: true }).map(String);
      expect(left.filter((f) => /\.(download|gz)$/.test(f))).toEqual([]);
    });

    it('refuses to start a download that will not fit on the disk', async () => {
      const log = installFakeUv();
      vi.spyOn(fs, 'statfsSync').mockReturnValue({ bavail: 100_000, bsize: 4096 } as never);
      await expect(new TranscriberService(userData).prepare(() => {})).rejects.toThrow(/space/i);
      expect(fs.existsSync(log)).toBe(false);
    });
  }
);

it.each([
  'Setup failed: invalid peer certificate: UnknownIssuer',
  'Speech model download failed: SSL: CERTIFICATE_VERIFY_FAILED',
  'unable to verify the first certificate',
])('explains a hotel or office network that intercepts downloads: %s', (raw) => {
  expect(describeSetupError(new Error(raw))).toMatch(/network|internet|wi-?fi/i);
});
