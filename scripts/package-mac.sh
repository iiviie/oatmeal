#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="Oatmeal"
BUNDLE_ID="com.oatmeal.app"
OUT_ROOT="$ROOT_DIR/release"
APP_BUNDLE="$OUT_ROOT/${APP_NAME}.app"
INSTALL_DEST="/Applications/${APP_NAME}.app"

bash "$ROOT_DIR/scripts/ensure-electron.sh"

ELECTRON_APP="$ROOT_DIR/node_modules/electron/dist/Electron.app"
if [ ! -d "$ELECTRON_APP" ]; then
  echo "Error: Electron.app not found at $ELECTRON_APP" >&2
  exit 1
fi

echo "==> Building native helper, Electron main, and renderer..."
cd "$ROOT_DIR"
npm run build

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
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString 0.2.0" "$PLIST"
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
  SIGN_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | awk -F'"' '/Apple Development:|Developer ID Application:/ {print $2; exit}' || true)"
fi

if [ -n "$SIGN_IDENTITY" ]; then
  echo "==> Signing Oatmeal.app with persistent identity: $SIGN_IDENTITY"
  codesign --force --deep --sign "$SIGN_IDENTITY" "$APP_BUNDLE"
else
  echo "==> Signing Oatmeal.app (ad-hoc — set OATMEAL_SIGN_IDENTITY for persistent TCC permissions)..."
  codesign --force --deep --sign - "$APP_BUNDLE"
fi

rm -rf "$ICON_WORK"
echo "==> Built $APP_BUNDLE"

if [ "${1:-}" = "--install" ]; then
  echo "==> Installing to $INSTALL_DEST..."
  # Quit existing running Oatmeal instance cleanly if open
  osascript -e 'tell application "Oatmeal" to quit' >/dev/null 2>&1 || true
  sleep 0.5
  rm -rf "$INSTALL_DEST"
  ditto "$APP_BUNDLE" "$INSTALL_DEST"
  # Register with LaunchServices & Spotlight so Raycast & Spotlight index it immediately
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$INSTALL_DEST" >/dev/null 2>&1 || true
  mdimport "$INSTALL_DEST" >/dev/null 2>&1 || true
  echo "✓ Installed $INSTALL_DEST — launchable via Spotlight and Raycast!"
fi
