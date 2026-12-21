#!/usr/bin/env bash
set -euo pipefail

# Provisions or verifies Oatmeal's dedicated Python 3.12 MLX runtime for Rumble-2-Flash.
VENV_DIR="${OATMEAL_RUMBLE_VENV:-$HOME/Library/Application Support/oatmeal/rumble-venv}"
UV_BIN="$(command -v uv || echo /opt/homebrew/bin/uv)"

if [ -x "$VENV_DIR/bin/python" ] && "$VENV_DIR/bin/python" -c "import mlx_audio, soundfile, numpy" >/dev/null 2>&1; then
  echo "Rumble MLX runtime already ready at $VENV_DIR"
  exit 0
fi

if [ ! -x "$UV_BIN" ]; then
  echo "Error: uv is required to install the Rumble-2-Flash MLX runtime (brew install uv)" >&2
  exit 1
fi

echo "Setting up Rumble-2-Flash MLX runtime at $VENV_DIR..."
mkdir -p "$(dirname "$VENV_DIR")"
"$UV_BIN" venv --python 3.12 "$VENV_DIR"
"$UV_BIN" pip install --python "$VENV_DIR/bin/python" mlx-audio soundfile
echo "✓ Rumble-2-Flash MLX runtime ready"
