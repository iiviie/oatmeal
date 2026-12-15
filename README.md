# Oatmeal

A calm, local-first macOS Electron meeting recorder inspired by Granola — built to capture the **entire audio** of every meeting automatically in pure dual-stem form (remote call audio + your microphone) with zero browser extension required.

## What Phase 1 Does

- **Automatic Google Meet & Slack Huddle Detection (No Chrome Extension):**
  - Uses a native Swift macOS helper (`native/oatmeal-helper.swift`) subscribing to CoreAudio process audio events (`kAudioHardwarePropertyProcessObjectList`, `IsRunningInput`, `IsRunningOutput`), macOS window titles, and browser tab inspection across **Google Chrome, Brave Browser, Safari, Arc, and Microsoft Edge**.
  - Detects when a Google Meet call or Slack Huddle starts and automatically detects when it ends.
- **5-Second Cancellable Top-Right Alert:**
  - Displays a floating, non-focus-stealing translucent alert in the top-right corner with a circular 5-second countdown.
  - Click **Cancel** to skip recording (suppressed for the rest of that call), **Start now** to begin immediately, or let it auto-start and hand off quietly to the macOS menu bar tray.
- **Full Dual-Stem Audio Recording (No Virtual Audio Driver Needed):**
  - Captures **System Audio** (`system.wav`, 48kHz stereo PCM) via macOS 14.2+ **CoreAudio Process Tap** (`AudioHardwareCreateProcessTap`) — no BlackHole required.
  - Simultaneously captures **Microphone** (`mic.wav`, 48kHz PCM) via `AVAudioEngine`.
  - Produces a balanced soft-clipped full meeting mix (`mixed.wav`) and precomputed multi-stem waveform peaks (`peaks.json`) saved locally in `~/Oatmeal/`.
- **Minimal Dashboard & Waveform Audio Player:**
  - Clean warm paper/linen macOS interface with Today / Yesterday / Earlier grouping, inline title editing, scrubbed waveform playback, speed control (`1×`–`2×`), `-15s`/`+15s` seek, and an **All / System / Mic** track switcher so you can listen back to the full meeting or isolate either side.

## Requirements

- **macOS 14.2+** (Apple Silicon or Intel; built and tested on macOS 15 Sequoia)
- **Swift toolchain** (`xcode-select --install` if `swiftc` is not installed)
- **Node.js 20+**

## Getting Started

```bash
npm install
bash scripts/ensure-electron.sh   # ensures Electron binary is extracted cleanly on Node 24/26+
npm run dev
```

Or build and run the production bundle:

```bash
npm run start
```

### Testing the 5-Second Auto-Record Alert

You can test the top-right countdown flow immediately without joining a call:
- Click the bottom-left watcher status bar → **Test Meet alert** or **Test Huddle alert**
- Or use **Meeting → Test Google Meet 5s Alert (`⌘⇧M`)** / **Test Slack Huddle 5s Alert (`⌘⇧H`)** in the menu bar.

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Space` / `K` | Play / Pause |
| `←` / `→` | Seek `-5s` / `+5s` |
| `J` / `L` | Seek `-15s` / `+15s` |
| `1` / `2` / `3` | Switch audio track (`All` / `System` / `Mic`) |
| `↑` / `↓` | Select previous / next meeting |
| `⌘R` | Start / Stop manual recording |
| `⌘,` | Open Detection & Permissions popover |
| `⌘⇧F` | Reveal audio stems in Finder |
| `⌘⌫` | Delete selected recording (moves to Trash) |

## Project Structure

```text
native/oatmeal-helper.swift    # Native macOS CoreAudio Process Tap recorder & audio/window watcher
electron/
  main.ts                      # App lifecycle, tray, top-right alert window, media Range protocol
  meetingDetector.ts           # Deterministic Google Meet & Slack Huddle start/end state machine
  browserInspector.ts          # Extension-free browser Meet tab URL/title reader (with window fallback)
  recorder.ts                  # Subprocess controller & live RMS level stream
  storage.ts                   # Local ~/Oatmeal/ recording manifest & file storage
src/                           # Minimal React dashboard & top-right countdown alert UI
tests/                         # Vitest suite for detector state machine & local storage
```

## Next Phase (Planned)

- Local & cloud full-session transcription using the saved `system.wav` ("Call") and `mic.wav` ("You") stems for speaker-separated transcripts and meeting notes.
