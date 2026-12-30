#!/usr/bin/env bash
set -eu
root=$(cd -- "$(dirname -- "$0")" && pwd)
unset PYTHONHOME PYTHONPATH VIRTUAL_ENV
if [ -x "$root/.venv/bin/python" ]; then
  exec "$root/.venv/bin/python" -I -B -X utf8 "$root/scripts/orbit.py" "$@"
fi
if ! command -v uv >/dev/null && [ -x "$HOME/.local/bin/uv" ]; then
  export PATH="$HOME/.local/bin:$PATH"
fi
exec uv run --no-project --offline --no-python-downloads --python 3.12 python -I -B -X utf8 "$root/scripts/orbit.py" "$@"
