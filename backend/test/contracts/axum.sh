#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."

cargo build --locked -p yanemedia-server --bin yanemedia-public
work=$(mktemp -d "${TMPDIR:?Set TMPDIR to a private task directory}/axum.XXXXXXXX")
work=$(realpath "$work")
pid=
cleanup() {
  if [[ -n $pid ]]; then kill "$pid" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT
node backend/test/contracts/http.mjs seed "$work/media"

settings=(LD_LIBRARY_PATH="$PWD/backend/node_modules/@img/sharp-libvips-linux-x64/lib" PORT=3100 FRONTEND_ORIGIN=http://localhost:5173 MEDIA_ASSETS_ROOT="$work/media")
reject() {
  local result=0
  timeout 3 env -i "${settings[@]}" "$1" "$bin" >"$work/error" 2>&1 || result=$?
  if [[ $result != 1 ]] || ! grep -q "$2" "$work/error"; then
    echo "Unexpected startup result for $mode ${1%%=*}" >&2
    cat "$work/error" >&2
    exit 1
  fi
}

mode=public
bin="${CARGO_TARGET_DIR:-target}/debug/yanemedia-$mode"
reject PORT=0 PORT
reject PORT=65536 PORT
reject FRONTEND_ORIGIN=https://example.org/path FRONTEND_ORIGIN
reject 'FRONTEND_ORIGIN=https://*.example.org' FRONTEND_ORIGIN
reject MEDIA_ASSETS_ROOT="$work/missing" MEDIA_ASSETS_ROOT
reject MEDIA_EGRESS_SOCKET=relative "invalid media egress socket"
reject FILMIX_API_BASE_URL=http://127.0.0.1/private "invalid FILMIX_API_BASE_URL"

env -i "${settings[@]}" "$bin" 2>"$work/log" &
pid=$!
for ((i=0; i<100; i++)); do
  if grep -q "Axum ${mode^} listening" "$work/log"; then break; fi
  sleep 0.05
done
grep "Axum ${mode^} listening" "$work/log" || { cat "$work/log"; exit 1; }
node backend/test/contracts/http.mjs http://127.0.0.1:3100 --axum
node backend/test/contracts/axum-files.mjs "$work" "$pid"
for path in ready ready/torrent; do
  [[ $(curl -sS --noproxy "*" --max-time 3 -o /dev/null -w "%{http_code}" "http://127.0.0.1:3100/api/v1/health/$path") == 404 ]]
done
kill -TERM "$pid"
wait "$pid"
pid=
grep "Axum ${mode^} stopped" "$work/log"
