#!/usr/bin/env sh
set -eu
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
TOOLS_DIR="$ROOT/.tools"
BIN_DIR="$TOOLS_DIR/bin"
CACHED_BIN="$BIN_DIR/buildrobots"
V1_DIR="$ROOT/v1"

# 1. Resolve Go binary (use .tools/go, system go, or auto-bootstrap Go 1.24.2 into .tools/go)
GO_BIN=""
if [ -x "$TOOLS_DIR/go/bin/go" ]; then
  GO_BIN="$TOOLS_DIR/go/bin/go"
elif command -v go >/dev/null 2>&1; then
  GO_BIN="$(command -v go)"
else
  GO_VER="1.24.2"
  OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64|amd64) ARCH="amd64" ;;
    arm64|aarch64) ARCH="arm64" ;;
  esac
  URL="https://go.dev/dl/go${GO_VER}.${OS}-${ARCH}.tar.gz"
  mkdir -p "$TOOLS_DIR"
  echo "bootstrap: downloading Go $GO_VER into .tools/go/..." >&2
  curl -fsSL "$URL" | tar -xz -C "$TOOLS_DIR"
  GO_BIN="$TOOLS_DIR/go/bin/go"
fi

# 2. Build & cache native binary whenever v1/*.go or go.mod changes
NEEDS_BUILD=0
if [ ! -x "$CACHED_BIN" ]; then
  NEEDS_BUILD=1
else
  for f in "$V1_DIR"/*.go "$V1_DIR"/go.mod; do
    if [ -f "$f" ] && [ "$f" -nt "$CACHED_BIN" ]; then
      NEEDS_BUILD=1
      break
    fi
  done
fi

if [ "$NEEDS_BUILD" -eq 1 ]; then
  mkdir -p "$BIN_DIR"
  (cd "$V1_DIR" && "$GO_BIN" build -o "$CACHED_BIN" .)
fi

cd "$V1_DIR"
exec "$CACHED_BIN" "$@"
