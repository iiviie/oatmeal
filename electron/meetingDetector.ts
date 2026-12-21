import { DetectedMeeting } from '../shared/types';
import {
  BrowserMeetTab,
  extractMeetCodeFromTitle,
  formatMeetTitle,
} from './browserInspector';

export interface NativeAudioProcess {
  pid: number;
  bundleId: string;
  appName: string;
  isRunningInput: boolean;
  isRunningOutput: boolean;
}

export interface NativeWindowInfo {
  ownerName: string;
  ownerPid: number;
  bundleId: string;
  title: string;
  layer: number;
  width?: number;
  height?: number;
}

export interface NativeSnapshot {
  ts: number;
  anyInputRunning: boolean;
  defaultInputDevice: string;
  audioProcesses: NativeAudioProcess[];
  windows: NativeWindowInfo[];
  runningMeetingApps: string[];
}

export interface DetectorConfig {
  endGraceMs: number;
  micDropEndMs: number;
  slackOutputOnlyConfirmMs: number;
  slackUnconfirmedMs: number;
  meetInputOnlyConfirmMs: number;
  meetOutputOnlyConfirmMs: number;
  resuppressMs: number;
}

export interface DetectorEvent {
  type: 'meeting-started' | 'meeting-ended' | 'meeting-updated';
  meeting: DetectedMeeting;
}

const DEFAULT_CONFIG: DetectorConfig = {
  endGraceMs: 12000,
  // Some browsers close the mic while muted, so do not cut a muted listener off quickly
  micDropEndMs: 60000,
  slackOutputOnlyConfirmMs: 2500,
  slackUnconfirmedMs: 20000,
  meetInputOnlyConfirmMs: 10000,
  meetOutputOnlyConfirmMs: 20000,
  resuppressMs: 60000,
};

interface MeetSighting {
  key: string;
  code: string;
  title: string;
  url?: string;
  browser: string;
  front: boolean;
  fromWindowTitle: boolean;
  attributedInput: boolean;
  input: boolean;
  output: boolean;
}

interface Candidate {
  meeting: DetectedMeeting;
  inputActive: boolean;
  attributedInput?: boolean;
  fromWindowTitle?: boolean;
}

function isArcName(appName: string): boolean {
  return appName === 'arc' || appName.startsWith('arc ');
}

function isGenericTitle(title: string): boolean {
  return /^(google meet( \(.*\))?|meet|slack huddle)$/i.test(title.trim());
}

function matchesBrowserFamily(bundleId: string, appName: string, targetBundleId: string): boolean {
  const b = bundleId.toLowerCase();
  const a = appName.toLowerCase();
  const t = targetBundleId.toLowerCase();

  if (b && (b === t || b.startsWith(t + '.'))) return true;
  if (t.includes('chrome') && (b.includes('chrome') || a.includes('chrome'))) return true;
  if (t.includes('brave') && (b.includes('brave') || a.includes('brave'))) return true;
  if (t.includes('safari') && (b.includes('safari') || b.includes('webkit') || a.includes('safari'))) return true;
  if (t.includes('thebrowser') && (b.includes('thebrowser') || isArcName(a))) return true;
  if (t.includes('edgemac') && (b.includes('edgemac') || a.includes('edge'))) return true;
  return false;
}

function isSlackProcess(p: NativeAudioProcess): boolean {
  const b = p.bundleId.toLowerCase();
  const a = p.appName.toLowerCase();
  return b.includes('slackmacgap') || a === 'slack' || a.startsWith('slack ');
}

function isBrowserProcess(p: NativeAudioProcess): boolean {
  const b = p.bundleId.toLowerCase();
  const a = p.appName.toLowerCase();
  return (
    b.includes('chrome') ||
    b.includes('brave') ||
    b.includes('safari') ||
    b.includes('webkit') ||
    b.includes('thebrowser') ||
    b.includes('edgemac') ||
    b.includes('firefox') ||
    a.includes('chrome') ||
    a.includes('brave') ||
    a.includes('safari') ||
    a.includes('microsoft edge') ||
    a.includes('firefox') ||
    isArcName(a)
  );
}

