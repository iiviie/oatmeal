#!/usr/bin/env bash
set -euo pipefail

# Provisions or verifies Oatmeal's dedicated Python 3.12 MLX runtime for Rumble-2-Flash.
VENV_DIR="${OATMEAL_RUMBLE_VENV:-$HOME/Library/Application Support/oatmeal/rumble-venv}"
PY="$VENV_DIR/bin/python"

runtime_ready() {
  [ -x "$PY" ] && "$PY" -c "from mlx_audio.stt import load; import soundfile, numpy" >/dev/null 2>&1
}

if runtime_ready; then
  rm -f "$VENV_DIR/.installing" # left by the app if its own install was interrupted
  echo "Rumble MLX runtime already ready at $VENV_DIR"
  exit 0
fi

if [ "$(uname -s)" != "Darwin" ] || [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" != "1" ]; then
  echo "Error: Rumble-2-Flash runs on MLX and needs an Apple Silicon Mac" >&2
  exit 1
fi

UV_BIN="$(command -v uv || true)"
for candidate in /opt/homebrew/bin/uv /usr/local/bin/uv "$HOME/.local/bin/uv"; do
  if [ -z "$UV_BIN" ] && [ -x "$candidate" ]; then UV_BIN="$candidate"; fi
done
if [ -z "$UV_BIN" ]; then
  # Keep the version and checksum in step with electron/transcriber.ts
  UV_VERSION="0.14.0"
  UV_SHA256="9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1"
  UV_DIR="$(dirname "$VENV_DIR")/tools/uv-$UV_VERSION"
  UV_BIN="$UV_DIR/uv"
  export UV_PYTHON_PREFERENCE=only-managed
  if [ ! -x "$UV_BIN" ]; then
    echo "Downloading uv $UV_VERSION..."
    UV_TMP="$(mktemp -d)"
    trap 'rm -rf "$UV_TMP"' EXIT
    if ! curl -fsSL --retry 3 -o "$UV_TMP/uv.tar.gz" \
      "https://github.com/astral-sh/uv/releases/download/$UV_VERSION/uv-aarch64-apple-darwin.tar.gz"; then
      echo "Error: could not download uv. Check your connection and try again." >&2
      exit 1
    fi
    if ! echo "$UV_SHA256  $UV_TMP/uv.tar.gz" | shasum -a 256 -c - >/dev/null 2>&1; then
      echo "Error: the uv download did not match its checksum" >&2
      exit 1
    fi
    tar -xzf "$UV_TMP/uv.tar.gz" -C "$UV_TMP" --strip-components 1
    mkdir -p "$UV_DIR"
    mv "$UV_TMP/uv" "$UV_BIN"
  fi
fi

echo "Setting up Rumble-2-Flash MLX runtime at $VENV_DIR..."
mkdir -p "$(dirname "$VENV_DIR")"

# A working interpreter means an earlier install was interrupted: keep it and resume.
# Otherwise uv's --clear replaces a broken venv, and refuses a folder that isn't one.
if ! "$PY" -c "" >/dev/null 2>&1; then
  if [ -e "$VENV_DIR" ]; then
    "$UV_BIN" venv --clear --python 3.12 "$VENV_DIR"
  else
    "$UV_BIN" venv --python 3.12 "$VENV_DIR"
  fi
fi

if ! "$UV_BIN" pip install --only-binary :all: --python "$PY" "mlx-audio>=0.6.10" soundfile; then
  echo "Error: package install failed. Check your connection and run this script again to resume." >&2
  exit 1
fi

if ! runtime_ready; then
  echo "Error: packages installed but the runtime does not import:" >&2
  "$PY" -c "from mlx_audio.stt import load; import soundfile, numpy" >&2 || true
  exit 1
fi
rm -f "$VENV_DIR/.installing"
echo "✓ Rumble-2-Flash MLX runtime ready"
