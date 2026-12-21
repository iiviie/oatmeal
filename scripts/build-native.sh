#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="$ROOT_DIR/native/bin"
mkdir -p "$OUT_DIR"
TMP_BIN="$OUT_DIR/.oatmeal-helper.$$"
trap 'rm -f "$TMP_BIN"' EXIT

ARCH="$(uname -m)"
TARGET="${ARCH}-apple-macosx14.2"

echo "Compiling oatmeal-helper for ${TARGET}..."
swiftc \
  -O \
  -target "$TARGET" \
  -framework Foundation \
  -framework CoreAudio \
  -framework AudioToolbox \
  -framework AVFoundation \
  -framework CoreGraphics \
  -framework AppKit \
  "$ROOT_DIR/native/oatmeal-helper.swift" \
  -o "$TMP_BIN"

# Swap in atomically: a failed build keeps the old helper, and a running one is never overwritten in place
chmod +x "$TMP_BIN"
mv -f "$TMP_BIN" "$OUT_DIR/oatmeal-helper"
echo "Built $OUT_DIR/oatmeal-helper"