function extractSlackHuddleTitle(windows: NativeWindowInfo[]): string | null {
  for (const win of windows) {
    const owner = win.ownerName.toLowerCase();
    const b = win.bundleId.toLowerCase();
    if (!owner.includes('slack') && !b.includes('slackmacgap')) continue;
    const title = (win.title || '').trim();
    if (!title) continue;
    if (/huddle/i.test(title)) {
      const cleaned = title.replace(/\s*[-–—]\s*Slack$/i, '').trim();
      if (cleaned) return cleaned;
    }
  }
  return null;
}

export class MeetingDetector {
  private readonly config: DetectorConfig;
  private activeMeeting: DetectedMeeting | null = null;
  private hadInputActive = false;
  private missingSinceTs: number | null = null;
  private micDroppedSinceTs: number | null = null;
  private slackPendingSinceTs: number | null = null;
  private slackSessionCounter = 0;
  private lastTs = 0;
  private activeFromWindowTitle = false;
  private hadAttributedInput = false;
  private pendingMeets = new Map<string, { kind: 'input' | 'output'; since: number }>();
  // Meets whose mic closed while the tab stayed open: other tabs' audio must not restart them
  private leftMeetKeys = new Set<string>();
  // Value is when the suppression expires; Infinity while the meeting is still going
  private suppressedKeys = new Map<string, number>();

