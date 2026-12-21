# Oatmeal

A calm, local-first macOS meeting recorder & transcriber inspired by Granola — built to capture the **entire audio** of every meeting automatically in pure dual-stem form (remote call audio + your microphone), attribute speakers (**You** vs **Them**), and transcribe natural **Hindi + English (Hinglish)** conversations.

## Features

- **Native macOS App (Launchable from Raycast & Spotlight):**
  - Packages directly into `/Applications/Oatmeal.app` with a custom macOS icon and privacy declarations (`npm run install:app`).
  - Runs as a quiet **background menu bar daemon** (like Granola): closing the dashboard window (`⌘W` or red close button) hides the window while Oatmeal stays alive in the menu bar watching for meetings. Optional **Launch at login** starts it automatically when your Mac boots.
- **Automatic Google Meet & Slack Huddle Detection (No Chrome Extension):**
  - Uses a native Swift macOS helper (`native/oatmeal-helper.swift`) subscribing to CoreAudio process audio events (`kAudioHardwarePropertyProcessObjectList`, `IsRunningInput`, `IsRunningOutput`), macOS window titles, and browser tab inspection across **Google Chrome, Brave Browser, Safari, Arc, and Microsoft Edge**.
  - Shows a non-focus-stealing **5-second cancellable top-right alert** before starting and stops automatically when the meeting ends.
- **Full Dual-Stem Audio Recording (No Virtual Audio Driver Needed):**
  - Captures **System Audio** (`system.wav`, 48 kHz stereo PCM) via macOS 14.2+ **CoreAudio Process Tap** (`AudioHardwareCreateProcessTap`).
  - Simultaneously captures **Microphone** (`mic.wav`, 48 kHz PCM) via `AVAudioEngine`.
  - Produces a balanced full-meeting mix (`mixed.wav`) and multi-stem waveform peaks (`peaks.json`) in `~/Documents/Oatmeal/`.
- **Speaker Recognition (`You` vs `Them`) & Hinglish Transcription:**
  - Transcribes `mic.wav` as **You** and `system.wav` as **Them**, filters out speaker-to-mic bleed duplicates when not using headphones, and merges into a clickable, audio-synced transcript.
  - **Rumble-2-Flash (MLX, default):** 0.5B Apache 2.0 model running natively on Apple Silicon Metal GPU (`~25–34×` realtime, ~624 MB RAM) with pause-based speech-turn chunking for accurate clickable timestamps and strong Hindi + English (`Hinglish`) code-switching.
  - **Whisper Large v3 Turbo (`whisper.cpp`):** Local Metal GPU fallback selectable anytime in Settings.
  - **Sarvam AI (`saaras:v4`, `codemix` mode):** Optional cloud provider in Settings purpose-built for Indian Hinglish code-switching.

## Requirements

- **macOS 14.2+** (Apple Silicon recommended; tested on Apple M1 Pro / macOS 15 Sequoia)
- **Homebrew tools:** `brew install ffmpeg uv` (`uv` sets up the default Rumble model), plus `brew install whisper-cpp` if you want the Whisper fallback
- **Swift toolchain** (`xcode-select --install`) and **Node.js 20+**

## Build & Install to `/Applications/Oatmeal.app`

```bash
npm install
npm run install:app
```

The first transcription sets up the Rumble Python runtime and downloads the model, so it needs a network connection. To set up the runtime ahead of time, run `npm run setup:rumble`.

`install:app` quits a running Oatmeal before replacing it, and refuses to run while Oatmeal is recording or transcribing. It signs with your Apple Development or Developer ID certificate if you have one (or `OATMEAL_SIGN_IDENTITY`). Without one it signs ad-hoc, and macOS may ask for the permissions again after each rebuild.

Then open **Raycast** or **Spotlight** and type **Oatmeal** to launch it.

For local development with hot reload:

```bash
npm run dev
```

### Meeting Notes (Optional)

After transcription, Oatmeal can write Markdown notes with a tool you choose in **Settings → Notes**:

- **Codex** or **Claude**: uses the `codex` or `claude` command-line tool, which must already be installed and signed in. The transcript is sent to that tool's provider.
- **Webhook**: sends the transcript to your URL, which can reply with `{"markdown": "..."}`.

Notes are generated automatically by default, using Codex. Turn off automatic notes in the same tab to keep transcripts on your Mac. Clear the webhook URL too: if one is set, it is sent every new transcript even when another tool writes the notes or automatic notes are off.

### Testing the 5-Second Auto-Record Alert

You can preview the top-right countdown flow anytime without joining a call: use **Meeting → Test Google Meet 5s Alert (`⌘⇧M`)** / **Test Slack Huddle 5s Alert (`⌘⇧H`)**.

## Background Daemon Behavior

- **Closing the window (`⌘W` / red `×`):** Hides the dashboard window and keeps Oatmeal running quietly in the macOS menu bar listening for Google Meet and Slack Huddles. Relaunching via Raycast/Spotlight or clicking the menu bar icon brings the dashboard straight back.
- **Quitting (`⌘Q` / Tray → Quit Oatmeal):** Completely stops the background watcher and exits Oatmeal.
- **Launch at login:** Toggleable in **Settings → General** so Oatmeal starts quietly in the menu bar whenever you log into your Mac.

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Space` / `K` | Play / Pause |
| `←` / `→` | Seek `-5s` / `+5s` |
| `J` / `L` | Seek `-15s` / `+15s` |
| `1` / `2` / `3` | Switch audio track (`All` / `System` / `Mic`) |
| `↑` / `↓` | Select previous / next meeting |
| `⌘R` | Start / Stop manual recording |
| `⌘,` | Open Settings |
| `⌘⇧F` | Reveal audio stems in Finder |
| `⌘⌫` | Delete selected recording (moves to Trash) |
