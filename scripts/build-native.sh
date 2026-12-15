#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="$ROOT_DIR/native/bin"
mkdir -p "$OUT_DIR"

ARCH="$(uname -m)"
TARGET="${ARCH}-apple-macosx15.0"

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
  -o "$OUT_DIR/oatmeal-helper"

chmod +x "$OUT_DIR/oatmeal-helper"
echo "Built $OUT_DIR/oatmeal-helper"
