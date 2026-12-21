#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ELECTRON_DIR="$ROOT_DIR/node_modules/electron"

if [ ! -f "$ELECTRON_DIR/package.json" ]; then
  echo "Error: Electron is not installed. Run npm install first." >&2
  exit 1
fi

VERSION="$(node -p 'require(process.argv[1]).version' "$ELECTRON_DIR/package.json")"
ARCH="$(node -p 'process.arch')"

if [ -f "$ELECTRON_DIR/path.txt" ] \
  && [ -x "$ELECTRON_DIR/dist/$(cat "$ELECTRON_DIR/path.txt")" ] \
  && [ "$(cat "$ELECTRON_DIR/dist/version" 2>/dev/null)" = "$VERSION" ]; then
  exit 0
fi

echo "Repairing Electron binary extraction..."
ZIP_FILE="$(find "$HOME/Library/Caches/electron" -name "electron-v${VERSION}-darwin-${ARCH}.zip" -type f 2>/dev/null | head -n 1 || true)"
if [ -n "$ZIP_FILE" ] && unzip -tq "$ZIP_FILE" >/dev/null 2>&1; then
  rm -rf "$ELECTRON_DIR/dist"
  mkdir -p "$ELECTRON_DIR/dist"
  unzip -q "$ZIP_FILE" -d "$ELECTRON_DIR/dist"
  printf 'Electron.app/Contents/MacOS/Electron' > "$ELECTRON_DIR/path.txt"
  echo "Electron binary ready: v$VERSION"
else
  node "$ELECTRON_DIR/install.js"
fi
