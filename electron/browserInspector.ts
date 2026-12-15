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

// Matches Google Meet active call URLs like https://meet.google.com/abc-defg-hij
const MEET_URL_REGEX = /^https?:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[/?#]|$)/i;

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
    .replace(/\s*[-–—]\s*Brave.*$/i, '')
    .replace(/\s*[-–—]\s*Safari.*$/i, '')
    .replace(/\s*[-–—]\s*Arc.*$/i, '')
    .replace(/^Meet\s*[-–—]\s*/i, '')
    .replace(/\s*[-–—]\s*Google Meet$/i, '')
    .trim();

  if (!cleaned || (meetingCode && cleaned.toLowerCase() === meetingCode.toLowerCase())) {
    return meetingCode ? `Google Meet (${meetingCode})` : 'Google Meet';
  }
  return cleaned;
}

function buildChromiumScript(appName: string): string {
  return `
set outLines to {}
tell application "${appName}"
  repeat with w in windows
    set activeIdx to active tab index of w
    set tIdx to 0
    repeat with t in tabs of w
      set tIdx to tIdx + 1
      set u to URL of t
      if u contains "meet.google.com/" then
        set ttl to title of t
        set isAct to (tIdx is activeIdx)
        set end of outLines to u & "|||" & ttl & "|||" & (isAct as text)
      end if
    end repeat
  end repeat
end tell
set AppleScript's text item delimiters to linefeed
return outLines as text
`.trim();
}

function buildSafariScript(): string {
  return `
set outLines to {}
tell application "Safari"
  repeat with w in windows
    set curTab to current tab of w
    repeat with t in tabs of w
      set u to URL of t
      if u contains "meet.google.com/" then
        set ttl to name of t
        set isAct to (t is curTab)
        set end of outLines to u & "|||" & ttl & "|||" & (isAct as text)
      end if
    end repeat
  end repeat
end tell
set AppleScript's text item delimiters to linefeed
return outLines as text
`.trim();
}

// Track per-browser denial so we don't repeatedly hammer osascript every 2s if user denied it
const deniedBrowsers = new Set<string>();

export function resetBrowserDenials(): void {
  deniedBrowsers.clear();
}

export async function inspectBrowsersForMeet(
  runningBundleIds: string[],
  forceRetryDenied = false
): Promise<BrowserInspectResult> {
  const runningSet = new Set(runningBundleIds.map((b) => b.toLowerCase()));
  const tabs: BrowserMeetTab[] = [];
  let automationDenied = false;
  let automationChecked = false;

  const activeBrowsers = SUPPORTED_BROWSERS.filter((b) =>
    runningSet.has(b.bundleId.toLowerCase())
  );

  await Promise.all(
    activeBrowsers.map(async (browser) => {
      if (!forceRetryDenied && deniedBrowsers.has(browser.bundleId)) {
        automationDenied = true;
        return;
      }

      const script =
        browser.kind === 'safari' ? buildSafariScript() : buildChromiumScript(browser.name);

      try {
        const { stdout } = await execFileAsync('osascript', ['-e', script], {
          timeout: 1800,
        });
        automationChecked = true;
        deniedBrowsers.delete(browser.bundleId);

        const lines = stdout
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);

        for (const line of lines) {
          const [url = '', title = '', isActStr = 'false'] = line.split('|||');
          const code = extractMeetCodeFromUrl(url);
          if (!code) continue;
          tabs.push({
            browser: browser.name,
            bundleId: browser.bundleId,
            url,
            meetingCode: code,
            title: formatMeetTitle(title, code),
            isActiveTab: isActStr === 'true',
          });
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('-1743') || /not authorized/i.test(msg)) {
          deniedBrowsers.add(browser.bundleId);
          automationDenied = true;
        }
      }
    })
  );

  return { tabs, automationDenied, automationChecked };
}
