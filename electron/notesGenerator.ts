import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  AppSettings,
  NotesAgentAvailability,
  NotesAgentProvider,
  RecordingRecord,
  TranscriptSegment,
} from '../shared/types';

export interface GeneratedNotesResult {
  title?: string;
  markdown: string;
  generatedBy: string;
}

const NOTES_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'markdown'],
  properties: {
    title: {
      type: 'string',
      description: 'Concise 4-8 word descriptive meeting title in Title Case.',
    },
    markdown: {
      type: 'string',
      description:
        'Clean Granola-style Markdown meeting notes with ## Summary, ## Key Decisions, ## Discussion Notes, ## Action Items (- [ ] checkboxes), and ## Open Questions, citing inline [mm:ss] timestamps.',
    },
  },
};

export function findAgentCli(name: 'codex' | 'claude'): string | null {
  const home = os.homedir();
  const candidates = [
    path.join(home, '.local', 'bin', name),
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

export function getNotesAgentAvailability(): NotesAgentAvailability {
  return {
    codexAvailable: Boolean(findAgentCli('codex')),
    claudeAvailable: Boolean(findAgentCli('claude')),
  };
}

export function formatTranscriptForPrompt(segments: TranscriptSegment[]): string {
  return segments
    .map((s) => {
      const total = Math.max(0, Math.floor(s.startSec));
      const mm = String(Math.floor(total / 60)).padStart(2, '0');
      const ss = String(total % 60).padStart(2, '0');
      const speaker = s.speaker === 'you' ? 'You' : 'Them';
      return `[${mm}:${ss}] ${speaker}: ${s.text}`;
    })
    .join('\n');
}

export function isGenericTitle(title: string): boolean {
  const t = (title || '').trim().toLowerCase();
  if (!t) return true;
  if (t === 'slack huddle' || t === 'google meet' || t === 'untitled recording' || t === 'untitled meeting') {
    return true;
  }
  if (/^google meet \([a-z]{3}-[a-z]{4}-[a-z]{3}\)$/.test(t)) return true;
  return false;
}

export function buildMeetingNotesPrompt(
  record: RecordingRecord,
  transcriptText: string,
  requireRawJson: boolean
): string {
  const mins = Math.max(1, Math.round(record.durationSec / 60));
  const jsonInstruction = requireRawJson
    ? `Return ONLY a single valid JSON object with exactly two string fields: {"title": "...", "markdown": "..."}. Do not wrap in code fences or add any text outside the JSON.`
    : `Return the result strictly conforming to the provided JSON schema with "title" and "markdown".`;

  return [
    `You are Oatmeal's meeting notes assistant. Read the full speaker-attributed meeting transcript below and produce crisp, high-signal Granola-style meeting notes.`,
    ``,
    `Meeting metadata:`,
    `- Source: ${record.source}`,
    `- Current title: ${record.title}`,
    `- Duration: ~${mins} min`,
    ``,
    `Rules:`,
    `1. The speakers may mix Hindi and English (Hinglish). Write clean, natural English notes while preserving exact project names, technical terms, tools, tags, and acronyms mentioned.`,
    `2. Structure "markdown" with only the sections that have real content:`,
    `   - ## Summary (2-3 crisp sentences capturing the outcome)`,
    `   - ## Key Decisions (concise bullets with **bold lead-in**)`,
    `   - ## Discussion Notes (key points grouped cleanly, no fluff)`,
    `   - ## Action Items (Markdown checkboxes \`- [ ] **You:** ...\` or \`- [ ] **Them:** ...\`)`,
    `   - ## Open Questions (unresolved items or follow-ups)`,
    `3. Cite inline clickable timestamps like \`[04:12]\` next to important decisions, topics, and action items using timestamps from the transcript.`,
    `4. Never invent names, decisions, or facts that are not supported by the transcript. Ignore brief audio transcription glitches.`,
    `5. For "title", provide a concise, specific 4-8 word meeting title (e.g., "Echo Pipeline Architecture & Tagging").`,
    `6. ${jsonInstruction}`,
    ``,
    `Transcript:`,
    transcriptText,
  ].join('\n');
}

export function parseAgentNotesOutput(raw: string): { title?: string; markdown: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Notes agent returned an empty response.');
  }

  // Strip markdown json fences if present
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  // Try direct JSON parse or extract outermost JSON object
  const jsonCandidates = [unfenced];
  const firstBrace = unfenced.indexOf('{');
  const lastBrace = unfenced.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    jsonCandidates.push(unfenced.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of jsonCandidates) {
    try {
      const parsed = JSON.parse(candidate) as { title?: unknown; markdown?: unknown };
      if (typeof parsed.markdown === 'string' && parsed.markdown.trim()) {
        return {
          title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : undefined,
          markdown: parsed.markdown.trim(),
        };
      }
    } catch {
      // fall through
    }
  }

  // Graceful fallback: treat response as direct Markdown notes
  return { markdown: trimmed };
}

function buildCliEnv(): NodeJS.ProcessEnv {
  const home = os.homedir();
  const extraPaths = [
    path.join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ];
  return {
    ...process.env,
    PATH: `${extraPaths.join(':')}:${process.env.PATH || ''}`,
  };
}

export class NotesGeneratorService {
  public async generate(
    record: RecordingRecord,
    settings: AppSettings,
    overrideProvider?: NotesAgentProvider
  ): Promise<GeneratedNotesResult> {
    const segments = record.transcript?.segments ?? [];
    if (segments.length === 0) {
      throw new Error('Transcribe this meeting first before generating notes.');
    }

    const provider = overrideProvider ?? settings.notesAgentProvider;
    const transcriptText = formatTranscriptForPrompt(segments);

    if (provider === 'codex') {
      return await this.runCodex(record, transcriptText, settings);
    }
    if (provider === 'claude') {
      return await this.runClaude(record, transcriptText, settings);
    }
    if (provider === 'webhook') {
      return await this.runWebhook(record, transcriptText, settings);
    }

    throw new Error('Automatic notes generation is disabled in Settings.');
  }

  public async notifyWebhookIfConfigured(
    record: RecordingRecord,
    settings: AppSettings
  ): Promise<{ title?: string; markdown?: string } | null> {
    const url = (settings.notesWebhookUrl || '').trim();
    if (!url) return null;

    const segments = record.transcript?.segments ?? [];
    const transcriptText = formatTranscriptForPrompt(segments);
    const payload = {
      event: 'meeting.transcribed',
      recordingId: record.id,
      title: record.title,
      source: record.source,
      meetingCode: record.meetingCode,
      startedAt: record.startedAt,
      endedAt: record.endedAt,
      durationSec: record.durationSec,
      folderPath: record.folderPath,
      transcriptPath: record.files.transcript,
      notesPath: path.join(record.folderPath, 'notes.md'),
      transcriptText,
      segments,
    };

    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!resp.ok) {
      const body = await resp.text().catch(() => '');
      throw new Error(`Webhook returned HTTP ${resp.status}: ${body.slice(0, 160)}`);
    }

    const contentType = resp.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = (await resp.json().catch(() => null)) as {
        title?: string;
        markdown?: string;
        notes?: string;
      } | null;
      if (data && (data.markdown || data.notes)) {
        return {
          title: typeof data.title === 'string' ? data.title.trim() : undefined,
          markdown: String(data.markdown || data.notes).trim(),
        };
      }
    }
    return null;
  }

  private async runCodex(
    record: RecordingRecord,
    transcriptText: string,
    settings: AppSettings
  ): Promise<GeneratedNotesResult> {
    const codexBin = findAgentCli('codex');
    if (!codexBin) {
      throw new Error('Codex CLI not found in ~/.local/bin/codex or PATH.');
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oatmeal-codex-'));
    const schemaPath = path.join(workDir, 'schema.json');
    const outPath = path.join(workDir, 'out.json');
    fs.writeFileSync(schemaPath, JSON.stringify(NOTES_JSON_SCHEMA, null, 2));

    const prompt = buildMeetingNotesPrompt(record, transcriptText, false);
    const args = [
      'exec',
      '--ignore-user-config',
      '--skip-git-repo-check',
      '--ephemeral',
      '-s',
      'read-only',
      '--color',
      'never',
      '-C',
      record.folderPath,
      '--output-schema',
      schemaPath,
      '-o',
      outPath,
    ];
    if (settings.notesModel.trim()) {
      args.push('-m', settings.notesModel.trim());
    }
    args.push('-');

    try {
      await this.spawnWithStdin(codexBin, args, prompt, 240_000);
      if (!fs.existsSync(outPath)) {
        throw new Error('Codex finished without writing notes output.');
      }
      const raw = fs.readFileSync(outPath, 'utf-8');
      const parsed = parseAgentNotesOutput(raw);
      return {
        ...parsed,
        generatedBy: settings.notesModel.trim() ? `Codex (${settings.notesModel.trim()})` : 'Codex',
      };
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  private async runClaude(
    record: RecordingRecord,
    transcriptText: string,
    settings: AppSettings
  ): Promise<GeneratedNotesResult> {
    const claudeBin = findAgentCli('claude');
    if (!claudeBin) {
      throw new Error('Claude Code CLI not found in ~/.local/bin/claude or PATH.');
    }

    const prompt = buildMeetingNotesPrompt(record, transcriptText, true);
    const args = ['-p', '--output-format', 'text', '--no-session-persistence', '--tools', ''];
    if (settings.notesModel.trim()) {
      args.push('--model', settings.notesModel.trim());
    }

    const stdout = await this.spawnWithStdin(claudeBin, args, prompt, 240_000);
    const parsed = parseAgentNotesOutput(stdout);
    return {
      ...parsed,
      generatedBy: settings.notesModel.trim()
        ? `Claude Code (${settings.notesModel.trim()})`
        : 'Claude Code',
    };
  }

  private async runWebhook(
    record: RecordingRecord,
    _transcriptText: string,
    settings: AppSettings
  ): Promise<GeneratedNotesResult> {
    if (!settings.notesWebhookUrl.trim()) {
      throw new Error('Add a Webhook URL in Settings → Notes first.');
    }
    const res = await this.notifyWebhookIfConfigured(record, settings);
    if (!res?.markdown) {
      throw new Error(
        'Webhook was notified, but did not return {"markdown": "..."} in its JSON response.'
      );
    }
    return {
      title: res.title,
      markdown: res.markdown,
      generatedBy: 'Webhook',
    };
  }

  private spawnWithStdin(
    bin: string,
    args: string[],
    stdinText: string,
    timeoutMs: number
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: buildCliEnv(),
      });

      let stdout = '';
      let stderr = '';

      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error(`Notes agent timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve(stdout);
        } else {
          const errSnippet = (stderr || stdout).trim().slice(-320);
          reject(new Error(`Notes agent exited (${code}): ${errSnippet || 'Unknown error'}`));
        }
      });

      child.stdin.write(stdinText);
      child.stdin.end();
    });
  }
}
