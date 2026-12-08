#!/usr/bin/env bash
# Run the pinned managed Python 3.12 with engine deps. Never creates a venv.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    WIN=1; SEP=";"
    UV="$(cygpath -u "$LOCALAPPDATA")/Jumuah Editor Dev/bin/uv.exe"
    [ -x "$UV" ] || UV="$(command -v uv || true)"  # CI: uv from setup-uv on PATH
    W() { cygpath -w "$1"; } ;;
  *) WIN=0; UV="$(command -v uv || true)"; SEP=":"; W() { printf '%s' "$1"; } ;;
esac
[ -x "$UV" ] || { echo "uv not found: $UV" >&2; exit 1; }
export UV_PYTHON_PREFERENCE=only-managed
"$UV" python install 3.12 --no-bin >&2
PY="$("$UV" python find 3.12 --python-preference only-managed)"
DEPS="$ROOT/engine/.deps"; LOCK="$ROOT/engine/uv.lock"; HASHF="$DEPS/.lockhash"
mkdir -p "$DEPS"
if [ -f "$LOCK" ]; then
  if command -v sha256sum >/dev/null 2>&1; then NEW="$(sha256sum "$LOCK" | cut -d" " -f1)"; else NEW="$(shasum -a 256 "$LOCK" | cut -d" " -f1)"; fi
else
  NEW="nolock-pytest"
fi
OLD="$(cat "$HASHF" 2>/dev/null || true)"
if [ "$NEW" != "$OLD" ]; then
  find "$DEPS" -mindepth 1 -maxdepth 1 ! -name .lockhash -exec rm -rf {} +
  REQ="$DEPS/requirements.txt"
  if [ -f "$LOCK" ]; then
    (cd "$ROOT/engine" && "$UV" export --frozen --no-emit-project --group dev --no-hashes -o "$(W "$REQ")" >&2)
  else
    echo "pytest" > "$REQ"
  fi
  "$UV" pip install --target "$(W "$DEPS")" --python "$PY" -r "$(W "$REQ")" >&2
  printf '%s' "$NEW" > "$HASHF"
fi
export PYTHONPATH="$(W "$ROOT/engine/src")${SEP}$(W "$DEPS")${SEP}$(W "$ROOT/eval")${SEP}$(W "$ROOT/scripts")"
exec "$PY" "$@"
