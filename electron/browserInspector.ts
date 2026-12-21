import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export interface BrowserMeetTab {
  browser: string;
  bundleId: string;
  url: string;
  meetingCode: string;
  title: string;
  isActiveTab: boolean;
}

export interface BrowserInspectResult {
  tabs: BrowserMeetTab[];
  automationDenied: boolean;
  automationChecked: boolean;
  errors: string[];
}

interface SupportedBrowser {
  name: string;
  bundleId: string;
  kind: 'chromium' | 'safari';
}

const SUPPORTED_BROWSERS: SupportedBrowser[] = [
  { name: 'Google Chrome', bundleId: 'com.google.Chrome', kind: 'chromium' },
  { name: 'Brave Browser', bundleId: 'com.brave.Browser', kind: 'chromium' },
  { name: 'Arc', bundleId: 'company.thebrowser.Browser', kind: 'chromium' },
  { name: 'Microsoft Edge', bundleId: 'com.microsoft.edgemac', kind: 'chromium' },
  { name: 'Safari', bundleId: 'com.apple.Safari', kind: 'safari' },
];

// Matches active Google Meet room URLs (3-4-3 code, optional /_meet/ prefix, query/hash allowed)
const MEET_URL_REGEX =
  /^https?:\/\/meet\.google\.com\/(?:_meet\/)?([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[/?#]|$)/i;

export function extractMeetCodeFromUrl(url: string): string | null {
  const match = url.trim().match(MEET_URL_REGEX);
  return match ? match[1].toLowerCase() : null;
}

export function extractMeetCodeFromTitle(title: string): string | null {
  const match = title.match(/\b([a-z]{3}-[a-z]{4}-[a-z]{3})\b/i);
  if (!match) return null;
  if (!/meet/i.test(title)) return null;
  return match[1].toLowerCase();
}

export function formatMeetTitle(rawTitle: string, meetingCode?: string): string {
  const cleaned = rawTitle
    .replace(/\s*[-–—]\s*Google Chrome.*$/i, '')
    .replace(/\s*[-–—]\s*Microsoft.?\s?Edge.*$/i, '')
    .replace(/\s*[-–—]\s*Brave(?: Browser.*)?$/i, '')
    .replace(/\s*[-–—]\s*(?:Safari|Arc|Mozilla Firefox)$/i, '')
    .replace(/^Meet\s*[-–—]\s*/i, '')
    .replace(/\s*[-–—]\s*Google Meet$/i, '')
    .trim();

  if (!cleaned || /^(google )?meet$/i.test(cleaned) || (meetingCode && cleaned.toLowerCase() === meetingCode.toLowerCase())) {
    return meetingCode ? `Google Meet (${meetingCode})` : 'Google Meet';
  }
  return cleaned;
}

/**
 * Fast batch Chromium AppleScript:
 * - Targets by bundle ID (`application id "..."`) so it still works when Chrome runs from a code_sign_clone update.
 * - Fetches URLs & titles in batch per window (10-50x faster when 50+ tabs are open).
 * - Wraps each window in `try ... end try` so PiP / overlay / non-tabbed windows never abort inspection.
 */
function buildChromiumScript(bundleId: string): string {
  return `
set outLines to {}
if application id "${bundleId}" is not running then return ""
tell application id "${bundleId}"
  repeat with w in windows
    try
      set activeIdx to active tab index of w
      set uList to URL of every tab of w
      set tList to title of every tab of w
      set tabCount to count of uList
      repeat with i from 1 to tabCount
        set u to (item i of uList) as text
        if u contains "meet.google.com/" then
          set ttl to ""
          try
            set ttl to (item i of tList) as text
          end try
          set isAct to (i is activeIdx)
          set end of outLines to u & "|||" & ttl & "|||" & (isAct as text)
        end if
      end repeat
    end try
  end repeat
end tell
set AppleScript's text item delimiters to linefeed
return outLines as text
`.trim();
}

function buildSafariScript(): string {
  return `
set outLines to {}
if application id "com.apple.Safari" is not running then return ""
tell application id "com.apple.Safari"
  repeat with w in windows
    try
      set curUrl to ""
      try
        set curUrl to URL of current tab of w
      end try
      set uList to URL of every tab of w
      set tList to name of every tab of w
      set tabCount to count of uList
      repeat with i from 1 to tabCount
        set u to (item i of uList) as text
        if u contains "meet.google.com/" then
          set ttl to ""
          try
            set ttl to (item i of tList) as text
          end try
          set isAct to (u is curUrl)
          set end of outLines to u & "|||" & ttl & "|||" & (isAct as text)
        end if
      end repeat
    end try
  end repeat
end tell
set AppleScript's text item delimiters to linefeed
return outLines as text
`.trim();
}

// Track per-browser Automation denial (-1743) so we don't spam macOS prompts
const deniedBrowsers = new Map<string, number>();
const DENIED_RETRY_MS = 30000;

// A busy browser can miss one check; its last known tabs stay valid for a short while
const lastGoodTabs = new Map<string, { ts: number; tabs: BrowserMeetTab[] }>();
const STALE_TABS_MS = 30000;

export function resetBrowserDenials(): void {
  deniedBrowsers.clear();
}

export async function inspectBrowsersForMeet(
  runningBundleIds: string[],
  forceRetryDenied = false
): Promise<BrowserInspectResult> {
  const runningLower = runningBundleIds.map((b) => b.toLowerCase());
  const tabs: BrowserMeetTab[] = [];
  const errors: string[] = [];
  let automationDenied = false;
  let automationChecked = false;

  const activeBrowsers = SUPPORTED_BROWSERS.filter((b) => {
    const target = b.bundleId.toLowerCase();
    return runningLower.some((r) => r === target || r.startsWith(target + '.'));
  });

  await Promise.all(
    activeBrowsers.map(async (browser) => {
      const deniedAt = deniedBrowsers.get(browser.bundleId);
      if (!forceRetryDenied && deniedAt !== undefined && Date.now() - deniedAt < DENIED_RETRY_MS) {
        automationDenied = true;
        return;
      }

      const script =
        browser.kind === 'safari'
          ? buildSafariScript()
          : buildChromiumScript(browser.bundleId);

      try {
        const { stdout } = await execFileAsync('osascript', ['-e', script], {
          timeout: 4000,
        });
        automationChecked = true;
        deniedBrowsers.delete(browser.bundleId);

        const lines = stdout
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);

        const found: BrowserMeetTab[] = [];
        for (const line of lines) {
          const parts = line.split('|||');
          const url = parts[0];
          const isActStr = parts.length > 2 ? parts[parts.length - 1] : 'false';
          const title = parts.slice(1, Math.max(2, parts.length - 1)).join('|||');
          const code = extractMeetCodeFromUrl(url);
          if (!code) continue;
          found.push({
            browser: browser.name,
            bundleId: browser.bundleId,
            url,
            meetingCode: code,
            title: formatMeetTitle(title, code),
            isActiveTab: isActStr === 'true',
          });
        }
        lastGoodTabs.set(browser.bundleId, { ts: Date.now(), tabs: found });
        tabs.push(...found);
      } catch (err: unknown) {
        // err.message starts with the whole script, so the reason is only in stderr
        const e = err as { stderr?: string; killed?: boolean };
        const msg =
          e?.stderr?.trim() ||
          (e?.killed ? 'timed out' : err instanceof Error ? err.message : String(err));
        errors.push(`${browser.name}: ${msg.slice(0, 160)}`);
        if (msg.includes('-1743') || /not authorized/i.test(msg)) {
          deniedBrowsers.set(browser.bundleId, Date.now());
          lastGoodTabs.delete(browser.bundleId);
          automationDenied = true;
        } else {
          const last = lastGoodTabs.get(browser.bundleId);
          if (last && Date.now() - last.ts < STALE_TABS_MS) tabs.push(...last.tabs);
        }
      }
    })
  );

  return { tabs, automationDenied, automationChecked, errors };
}
