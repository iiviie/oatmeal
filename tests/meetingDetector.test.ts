import { describe, expect, it } from 'vitest';
import {
  extractMeetCodeFromTitle,
  extractMeetCodeFromUrl,
  formatMeetTitle,
} from '../electron/browserInspector';
import { MeetingDetector, NativeSnapshot } from '../electron/meetingDetector';

function baseSnapshot(ts: number, overrides?: Partial<NativeSnapshot>): NativeSnapshot {
  return {
    ts,
    anyInputRunning: false,
    defaultInputDevice: 'MacBook Pro Microphone',
    audioProcesses: [],
    windows: [],
    runningMeetingApps: [],
    ...overrides,
  };
}

describe('browserInspector parsers', () => {
  it('extracts valid 3-4-3 Google Meet codes and ignores landing pages', () => {
    expect(extractMeetCodeFromUrl('https://meet.google.com/abc-defg-hij')).toBe('abc-defg-hij');
    expect(extractMeetCodeFromUrl('https://meet.google.com/_meet/abc-defg-hij?authuser=1')).toBe(
      'abc-defg-hij'
    );
    expect(extractMeetCodeFromUrl('https://meet.google.com/abc-defg-hij?authuser=1')).toBe(
      'abc-defg-hij'
    );
    expect(extractMeetCodeFromUrl('https://meet.google.com/landing')).toBeNull();
    expect(extractMeetCodeFromUrl('https://meet.google.com/')).toBeNull();
    expect(extractMeetCodeFromUrl('https://meet.google.com/new')).toBeNull();
  });

  it('extracts Meet code from window titles when Automation is unavailable', () => {
    expect(extractMeetCodeFromTitle('Meet - xyz-abcd-efg - Google Chrome')).toBe('xyz-abcd-efg');
    expect(extractMeetCodeFromTitle('Meet – qwe-rtyu-iop')).toBe('qwe-rtyu-iop');
    expect(extractMeetCodeFromTitle('Random doc xyz-abcd-efg')).toBeNull();
  });

  it('formats clean meeting titles', () => {
    expect(formatMeetTitle('Meet - abc-defg-hij - Google Chrome', 'abc-defg-hij')).toBe(
      'Google Meet (abc-defg-hij)'
    );
    expect(formatMeetTitle('Weekly Sync - Google Meet', 'abc-defg-hij')).toBe('Weekly Sync');
  });
});

