#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
: "${PLAYWRIGHT_MODULE:?Set absolute path to playwright-core/index.mjs}"
export PLAYWRIGHT_MODULE
features=()
suite=original
if [[ ${1:-} == --catalog ]]; then
  suite=catalog
  features=(--features contract-clock)
fi
cargo build --locked -p yanemedia-server --bins "${features[@]}"
work=$(mktemp -d "${TMPDIR:?Set TMPDIR to a private task directory}/switch.XXXXXXXX")
work=$(realpath "$work")
db= app= source_id=
cleanup() {
  for id in "$app" "$db" "$source_id"; do
    if [[ -n $id ]]; then docker rm -f "$id" >/dev/null || true; fi
  done
  rm -rf "$work"
}
trap cleanup EXIT
source_id=$(docker create "${CADDY_IMAGE:-caddy:2.11.9}")
docker cp "$source_id:/usr/bin/caddy" "$work/caddy"
docker rm "$source_id" >/dev/null
source_id=
db=$(docker run --rm -d --network none --tmpfs /var/lib/postgresql \
  -e POSTGRES_USER=pilot -e POSTGRES_PASSWORD=pilot -e POSTGRES_DB=pilot postgres:18.6-alpine -c log_statement=all -c shared_preload_libraries=pg_stat_statements)
for ((i=0; i<30; i++)); do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U pilot -d pilot >/dev/null; then break; fi
  sleep 1
done
for mode in home public; do
  enabled=false
  if [[ $mode == home ]]; then enabled=true; fi
  mkdir "$work/$mode"
  docker run --rm --network none -e OWNER="$(id -u):$(id -g)" \
    -v "$PWD/frontend/src:/frontend/src:ro" -v "$PWD/frontend/public:/frontend/public:ro" \
    -v "$PWD/frontend/index.html:/frontend/index.html:ro" -v "$PWD/frontend/vite.config.ts:/frontend/vite.config.ts:ro" \
    -v "$PWD/frontend/bun.lock:/lock:ro" -v "$work/$mode:/out" \
    -e VITE_SERVER_TORRENT_ENABLED="$enabled" -e VITE_API_BASE_URL=http://127.0.0.1:18180/api/v1 \
    "${WEB_IMAGE:-yanemedia-contracts:web}" sh -ec 'cmp bun.lock /lock; bun --bun vite build --configLoader runner --outDir /out --logLevel warn; chown -R "$OWNER" /out'
  for port in 15173 18180; do
    echo "$mode origin $port"
    mkdir "$work/$mode-$port"
    docker exec "$db" pg_isready -h 127.0.0.1 -U pilot -d pilot
    app=$(docker run --rm -d --network "container:$db" --tmpfs /fixture \
      -v "$PWD/backend/drizzle:/backend/drizzle:ro" -v "$PWD/backend/drizzle.config.ts:/backend/drizzle.config.ts:ro" \
      -v "$PWD/backend/src:/backend/src:ro" -v "$PWD/backend/test/contracts:/backend/test/contracts:ro" \
      -v "$PWD/backend/bun.lock:/fixture/bun.lock:ro" -v "$work/$mode:/srv:ro" \
      -v "$work/$mode-$port:/bridge" -v "$work/caddy:/usr/local/bin/caddy:ro" \
      -v "$(realpath "${CARGO_TARGET_DIR:-target}/debug/yanemedia-$mode"):/axum:ro" \
      yanemedia-contracts:source env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/fixture \
      SWITCH="$suite" NODE_ENV=test PORT=3100 DATABASE_URL=postgresql://pilot:pilot@127.0.0.1:5432/pilot \
      FRONTEND_ORIGIN="http://127.0.0.1:$port" SEO_TEMPLATE_URL=http://127.0.0.1:8081/index.html \
      TORRENT_STREAMING_ENABLED=false MEDIA_ASSETS_ROOT=/fixture/media \
      PROFILE_ASSETS_ROOT=/fixture/profile PLAYBACK_AD_VIDEOS_ROOT=/fixture/ads \
      sh -ec '
        cmp bun.lock /fixture/bun.lock
        if [ "$SWITCH" = catalog ]; then
          name="${1}_${FRONTEND_ORIGIN##*:}"
          node -r ts-node/register/transpile-only test/contracts/catalog-switch.cjs seed "$name"
          export DATABASE_URL="${DATABASE_URL%/*}/$name"
          set -- "$1" --catalog "$name"
        else
          node test/contracts/http.mjs seed /fixture/media
          CARD_KEY=$(node test/contracts/card.cjs)
          export CARD_KEY
          set -- "$1" --switch
        fi
        caddy run --config test/contracts/Caddyfile >/fixture/caddy.log 2>&1 &
        echo $$ >/fixture/nest.pid
        exec node -r ts-node/register/transpile-only test/contracts/nest.cjs "$@"
      ' sh "$mode")
    node backend/test/contracts/switch.mjs "$app" "$work/$mode-$port" "$port" "$mode" "$suite" "$db" || {
      docker logs --tail 15 "$app"
      docker exec "$app" tail /fixture/caddy.log || true
      exit 1
    }
    docker logs "$app" 2>&1 | awk '/ERR_STREAM_PREMATURE_CLOSE|ERR_HTTP_HEADERS_SENT|Unexpected application error/ {n++} END {print "Nest error log lines:",n+0}'
    docker rm -f "$app" >/dev/null
    app=
  done
done
if [[ $suite == catalog ]]; then exit 0; fi
docker logs "$db" 2>&1 | awk '
  /PostgreSQL init process complete/ { total=startup=0 }
  /LOG:  (statement:|execute )/ { total++; if (/statement: select 1$/) startup++ }
  END { print "SQL statements:", total, "startup:", startup; exit !(total == 4 && startup == 4) }'
