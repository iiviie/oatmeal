import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NotesGeneratorService,
  buildNotesPromptForCopy,
  explainAgentFailure,
  findAgentCli,
  getNotesAgentAvailability,
  readLoginShellDirs,
  refreshNotesAgentAvailability,
  resolveNotesAgent,
} from '../electron/notesGenerator';
import { AppSettings, RecordingRecord } from '../shared/types';

// macOS can take seconds to clear a newly written executable
vi.setConfig({ testTimeout: 20_000 });

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-agents-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function fake(name: string, body: string, sub = 'bin'): string {
  const folder = path.join(dir, sub);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return folder;
}

const codex = (status: string, run = 'exit 1') => `case "$*" in
  --version) echo "codex-cli 1.0";;
  "login --help") printf 'Commands:\n  status  Show login status\n';;
  "login status") ${status};;
  *) cat >/dev/null; ${run};;
esac`;

const claude = (json: string, run = 'exit 1', help = '  status  Show') => `case "$*" in
  --version) echo "1.0 (Claude Code)";;
  "auth --help") printf 'Commands:\n${help}\n';;
  "auth status") echo '${json}'; exit 1;;
  *) cat >/dev/null; ${run};;
esac`;

const record = {
  id: 'r1',
  title: 'Sync',
  source: 'manual',
  durationSec: 60,
  folderPath: '/tmp/r1',
  files: {},
  transcript: { segments: [{ id: '1', speaker: 'you', startSec: 0, endSec: 1, text: 'Ship it' }] },
} as unknown as RecordingRecord;
const settings = (notesAgentProvider: string, notesModel = '') =>
  ({ notesAgentProvider, notesModel, notesWebhookUrl: '' }) as AppSettings;

describe('resolveNotesAgent', () => {
  it('lets only auto pick a provider', () => {
    const both = { codexAvailable: true, claudeAvailable: true };
    const none = { codexAvailable: false, claudeAvailable: false };
    expect(resolveNotesAgent('auto', both)).toBe('codex');
    expect(resolveNotesAgent('auto', { ...both, codexSignedIn: false })).toBe('claude');
    expect(
      resolveNotesAgent('auto', { ...both, codexSignedIn: false, claudeSignedIn: false })
    ).toBeNull();
    expect(resolveNotesAgent('auto', none)).toBeNull();
    expect(resolveNotesAgent('codex', { ...none, claudeAvailable: true })).toBe('codex');
    expect(resolveNotesAgent('webhook', none)).toBe('webhook');
    expect(resolveNotesAgent('off', both)).toBeNull();
  });
});

describe('refreshNotesAgentAvailability', () => {
  it('skips a CLI that will not run and reads sign-in state', async () => {
    const broken = fake('codex', 'exit 127', 'broken');
    const good = fake('codex', codex('echo "Logged in using ChatGPT" >&2'), 'good');
    fake('claude', claude('{"loggedIn": false, "apiProvider": "firstParty"}'), 'good');
    const found = await refreshNotesAgentAvailability([broken, good]);
    expect(found).toEqual({
      codexAvailable: true,
      claudeAvailable: true,
      codexSignedIn: true,
      claudeSignedIn: false,
    });
    expect(getNotesAgentAvailability()).toEqual(found);
    expect(findAgentCli('codex')).toBe(path.join(good, 'codex'));

    expect((await refreshNotesAgentAvailability([broken])).codexAvailable).toBe(false);
  });

  it('never sends "auth status" to a CLI whose help does not list it', async () => {
    const marker = path.join(dir, 'called');
    const bin = fake(
      'claude',
      `case "$*" in --version) echo 1;; "auth --help") echo "Usage: claude [prompt]";; *) touch "${marker}";; esac`
    );
    const found = await refreshNotesAgentAvailability([bin]);
    expect(found.claudeAvailable).toBe(true);
    expect(found.claudeSignedIn).toBeUndefined();
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe('readLoginShellDirs', () => {
  const shell = (body: string) => path.join(fake('sh', body, 'shell'), 'sh');

  it('ignores startup noise and relative entries', async () => {
    const bin = shell(`echo "Welcome /not/a:path"; PATH="/a b/bin:rel:/c"; eval "$2"; echo bye`);
    expect(await readLoginShellDirs(bin)).toEqual(['/a b/bin', '/c']);
  });

  it('gives up on a shell that hangs, fails or is missing', async () => {
    expect(await readLoginShellDirs(shell('/bin/sleep 30'), 200)).toEqual([]);
    expect(await readLoginShellDirs(shell('exit 1'))).toEqual([]);
    expect(await readLoginShellDirs(path.join(dir, 'nope'))).toEqual([]);
  });
});

describe('generate', () => {
  const service = new NotesGeneratorService();

  it('uses Claude on auto when Codex is signed out, without the saved model name', async () => {
    const bin = fake('codex', codex('echo "Not logged in"; exit 1'));
    fake(
      'claude',
      claude(
        '{"loggedIn": true}',
        `case "$*" in *--model*) exit 9;; esac; echo '{"title":"T","markdown":"- done"}'`
      )
    );
    await refreshNotesAgentAvailability([bin]);
    const result = await service.generate(record, settings('auto', 'gpt-x'));
    expect(result).toEqual({ title: 'T', markdown: '- done', generatedBy: 'Claude Code' });
  });

  it('keeps an explicit provider and explains why it failed', async () => {
    const bin = fake('codex', codex('echo "Not logged in"; exit 1', 'echo "Not logged in" >&2; exit 1'));
    fake('claude', claude('{"loggedIn": true}', 'echo wrong-provider'));
    await refreshNotesAgentAvailability([bin]);
    await expect(service.generate(record, settings('codex'))).rejects.toThrow(/run "codex login"/);
  });
});

describe('explainAgentFailure', () => {
  it.each([
    ["error: unexpected argument '--ephemeral' found", /out of date/],
    ["The 'x' model is not supported when using Codex", /does not accept the model "x"/],
    ["You've hit your usage limit. Try again later.", /usage limit/],
    ['401 Unauthorized', /signed out/],
    ['error sending request for url', /internet connection/],
  ])('explains %s', (output, expected) => {
    expect(explainAgentFailure('codex', output, 'x')).toMatch(expected);
  });

  it('does not blame something said in the meeting', () => {
    expect(explainAgentFailure('codex', 'we hit the usage limit </transcript> boom', '')).toBeNull();
  });
});

describe('buildNotesPromptForCopy', () => {
  it('asks for Markdown, not JSON, and is empty without a transcript', () => {
    const prompt = buildNotesPromptForCopy(record);
    expect(prompt).toContain('You: Ship it');
    expect(prompt).not.toMatch(/json|"markdown"/i);
    expect(buildNotesPromptForCopy({ ...record, transcript: undefined })).toBe('');
  });
});
