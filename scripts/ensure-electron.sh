#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ELECTRON_DIR="$ROOT_DIR/node_modules/electron"

if [ -f "$ELECTRON_DIR/path.txt" ] && [ -x "$ELECTRON_DIR/dist/$(cat "$ELECTRON_DIR/path.txt")" ]; then
  exit 0
fi

echo "Repairing Electron binary extraction..."
ZIP_FILE="$(find "$HOME/Library/Caches/electron" -name 'electron-*.zip' -type f 2>/dev/null | head -n 1 || true)"
if [ -n "$ZIP_FILE" ]; then
  rm -rf "$ELECTRON_DIR/dist"
  mkdir -p "$ELECTRON_DIR/dist"
  unzip -q "$ZIP_FILE" -d "$ELECTRON_DIR/dist"
  printf 'Electron.app/Contents/MacOS/Electron' > "$ELECTRON_DIR/path.txt"
  echo "Electron binary ready: $($ROOT_DIR/node_modules/.bin/electron --version)"
else
  node "$ELECTRON_DIR/install.js"
fi
