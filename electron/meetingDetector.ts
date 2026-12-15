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
}

export interface DetectorEvent {
  type: 'meeting-started' | 'meeting-ended' | 'meeting-updated';
  meeting: DetectedMeeting;
}

const DEFAULT_CONFIG: DetectorConfig = {
  endGraceMs: 6000,
  micDropEndMs: 9000,
  slackOutputOnlyConfirmMs: 2500,
};

function matchesBrowserFamily(bundleId: string, appName: string, targetBundleId: string): boolean {
  const b = bundleId.toLowerCase();
  const a = appName.toLowerCase();
  const t = targetBundleId.toLowerCase();

  if (b && (b === t || b.startsWith(t + '.'))) return true;
  if (t.includes('chrome') && (b.includes('chrome') || a.includes('chrome'))) return true;
  if (t.includes('brave') && (b.includes('brave') || a.includes('brave'))) return true;
  if (t.includes('safari') && (b.includes('safari') || b.includes('webkit') || a.includes('safari'))) return true;
  if (t.includes('thebrowser') && (b.includes('thebrowser') || a.includes('arc'))) return true;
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
    a.includes('chrome') ||
    a.includes('brave') ||
    a.includes('safari') ||
    a.includes('arc')
  );
}

function extractSlackHuddleTitle(windows: NativeWindowInfo[]): string {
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
  return 'Slack Huddle';
}

