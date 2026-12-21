#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="Oatmeal"
BUNDLE_ID="com.oatmeal.app"
OUT_ROOT="$ROOT_DIR/release"
APP_BUNDLE="$OUT_ROOT/${APP_NAME}.app"
INSTALL_DEST="/Applications/${APP_NAME}.app"
VERSION="$(node -p 'require(process.argv[1]).version' "$ROOT_DIR/package.json")"

process_running() {
  local line
  while IFS= read -r line; do
    case "$line" in
      "$1"|"$1 "*) return 0 ;;
    esac
  done < <(ps -axww -o command=)
  return 1
}

# Quitting mid-recording or mid-transcription would cut that work short.
refuse_if_busy() {
  local resources="$1/Contents/Resources/native"
  if process_running "$resources/oatmeal-helper record"; then
    echo "Error: Oatmeal is recording. Stop the recording, then run this again." >&2
    exit 1
  fi
  if [[ "$(ps -axww -o command=)" == *"$resources/rumble_transcribe.py"* ]]; then
    echo "Error: Oatmeal is transcribing. Wait for it to finish, then run this again." >&2
    exit 1
  fi
}

if [ "${1:-}" = "--install" ]; then
  refuse_if_busy "$INSTALL_DEST"
fi
if process_running "$APP_BUNDLE/Contents/MacOS/$APP_NAME"; then
  echo "Error: $APP_BUNDLE is running. Quit it first, then run this again." >&2
  exit 1
fi

bash "$ROOT_DIR/scripts/ensure-electron.sh"

ELECTRON_APP="$ROOT_DIR/node_modules/electron/dist/Electron.app"
if [ ! -d "$ELECTRON_APP" ]; then
  echo "Error: Electron.app not found at $ELECTRON_APP" >&2
  exit 1
fi

echo "==> Building native helper, Electron main, and renderer..."
cd "$ROOT_DIR"
# tsc never removes output for deleted sources, so start clean.
rm -rf "$ROOT_DIR/dist" "$ROOT_DIR/dist-electron"
npm run build

for required in \
  dist/index.html \
  dist/alert.html \
  dist-electron/electron/main.js \
  dist-electron/electron/preload.js \
  native/bin/oatmeal-helper \
  native/rumble_transcribe.py; do
  if [ ! -s "$ROOT_DIR/$required" ]; then
    echo "Error: build output is missing $required" >&2
    exit 1
  fi
done

echo "==> Generating macOS .icns app icon..."
ICON_WORK="$OUT_ROOT/icon-build"
ICONSET="$ICON_WORK/Oatmeal.iconset"
rm -rf "$ICON_WORK"
mkdir -p "$ICONSET"
swift "$ROOT_DIR/scripts/generate-icon.swift" "$ICON_WORK/icon_1024.png"

for sz in 16 32 128 256 512; do
  sips -z "$sz" "$sz" "$ICON_WORK/icon_1024.png" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null
  sz2=$((sz * 2))
  sips -z "$sz2" "$sz2" "$ICON_WORK/icon_1024.png" --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$ICON_WORK/Oatmeal.icns"

echo "==> Assembling ${APP_NAME}.app bundle..."
rm -rf "$APP_BUNDLE"
mkdir -p "$OUT_ROOT"
ditto "$ELECTRON_APP" "$APP_BUNDLE"

# Rename binary & update Info.plist so macOS, Spotlight, Raycast, and TCC recognize Oatmeal
mv "$APP_BUNDLE/Contents/MacOS/Electron" "$APP_BUNDLE/Contents/MacOS/$APP_NAME"
cp "$ICON_WORK/Oatmeal.icns" "$APP_BUNDLE/Contents/Resources/Oatmeal.icns"
rm -f "$APP_BUNDLE/Contents/Resources/electron.icns"

PLIST="$APP_BUNDLE/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleName $APP_NAME" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $APP_NAME" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleExecutable $APP_NAME" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $BUNDLE_ID" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleIconFile Oatmeal.icns" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion 2" "$PLIST"

# macOS privacy descriptions for TCC prompts
set_plist_string() {
  local key="$1"
  local val="$2"
  /usr/libexec/PlistBuddy -c "Set :$key \"$val\"" "$PLIST" 2>/dev/null \
    || /usr/libexec/PlistBuddy -c "Add :$key string \"$val\"" "$PLIST"
}