  constructor(config?: Partial<DetectorConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  public getActiveMeeting(): DetectedMeeting | null {
    return this.activeMeeting;
  }

  public isSuppressed(meetingKey: string): boolean {
    return this.suppressedKeys.has(meetingKey);
  }

  public suppress(meetingKey: string): void {
    this.suppressedKeys.set(meetingKey, Number.POSITIVE_INFINITY);
  }

  public reset(): void {
    this.activeMeeting = null;
    this.hadInputActive = false;
    this.missingSinceTs = null;
    this.micDroppedSinceTs = null;
    this.slackPendingSinceTs = null;
    this.lastTs = 0;
    this.activeFromWindowTitle = false;
    this.hadAttributedInput = false;
    this.pendingMeets.clear();
    this.leftMeetKeys.clear();
  }

  public evaluate(snapshot: NativeSnapshot, browserTabs: BrowserMeetTab[]): DetectorEvent[] {
    const events: DetectorEvent[] = [];
    const now = snapshot.ts;

    // A snapshot that waited on a slow browser check can arrive after newer ones
    if (now < this.lastTs && this.lastTs - now < 60000) return events;
    this.lastTs = now;

    const candidate = this.findCandidate(snapshot, browserTabs, now);

    if (!this.activeMeeting) {
      if (candidate) {
        this.beginActive(candidate, now);
        events.push({ type: 'meeting-started', meeting: candidate.meeting });
      }
      return events;
    }

    // Already tracking an active meeting
    if (candidate && candidate.meeting.meetingKey === this.activeMeeting.meetingKey) {
      this.missingSinceTs = null;

      // Update title if a better one arrives (e.g. Meet tab finished loading title)
      if (
        candidate.meeting.title !== this.activeMeeting.title &&
        !isGenericTitle(candidate.meeting.title)
      ) {
        this.activeMeeting = { ...this.activeMeeting, title: candidate.meeting.title };
        events.push({ type: 'meeting-updated', meeting: this.activeMeeting });
      }

      if (candidate.attributedInput) this.hadAttributedInput = true;
      if (candidate.inputActive) {
        this.hadInputActive = true;
        this.micDroppedSinceTs = null;
      } else if (this.hadInputActive && this.activeMeeting.source === 'google-meet') {
        // User was using mic in Meet and mic stream completely closed (e.g. clicked "Leave call"
        // while leaving the tab open and another tab is playing audio)
        if (this.micDroppedSinceTs === null) {
          this.micDroppedSinceTs = now;
        } else if (now - this.micDroppedSinceTs >= this.config.micDropEndMs) {
          const ended = this.activeMeeting;
          this.leftMeetKeys.add(ended.meetingKey);
          this.clearActive(ended, now);
          events.push({ type: 'meeting-ended', meeting: ended });
        }
      }
      return events;
    }

    // Candidate is either null or a completely different meeting
    if (candidate && candidate.meeting.meetingKey !== this.activeMeeting.meetingKey) {
      // Transition directly from old meeting to new meeting
      const ended = this.activeMeeting;
      this.clearActive(ended, now);
      events.push({ type: 'meeting-ended', meeting: ended });

      this.beginActive(candidate, now);
      events.push({ type: 'meeting-started', meeting: candidate.meeting });
      return events;
    }

    // No candidate currently detected — apply end grace period so brief reconnects don't split recordings
    if (this.missingSinceTs === null) {
      this.missingSinceTs = now;
    } else if (now - this.missingSinceTs >= this.config.endGraceMs) {
      const ended = this.activeMeeting;
      this.clearActive(ended, now);
      events.push({ type: 'meeting-ended', meeting: ended });
    }

    return events;
  }

  private beginActive(candidate: Candidate, now: number): void {
    const key = candidate.meeting.meetingKey;
    this.activeMeeting = candidate.meeting;
    this.hadInputActive = candidate.inputActive;
    this.hadAttributedInput = Boolean(candidate.attributedInput);
    this.activeFromWindowTitle = Boolean(candidate.fromWindowTitle);
    this.missingSinceTs = null;
    this.micDroppedSinceTs = null;
    this.slackPendingSinceTs = null;
    this.pendingMeets.clear();

    const suppressedUntil = this.suppressedKeys.get(key);
    if (suppressedUntil !== undefined) {
      if (suppressedUntil > now) this.suppressedKeys.set(key, Number.POSITIVE_INFINITY);
      else this.suppressedKeys.delete(key);
    }
  }

  private clearActive(ended: DetectedMeeting, now: number): void {
    this.activeMeeting = null;
    this.hadInputActive = false;
    this.hadAttributedInput = false;
    this.activeFromWindowTitle = false;
    this.missingSinceTs = null;
    this.micDroppedSinceTs = null;
    if (!this.suppressedKeys.has(ended.meetingKey)) return;
    if (ended.source === 'google-meet') {
      // A dropped call that reconnects shortly after Cancel should not prompt again
      this.suppressedKeys.set(ended.meetingKey, now + this.config.resuppressMs);
    } else {
      this.suppressedKeys.delete(ended.meetingKey);
    }
  }

  private findMeetSightings(
    snapshot: NativeSnapshot,
    browserTabs: BrowserMeetTab[]
  ): MeetSighting[] {
    // Our own recording also opens the mic, so once the browser's mic was seen, trust only that
    const unattributedMic =
      snapshot.anyInputRunning &&
      !snapshot.audioProcesses.some((p) => p.isRunningInput) &&
      !this.hadAttributedInput;

    const audioState = (procs: NativeAudioProcess[]) => {
      const attributedInput = procs.some((p) => p.isRunningInput);
      return {
        attributedInput,
        input: attributedInput || unattributedMic,
        output: procs.some((p) => p.isRunningOutput),
      };
    };

    const sightings: MeetSighting[] = browserTabs.map((tab) => ({
      key: `meet:${tab.meetingCode}`,
      code: tab.meetingCode,
      title: tab.title,
      url: tab.url,
      browser: tab.browser,
      front: tab.isActiveTab,
      fromWindowTitle: false,
      ...audioState(
        snapshot.audioProcesses.filter((p) =>
          matchesBrowserFamily(p.bundleId, p.appName, tab.bundleId)
        )
      ),
    }));

    // Window titles still work without Automation permission
    for (const win of snapshot.windows) {
      const code = extractMeetCodeFromTitle(win.title);
      if (!code || sightings.some((s) => s.code === code)) continue;
      sightings.push({
        key: `meet:${code}`,
        code,
        title: formatMeetTitle(win.title, code),
        browser: win.ownerName,
        front: true,
        fromWindowTitle: true,
        ...audioState(snapshot.audioProcesses.filter(isBrowserProcess)),
      });
    }

    return sightings.sort((a, b) => Number(b.front) - Number(a.front));
  }

  private isMeetReady(s: MeetSighting, now: number): boolean {
    if (s.input) this.leftMeetKeys.delete(s.key);
    if (s.input && (s.output || !s.attributedInput)) return true;

    const kind = s.input ? 'input' : 'output';
    const eligible =
      s.input || (s.output && s.front && !this.activeMeeting && !this.leftMeetKeys.has(s.key));
    if (!eligible) {
      this.pendingMeets.delete(s.key);
      return false;
    }
    let pending = this.pendingMeets.get(s.key);
    if (!pending || pending.kind !== kind) {
      pending = { kind, since: now };
      this.pendingMeets.set(s.key, pending);
    }
    // Mic without sound is usually the lobby; sound without mic is usually another tab
    const needed =
      kind === 'input' ? this.config.meetInputOnlyConfirmMs : this.config.meetOutputOnlyConfirmMs;
    return now - pending.since >= needed;
  }

  private findCandidate(
    snapshot: NativeSnapshot,
    browserTabs: BrowserMeetTab[],
    now: number
  ): Candidate | null {
    const active = this.activeMeeting;
    const slackProcs = snapshot.audioProcesses.filter(isSlackProcess);
    const slackInput = slackProcs.some((p) => p.isRunningInput);
    const slackOutput = slackProcs.some((p) => p.isRunningOutput);
    const slackTitle = extractSlackHuddleTitle(snapshot.windows);
    const slackCandidate = (): Candidate => ({
      inputActive: slackInput,
      meeting: {
        meetingKey:
          active?.source === 'slack-huddle'
            ? active.meetingKey
            : `slack-huddle:${++this.slackSessionCounter}`,
        source: 'slack-huddle',
        title: slackTitle ?? 'Slack Huddle',
        detectedAt: now,
      },
    });
    const meetCandidate = (s: MeetSighting): Candidate => ({
      inputActive: s.input,
      attributedInput: s.attributedInput,
      fromWindowTitle: s.fromWindowTitle,
      meeting: {
        meetingKey: s.key,
        source: 'google-meet',
        title: s.title,
        meetingCode: s.code,
        ...(s.url ? { meetingUrl: s.url } : {}),
        browser: s.browser,
        detectedAt: now,
      },
    });

    if (active?.source === 'slack-huddle' && slackInput) return slackCandidate();

    const sightings = this.findMeetSightings(snapshot, browserTabs);
    for (const key of this.pendingMeets.keys()) {
      if (!sightings.some((s) => s.key === key)) this.pendingMeets.delete(key);
    }

    const own = sightings.find((s) => s.key === active?.meetingKey && (s.input || s.output));
    const next = sightings.find((s) => s.key !== active?.meetingKey && this.isMeetReady(s, now));

    if (own) {
      // Another open Meet tab only takes over once this call's mic has closed
      const micClosed = this.micDroppedSinceTs !== null || this.missingSinceTs !== null;
      if (next && next.front && !own.front && next.input && micClosed) return meetCandidate(next);
      return meetCandidate(own);
    }
    if (next) return meetCandidate(next);

    // Without tab access the title disappears when the user switches tabs mid-call
    if (
      active?.source === 'google-meet' &&
      this.activeFromWindowTitle &&
      browserTabs.length === 0 &&
      snapshot.audioProcesses.some((p) => p.isRunningInput && isBrowserProcess(p))
    ) {
      return { meeting: active, inputActive: true, attributedInput: true };
    }

    if (!slackInput && !slackOutput) {
      this.slackPendingSinceTs = null;
      return null;
    }
    if (active?.source === 'slack-huddle') return slackCandidate();

    const clearlyHuddle = slackInput && (slackOutput || slackTitle !== null);
    if (active) return clearlyHuddle && this.missingSinceTs !== null ? slackCandidate() : null;
    if (clearlyHuddle) return slackCandidate();

    // Pings, voice clips and videos use only one direction and have no huddle window
    if (this.slackPendingSinceTs === null) this.slackPendingSinceTs = now;
    const needed =
      slackTitle !== null ? this.config.slackOutputOnlyConfirmMs : this.config.slackUnconfirmedMs;
    return now - this.slackPendingSinceTs >= needed ? slackCandidate() : null;
  }
}