export class MeetingDetector {
  private readonly config: DetectorConfig;
  private activeMeeting: DetectedMeeting | null = null;
  private hadInputActive = false;
  private missingSinceTs: number | null = null;
  private micDroppedSinceTs: number | null = null;
  private slackOutputOnlySinceTs: number | null = null;
  private slackSessionCounter = 0;
  private suppressedKeys = new Set<string>();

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
    this.suppressedKeys.add(meetingKey);
  }

  public reset(): void {
    this.activeMeeting = null;
    this.hadInputActive = false;
    this.missingSinceTs = null;
    this.micDroppedSinceTs = null;
    this.slackOutputOnlySinceTs = null;
  }

  public evaluate(snapshot: NativeSnapshot, browserTabs: BrowserMeetTab[]): DetectorEvent[] {
    const events: DetectorEvent[] = [];
    const now = snapshot.ts;

    const candidate = this.findCandidate(snapshot, browserTabs, now);

    if (!this.activeMeeting) {
      if (candidate) {
        this.activeMeeting = candidate.meeting;
        this.hadInputActive = candidate.inputActive;
        this.missingSinceTs = null;
        this.micDroppedSinceTs = null;
        events.push({ type: 'meeting-started', meeting: this.activeMeeting });
      }
      return events;
    }

    // Already tracking an active meeting
    if (candidate && candidate.meeting.meetingKey === this.activeMeeting.meetingKey) {
      this.missingSinceTs = null;

      // Update title if a better one arrives (e.g. Meet tab finished loading title)
      if (
        candidate.meeting.title !== this.activeMeeting.title &&
        !candidate.meeting.title.startsWith('Google Meet (')
      ) {
        this.activeMeeting = { ...this.activeMeeting, title: candidate.meeting.title };
        events.push({ type: 'meeting-updated', meeting: this.activeMeeting });
      }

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
          this.clearActive(ended.meetingKey);
          events.push({ type: 'meeting-ended', meeting: ended });
        }
      }
      return events;
    }

    // Candidate is either null or a completely different meeting
    if (candidate && candidate.meeting.meetingKey !== this.activeMeeting.meetingKey) {
      // Transition directly from old meeting to new meeting
      const ended = this.activeMeeting;
      this.clearActive(ended.meetingKey);
      events.push({ type: 'meeting-ended', meeting: ended });

      this.activeMeeting = candidate.meeting;
      this.hadInputActive = candidate.inputActive;
      this.missingSinceTs = null;
      this.micDroppedSinceTs = null;
      events.push({ type: 'meeting-started', meeting: this.activeMeeting });
      return events;
    }

    // No candidate currently detected — apply end grace period so brief reconnects don't split recordings
    if (this.missingSinceTs === null) {
      this.missingSinceTs = now;
    } else if (now - this.missingSinceTs >= this.config.endGraceMs) {
      const ended = this.activeMeeting;
      this.clearActive(ended.meetingKey);
      events.push({ type: 'meeting-ended', meeting: ended });
    }

    return events;
  }

  private clearActive(endedKey: string): void {
    this.activeMeeting = null;
    this.hadInputActive = false;
    this.missingSinceTs = null;
    this.micDroppedSinceTs = null;
    this.suppressedKeys.delete(endedKey);
  }

  private findCandidate(
    snapshot: NativeSnapshot,
    browserTabs: BrowserMeetTab[],
    now: number
  ): { meeting: DetectedMeeting; inputActive: boolean } | null {
    const slackProcs = snapshot.audioProcesses.filter(isSlackProcess);
    const slackInput = slackProcs.some((p) => p.isRunningInput);
    const slackOutput = slackProcs.some((p) => p.isRunningOutput);
    const nonBrowserMicActive = snapshot.audioProcesses.some(
      (p) => p.isRunningInput && !isBrowserProcess(p)
    );
    const systemMicForMeet = snapshot.anyInputRunning && !nonBrowserMicActive;

    // 1. Check Google Meet via inspected browser tabs + CoreAudio activity
    // Sort active tabs first so if multiple Meet tabs exist, the active one wins
    const orderedTabs = [...browserTabs].sort(
      (a, b) => Number(b.isActiveTab) - Number(a.isActiveTab)
    );

    for (const tab of orderedTabs) {
      const browserAudio = snapshot.audioProcesses.filter((p) =>
        matchesBrowserFamily(p.bundleId, p.appName, tab.bundleId)
      );
      const browserInput = browserAudio.some((p) => p.isRunningInput);
      const browserOutput = browserAudio.some((p) => p.isRunningOutput);

      if (browserInput || browserOutput || systemMicForMeet) {
        return {
          inputActive: browserInput || systemMicForMeet,
          meeting: {
            meetingKey: `meet:${tab.meetingCode}`,
            source: 'google-meet',
            title: tab.title,
            meetingCode: tab.meetingCode,
            meetingUrl: tab.url,
            browser: tab.browser,
            detectedAt: now,
          },
        };
      }
    }

    // 2. Fallback Google Meet check via window titles (works even without Automation permission)
    for (const win of snapshot.windows) {
      const code = extractMeetCodeFromTitle(win.title);
      if (!code) continue;
      const browserAudio = snapshot.audioProcesses.filter(
        (p) =>
          (win.bundleId && matchesBrowserFamily(p.bundleId, p.appName, win.bundleId)) ||
          isBrowserProcess(p)
      );
      const browserInput = browserAudio.some((p) => p.isRunningInput);
      const browserOutput = browserAudio.some((p) => p.isRunningOutput);
      if (browserInput || browserOutput || systemMicForMeet) {
        return {
          inputActive: browserInput || systemMicForMeet,
          meeting: {
            meetingKey: `meet:${code}`,
            source: 'google-meet',
            title: formatMeetTitle(win.title, code),
            meetingCode: code,
            browser: win.ownerName,
            detectedAt: now,
          },
        };
      }
    }

    // 3. Check Slack Huddle via CoreAudio Slack processes
    if (slackInput) {
      this.slackOutputOnlySinceTs = null;
      const key =
        this.activeMeeting?.source === 'slack-huddle'
          ? this.activeMeeting.meetingKey
          : `slack-huddle:${++this.slackSessionCounter}`;
      return {
        inputActive: true,
        meeting: {
          meetingKey: key,
          source: 'slack-huddle',
          title: extractSlackHuddleTitle(snapshot.windows),
          detectedAt: now,
        },
      };
    }

    if (slackOutput) {
      // Require sustained output so brief Slack notification pings never false-trigger
      if (this.slackOutputOnlySinceTs === null) {
        this.slackOutputOnlySinceTs = now;
      }
      if (now - this.slackOutputOnlySinceTs >= this.config.slackOutputOnlyConfirmMs) {
        const key =
          this.activeMeeting?.source === 'slack-huddle'
            ? this.activeMeeting.meetingKey
            : `slack-huddle:${++this.slackSessionCounter}`;
        return {
          inputActive: false,
          meeting: {
            meetingKey: key,
            source: 'slack-huddle',
            title: extractSlackHuddleTitle(snapshot.windows),
            detectedAt: now,
          },
        };
      }
    } else {
      this.slackOutputOnlySinceTs = null;
    }

    return null;
  }
}