set_plist_string "NSMicrophoneUsageDescription" "Oatmeal needs Microphone access to record your voice during meetings."
set_plist_string "NSAudioCaptureUsageDescription" "Oatmeal captures system audio locally so you can hear everyone in your meetings."
set_plist_string "NSAppleEventsUsageDescription" "Oatmeal reads active Google Meet tab URLs and titles in your browser to automatically start and stop recordings."
set_plist_string "NSScreenCaptureUsageDescription" "Oatmeal uses macOS audio capture permissions to record remote meeting audio locally. Oatmeal never records video or your screen."

# Bundle application code + native Swift helper
APP_RES="$APP_BUNDLE/Contents/Resources/app"
rm -rf "$APP_BUNDLE/Contents/Resources/default_app.asar"
mkdir -p "$APP_RES" "$APP_BUNDLE/Contents/Resources/native"

cp "$ROOT_DIR/package.json" "$APP_RES/package.json"
ditto "$ROOT_DIR/dist" "$APP_RES/dist"
ditto "$ROOT_DIR/dist-electron" "$APP_RES/dist-electron"
cp "$ROOT_DIR/native/bin/oatmeal-helper" "$APP_BUNDLE/Contents/Resources/native/oatmeal-helper"
cp "$ROOT_DIR/native/rumble_transcribe.py" "$APP_BUNDLE/Contents/Resources/native/rumble_transcribe.py"
chmod +x "$APP_BUNDLE/Contents/Resources/native/oatmeal-helper" "$APP_BUNDLE/Contents/Resources/native/rumble_transcribe.py"

SIGN_IDENTITY="${OATMEAL_SIGN_IDENTITY:-}"
if [ -z "$SIGN_IDENTITY" ]; then
  SIGN_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | awk '/Apple Development:|Developer ID Application:/ {print $2; exit}' || true)"
fi

if [ -n "$SIGN_IDENTITY" ]; then
  echo "==> Signing Oatmeal.app with persistent identity: $SIGN_IDENTITY"
  codesign --force --deep --sign "$SIGN_IDENTITY" "$APP_BUNDLE"
else
  echo "==> Signing Oatmeal.app (ad-hoc — set OATMEAL_SIGN_IDENTITY for persistent TCC permissions)..."
  codesign --force --deep --sign - "$APP_BUNDLE"
fi
codesign --verify --deep --strict "$APP_BUNDLE"

rm -rf "$ICON_WORK"
echo "==> Built $APP_BUNDLE"

if [ "${1:-}" = "--install" ]; then
  echo "==> Installing to $INSTALL_DEST..."
  STAGED="/Applications/.${APP_NAME}.new.$$"
  PREVIOUS="/Applications/.${APP_NAME}.old.$$"
  cleanup_install() {
    if [ ! -e "$INSTALL_DEST" ] && [ -e "$PREVIOUS" ]; then
      mv "$PREVIOUS" "$INSTALL_DEST"
    fi
    rm -rf "$STAGED"
  }
  trap cleanup_install EXIT
  ditto "$APP_BUNDLE" "$STAGED"

  refuse_if_busy "$INSTALL_DEST"
  WAS_RUNNING=0
  if process_running "$INSTALL_DEST/Contents/MacOS/$APP_NAME"; then
    WAS_RUNNING=1
    echo "==> Quitting the running Oatmeal..."
    osascript -e "tell application \"$INSTALL_DEST\" to quit" >/dev/null 2>&1 || true
    for _ in $(seq 1 60); do
      process_running "$INSTALL_DEST/Contents/MacOS/$APP_NAME" || break
      sleep 0.5
    done
    if process_running "$INSTALL_DEST/Contents/MacOS/$APP_NAME"; then
      echo "Error: Oatmeal did not quit. The installed app was not changed; quit it and run this again." >&2
      exit 1
    fi
  fi

  if [ -e "$INSTALL_DEST" ]; then
    mv "$INSTALL_DEST" "$PREVIOUS"
  fi
  if ! mv "$STAGED" "$INSTALL_DEST"; then
    echo "Error: could not install the new app; putting the previous one back." >&2
    exit 1
  fi
  rm -rf "$PREVIOUS" || echo "Warning: could not remove $PREVIOUS" >&2

  # Register with LaunchServices & Spotlight so Raycast & Spotlight index it immediately
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$INSTALL_DEST" >/dev/null 2>&1 || true
  mdimport "$INSTALL_DEST" >/dev/null 2>&1 || true
  echo "✓ Installed $INSTALL_DEST — launchable via Spotlight and Raycast!"
  if [ "$WAS_RUNNING" = 1 ]; then
    echo "  Oatmeal was quit for the update. Open it again to resume meeting detection."
  fi
fi
