#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

# Use only the source stage with dependencies from the current lockfile.
image=yanemedia-contracts:source
docker image inspect "$image" >/dev/null
db=$(docker run --rm -d --network none --tmpfs /var/lib/postgresql \
  -e POSTGRES_USER=pilot -e POSTGRES_PASSWORD=pilot -e POSTGRES_DB=pilot postgres:18.6-alpine)
trap 'docker rm -f "$db" >/dev/null' EXIT
for ((i=0; i<30; i++)); do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U pilot -d pilot >/dev/null; then break; fi
  sleep 1
done
docker exec "$db" pg_isready -h 127.0.0.1 -U pilot -d pilot

for mode in home public; do
  echo "Checking NestJS $mode on isolated loopback"
  docker run --rm --network "container:$db" --tmpfs /fixture \
    -v "$PWD/src:/backend/src:ro" -v "$PWD/test/contracts:/backend/test/contracts:ro" \
    -v "$PWD/bun.lock:/fixture/bun.lock:ro" \
    "$image" env -i PATH=/usr/local/bin:/usr/bin:/bin NODE_ENV=test PORT=3100 \
    DATABASE_URL=postgresql://pilot:pilot@127.0.0.1:5432/pilot \
    FRONTEND_ORIGIN=http://localhost:5173 TORRENT_STREAMING_ENABLED=false \
    MEDIA_ASSETS_ROOT=/fixture/media PROFILE_ASSETS_ROOT=/fixture/profile \
    PLAYBACK_AD_VIDEOS_ROOT=/fixture/ads sh -ec '
      cmp bun.lock /fixture/bun.lock
      test ! -e .env
      node test/contracts/http.mjs seed /fixture/media
      node -r ts-node/register/transpile-only test/contracts/nest.cjs "$1" >/fixture/nest.log &
      pid=$!
      trap "kill $pid 2>/dev/null || true" EXIT
      node test/contracts/http.mjs http://127.0.0.1:3100 --nest-"$1"
    ' sh "$mode"
done
