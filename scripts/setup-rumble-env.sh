#!/usr/bin/env bash
set -euo pipefail

# Provisions or verifies Oatmeal's dedicated Python 3.12 MLX runtime for Rumble-2-Flash.
VENV_DIR="${OATMEAL_RUMBLE_VENV:-$HOME/Library/Application Support/oatmeal/rumble-venv}"
PY="$VENV_DIR/bin/python"

runtime_ready() {
  [ -x "$PY" ] && "$PY" -c "from mlx_audio.stt import load; import soundfile, numpy" >/dev/null 2>&1
}

if runtime_ready; then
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
  echo "Error: uv is required to install the Rumble-2-Flash MLX runtime (brew install uv)" >&2
  exit 1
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

if ! "$UV_BIN" pip install --python "$PY" mlx-audio soundfile; then
  echo "Error: package install failed. Check your connection and run this script again to resume." >&2
  exit 1
fi

if ! runtime_ready; then
  echo "Error: packages installed but the runtime does not import:" >&2
  "$PY" -c "from mlx_audio.stt import load; import soundfile, numpy" >&2 || true
  exit 1
fi
echo "✓ Rumble-2-Flash MLX runtime ready"
