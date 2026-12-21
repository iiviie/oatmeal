# Oatmeal

A calm, local-first macOS meeting recorder & transcriber inspired by Granola — built to capture the **entire audio** of every meeting automatically in pure dual-stem form (remote call audio + your microphone), attribute speakers (**You** vs **Them**), and transcribe natural **Hindi + English (Hinglish)** conversations.

## Download and Open

You need an Apple Silicon Mac (M1 or later) with macOS 14.2 or later. Nothing else has to be installed first.

1. Download `Oatmeal-<version>-arm64.dmg` from the [latest release](https://github.com/iiviie/oatmeal/releases/latest). If that page is empty, no build has been published yet; [build from source](#build-from-source) instead.
2. Open the DMG and drag **Oatmeal** to **Applications**.
3. Open Oatmeal from Applications.

**If macOS says it could not verify Oatmeal**, that build was not notarized by Apple. To open it anyway:

1. Click **Done** (not **Move to Trash**).
2. Open **System Settings → Privacy & Security** and scroll down to **Security**.
3. Next to the message about Oatmeal, click **Open Anyway**, then confirm.

You do this once per downloaded version. After updating a build that was not notarized, macOS may also ask for the microphone, system audio and browser permissions again.

To check the download, put the `.sha256` file next to the DMG and run `shasum -a 256 -c Oatmeal-*.dmg.sha256` in that folder.

The first time, Oatmeal downloads its speech tools and model, so stay online until that finishes. With the default settings, recording and transcription then happen on your Mac. Meeting notes are optional; see [Meeting Notes](#meeting-notes-optional).

## Features

- **Native macOS App (Launchable from Raycast & Spotlight):**
  - Runs as a quiet **background menu bar daemon** (like Granola): closing the dashboard window (`⌘W` or red close button) hides the window while Oatmeal stays alive in the menu bar watching for meetings. Optional **Launch at login** starts it automatically when your Mac boots.
- **Automatic Google Meet & Slack Huddle Detection (No Chrome Extension):**
  - Uses a native Swift macOS helper (`native/oatmeal-helper.swift`) subscribing to CoreAudio process audio events (`kAudioHardwarePropertyProcessObjectList`, `IsRunningInput`, `IsRunningOutput`), macOS window titles, and browser tab inspection across **Google Chrome, Brave Browser, Safari, Arc, and Microsoft Edge**.
  - Shows a non-focus-stealing **5-second cancellable top-right alert** before starting and stops automatically when the meeting ends.
- **In-person meetings:** Choose **Record → In person** and Oatmeal records the room with the Mac's mic, tells up to eight people apart by voice, and labels them Person 1, Person 2 and so on. Click a label to give that person a name. This runs on your Mac and needs Apple Silicon; the first use downloads a 199 MB model ([Nemotron 3 Diarization](https://huggingface.co/nvidia/Nemotron-3-Diarization)).
- **Full Dual-Stem Audio Recording (No Virtual Audio Driver Needed):**
  - Captures **System Audio** (`system.wav`, 48 kHz stereo PCM) via macOS 14.2+ **CoreAudio Process Tap** (`AudioHardwareCreateProcessTap`).
  - Simultaneously captures **Microphone** (`mic.wav`, 48 kHz PCM) via `AVAudioEngine`.
  - Produces a balanced full-meeting mix (`mixed.wav`) and multi-stem waveform peaks (`peaks.json`) in `~/Documents/Oatmeal/`.
- **Speaker Recognition (`You` vs `Them`) & Hinglish Transcription:**
  - Transcribes `mic.wav` as **You** and `system.wav` as **Them**, filters out speaker-to-mic bleed duplicates when not using headphones, and merges into a clickable, audio-synced transcript.
  - **Rumble-2-Flash (MLX, default):** 0.5B Apache 2.0 model running natively on Apple Silicon Metal GPU (`~25–34×` realtime, ~624 MB RAM) with pause-based speech-turn chunking for accurate clickable timestamps and strong Hindi + English (`Hinglish`) code-switching.
  - **Whisper Large v3 Turbo (`whisper.cpp`):** Local Metal GPU fallback selectable anytime in Settings.
  - **Sarvam AI (`saaras:v4`, `codemix` mode):** Optional cloud provider in Settings purpose-built for Indian Hinglish code-switching.

## Build from Source

You need macOS 14.2+, the Swift toolchain (`xcode-select --install`) and Node.js 20+. Then:

```bash
npm install
npm run install:app
```

Homebrew tools are optional: `brew install whisper-cpp` enables the Whisper fallback. If `ffmpeg` or `uv` is already installed, Oatmeal uses it.

`install:app` quits a running Oatmeal before replacing it, and refuses to run while Oatmeal is recording or transcribing. It signs with your Apple Development or Developer ID certificate if you have one (or `OATMEAL_SIGN_IDENTITY`). Without one it signs ad-hoc, and macOS may ask for the permissions again after each rebuild.

Then open **Raycast** or **Spotlight** and type **Oatmeal** to launch it.

For local development with hot reload:

```bash
npm run dev
```

### Build a DMG

```bash
npm run package:dmg
```

This writes `release/Oatmeal-<version>-<arch>.dmg` and a `.sha256` file. For a DMG that opens normally on other Macs you need a **Developer ID Application** certificate and notarization (an Apple Development certificate does not work):

```bash
xcrun notarytool store-credentials oatmeal-notary   # once
OATMEAL_NOTARY_PROFILE=oatmeal-notary npm run package:dmg
```

Without them the DMG is ad-hoc signed, and people need the **Open Anyway** steps above. The other signing variables are listed at the top of `scripts/build-dmg.sh`.

Pushing a `v*` tag that matches the version in `package.json` builds the DMG on GitHub and attaches it to a draft release. The optional signing secrets are listed in `.github/workflows/release.yml`.

### Meeting Notes (Optional)

After transcription, Oatmeal can write Markdown notes with a tool you choose in **Settings → Notes**:

- **Codex** or **Claude**: uses the `codex` or `claude` command-line tool, which must already be installed and signed in. The transcript is sent to that tool's provider.
- **Webhook**: sends the transcript to your URL, which can reply with `{"markdown": "..."}`.

New installs use **Auto**: Codex if it is installed, otherwise Claude, otherwise no notes. Recording and transcription work without either. If you pick Codex or Claude yourself, Oatmeal never switches to the other one.

Notes are generated automatically by default. Turn off automatic notes in the same tab to keep transcripts on your Mac. Clear the webhook URL too: if one is set, it is sent every new transcript even when another tool writes the notes or automatic notes are off.

### Testing the 5-Second Auto-Record Alert

You can preview the top-right countdown flow anytime without joining a call: use **Meeting → Test Google Meet 5s Alert (`⌘⇧M`)** / **Test Slack Huddle 5s Alert (`⌘⇧H`)**.

## Background Daemon Behavior

- **Closing the window (`⌘W` / red `×`):** Hides the dashboard window and keeps Oatmeal running quietly in the macOS menu bar listening for Google Meet and Slack Huddles. Relaunching via Raycast/Spotlight or clicking the menu bar icon brings the dashboard straight back.
- **Quitting (`⌘Q` / Tray → Quit Oatmeal):** Completely stops the background watcher and exits Oatmeal.
- **Launch at login:** Toggleable in **Settings → General** so Oatmeal starts quietly in the menu bar whenever you log into your Mac.

## Keyboard Shortcuts

Drag the edge of the sidebar or the player to resize it, drag it shut to hide it, or double-click it for the default size. Right-click a meeting to rename, show or delete it.

| Shortcut | Action |
|---|---|
| `Space` / `K` | Play / Pause |
| `←` / `→` | Seek `-5s` / `+5s` |
| `J` / `L` | Seek `-15s` / `+15s` |
| `1` / `2` / `3` | Switch audio track (`All` / `System` / `Mic`) |
| `↑` / `↓` | Select previous / next meeting |
| `⌘R` | Start / Stop manual recording |
| `⌘K` | Go to a meeting, something said in one, or an action |
| `⌘F` / `⌘D` | Search the list / open the calendar |
| `⌘\` / `⌘J` | Show or hide the sidebar / the player |
| `⌘+` / `⌘-` / `⌘0` | Bigger, smaller or default reading text |
| `⌘,` | Open Settings |
| `⌘⇧F` | Reveal audio stems in Finder |
| `⌘⌫` | Delete selected recording (moves to Trash) |