describe('MeetingDetector', () => {
  it('detects Google Meet start when tab + browser audio are active and ends after grace period', () => {
    const detector = new MeetingDetector({ endGraceMs: 5000, micDropEndMs: 8000 });
    const tabs = [
      {
        browser: 'Google Chrome',
        bundleId: 'com.google.Chrome',
        url: 'https://meet.google.com/abc-defg-hij',
        meetingCode: 'abc-defg-hij',
        title: 'Design Review',
        isActiveTab: true,
      },
    ];

    // Idle Meet tab without audio should NOT trigger
    expect(detector.evaluate(baseSnapshot(1000), tabs)).toEqual([]);

    // Audio input starts on Chrome -> triggers Google Meet
    const started = detector.evaluate(
      baseSnapshot(2000, {
        audioProcesses: [
          {
            pid: 123,
            bundleId: 'com.google.Chrome.helper',
            appName: 'Google Chrome',
            isRunningInput: true,
            isRunningOutput: true,
          },
        ],
      }),
      tabs
    );
    expect(started).toHaveLength(1);
    expect(started[0].type).toBe('meeting-started');
    expect(started[0].meeting.source).toBe('google-meet');
    expect(started[0].meeting.meetingKey).toBe('meet:abc-defg-hij');

    // Tab closes -> still within grace period at +3s
    expect(detector.evaluate(baseSnapshot(5000), [])).toEqual([]);
    expect(detector.evaluate(baseSnapshot(8000), [])).toEqual([]);

    // Grace period exceeded -> meeting ends cleanly
    const ended = detector.evaluate(baseSnapshot(10100), []);
    expect(ended).toHaveLength(1);
    expect(ended[0].type).toBe('meeting-ended');
    expect(ended[0].meeting.meetingKey).toBe('meet:abc-defg-hij');
  });

  it('ends Google Meet when mic drops after hangup even if another browser tab plays audio', () => {
    const detector = new MeetingDetector({ endGraceMs: 5000, micDropEndMs: 8000 });
    const tabs = [
      {
        browser: 'Brave Browser',
        bundleId: 'com.brave.Browser',
        url: 'https://meet.google.com/aaa-bbbb-ccc',
        meetingCode: 'aaa-bbbb-ccc',
        title: 'Standup',
        isActiveTab: true,
      },
    ];

    detector.evaluate(
      baseSnapshot(1000, {
        audioProcesses: [
          {
            pid: 42,
            bundleId: 'com.brave.Browser.helper',
            appName: 'Brave Browser',
            isRunningInput: true,
            isRunningOutput: true,
          },
        ],
      }),
      tabs
    );

    // User clicks Leave Call -> mic drops, but YouTube is playing in another Brave tab
    const stillOutput = baseSnapshot(3000, {
      audioProcesses: [
        {
          pid: 42,
          bundleId: 'com.brave.Browser.helper',
          appName: 'Brave Browser',
          isRunningInput: false,
          isRunningOutput: true,
        },
      ],
    });
    expect(detector.evaluate(stillOutput, tabs)).toEqual([]);

    // After micDropEndMs (8000ms), Meet is treated as ended
    const ended = detector.evaluate({ ...stillOutput, ts: 11500 }, tabs);
    expect(ended).toHaveLength(1);
    expect(ended[0].type).toBe('meeting-ended');
  });

  it('detects Google Meet via window-title fallback when Automation tabs are empty', () => {
    const detector = new MeetingDetector();
    const events = detector.evaluate(
      baseSnapshot(1000, {
        audioProcesses: [
          {
            pid: 55,
            bundleId: 'com.google.Chrome',
            appName: 'Google Chrome',
            isRunningInput: true,
            isRunningOutput: false,
          },
        ],
        windows: [
          {
            ownerName: 'Google Chrome',
            ownerPid: 55,
            bundleId: 'com.google.Chrome',
            title: 'Meet - kkk-llll-mmm - Google Chrome',
            layer: 0,
          },
        ],
      }),
      []
    );

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('meeting-started');
    expect(events[0].meeting.meetingCode).toBe('kkk-llll-mmm');
  });

  it('ignores brief Slack notification pings and detects real Slack Huddles', () => {
    const detector = new MeetingDetector({
      endGraceMs: 5000,
      slackOutputOnlyConfirmMs: 2500,
    });

    // 1. Brief 500ms Slack notification output ping -> must NOT trigger
    const ping = baseSnapshot(1000, {
      audioProcesses: [
        {
          pid: 99,
          bundleId: 'com.tinyspeck.slackmacgap.helper',
          appName: 'Slack',
          isRunningInput: false,
          isRunningOutput: true,
        },
      ],
    });
    expect(detector.evaluate(ping, [])).toEqual([]);
    expect(detector.evaluate(baseSnapshot(1800), [])).toEqual([]);

    // 2. Real Slack Huddle with microphone active -> triggers immediately with Huddle title
    const huddle = detector.evaluate(
      baseSnapshot(5000, {
        audioProcesses: [
          {
            pid: 99,
            bundleId: 'com.tinyspeck.slackmacgap.helper',
            appName: 'Slack',
            isRunningInput: true,
            isRunningOutput: true,
          },
        ],
        windows: [
          {
            ownerName: 'Slack',
            ownerPid: 98,
            bundleId: 'com.tinyspeck.slackmacgap',
            title: 'Huddle in #engineering - Slack',
            layer: 0,
          },
        ],
      }),
      []
    );
    expect(huddle).toHaveLength(1);
    expect(huddle[0].type).toBe('meeting-started');
    expect(huddle[0].meeting.source).toBe('slack-huddle');
    expect(huddle[0].meeting.title).toBe('Huddle in #engineering');

    // Suppressing on Cancel prevents re-trigger until huddle ends
    detector.suppress(huddle[0].meeting.meetingKey);
    expect(detector.isSuppressed(huddle[0].meeting.meetingKey)).toBe(true);

    // Huddle ends after grace period and clears suppression
    detector.evaluate(baseSnapshot(10000), []);
    const ended = detector.evaluate(baseSnapshot(15500), []);
    expect(ended).toHaveLength(1);
    expect(ended[0].type).toBe('meeting-ended');
    expect(detector.isSuppressed(huddle[0].meeting.meetingKey)).toBe(false);
  });

  it('uses anyInputRunning fallback for Meet when browser audio helper is unattributed, but ignores unrelated app mics', () => {
    const detector = new MeetingDetector();
    const tabs = [
      {
        browser: 'Google Chrome',
        bundleId: 'com.google.Chrome',
        url: 'https://meet.google.com/def-ghij-klm',
        meetingCode: 'def-ghij-klm',
        title: 'Product Sync',
        isActiveTab: true,
      },
    ];

    // Another unrelated app (e.g. Claude) using mic -> should NOT false-trigger idle Meet tab
    const unrelated = detector.evaluate(
      baseSnapshot(1000, {
        anyInputRunning: true,
        audioProcesses: [
          {
            pid: 900,
            bundleId: 'com.anthropic.claudefordesktop.helper',
            appName: 'Claude',
            isRunningInput: true,
            isRunningOutput: false,
          },
        ],
      }),
      tabs
    );
    expect(unrelated).toEqual([]);

    // Unattributed system mic active with Meet tab open -> triggers Meet
    const matched = detector.evaluate(
      baseSnapshot(2000, {
        anyInputRunning: true,
        audioProcesses: [],
      }),
      tabs
    );
    expect(matched).toHaveLength(1);
    expect(matched[0].type).toBe('meeting-started');
    expect(matched[0].meeting.meetingCode).toBe('def-ghij-klm');
  });
});
