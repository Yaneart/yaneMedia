#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

# Use only the source stage with dependencies from the current lockfile.
image=yanemedia-contracts:source
docker image inspect "$image" >/dev/null
auth=()
pg_args=()
probe=()
if [[ ${1:-} == --notifications || ${1:-} == --bot || ${1:-} == --rust-db || ${1:-} == --rust-catalog || ${1:-} == --rust-registry || ${1:-} == --comments || ${1:-} == --reviews || ${1:-} == --friends || ${1:-} == --library ]]; then
  test_bin=$(cd .. && cargo test --locked -p yanemedia-server --lib --no-run --message-format=json |
  node -e 'for (const line of require("fs").readFileSync(0,"utf8").trim().split("\n")) {
    const {executable} = JSON.parse(line);
    if (executable) console.log(executable);
  }')
  test -x "$test_bin"
  if [[ $1 == --notifications || $1 == --bot || $1 == --comments || $1 == --reviews || $1 == --friends || $1 == --library ]]; then probe=(-v "$test_bin:/probe:ro"); fi
  if [[ $1 == --rust-catalog ]]; then
    probe=(-v "$test_bin:/probe:ro" -v "$PWD/../server/src/catalog:/catalog:ro")
  elif [[ $1 == --rust-registry ]]; then
    pg_args=(-c shared_preload_libraries=pg_stat_statements)
    probe=(-v "$test_bin:/probe:ro" -v "$PWD/../server/src/registry/history.sql:/history.sql:ro")
  fi
fi
if [[ ${1:-} == --rust-db || ${1:-} == --migrations ]]; then
  auth=(-e POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256)
fi
scenario=${1:-}
ingress=false
if [[ $scenario == --ingress || $scenario == --rollback ]]; then ingress=true; fi
if [[ $scenario == --rollback ]]; then
  companion=${COMPANION_DIR:-/usr/lib/yanecompanion}
  test -x "$companion/yanecompanion"
  probe+=(-v "$companion:/helper:ro")
  auth+=(--add-host api.telegram.org:127.0.0.2)
  pg_args=(-c shared_preload_libraries=pg_stat_statements)
fi
discovery=false
if [[ $scenario == --discovery || $scenario == --playback-switch ]]; then discovery=true; fi
browser=false
if [[ $scenario == --community || $scenario == --playback || $scenario == --rooms ]]; then set -- --access; fi
if [[ $scenario == --room-switch || $scenario == --room-web || $scenario == --library-web || $scenario == --library-switch ]]; then browser=true; fi
if [[ $scenario == --community-switch || $scenario == --notifications || $scenario == --bot || $scenario == --accounts || $scenario == --moderation || $scenario == --comments || $scenario == --reviews || $scenario == --friends || $scenario == --room-life || $scenario == --room-access || $scenario == --room-chat || $scenario == --room-voice || $scenario == --room-sync || $scenario == --avatars || $scenario == --profiles || $scenario == --library || $browser == true ]]; then set -- --sessions; fi
if [[ $scenario == --auth-switch || $scenario == --ad-videos || $scenario == --ad-settings || $scenario == --ad-statistics || $discovery == true ]]; then set -- --sessions; fi
if [[ $scenario == --room-switch || $scenario == --playback-switch || $scenario == --community-switch || $scenario == --auth-switch || $scenario == --library-switch || $scenario == --media-switch ]]; then pg_args=(-c shared_preload_libraries=pg_stat_statements); fi
if $ingress; then set -- --registration; fi
if [[ $scenario == --public ]]; then
  set -- --readiness
  auth+=(--add-host api.telegram.org:127.0.0.1 --add-host fcm.googleapis.com:127.0.0.1)
  pg_args=(-c shared_preload_libraries=pg_stat_statements)
fi
if [[ ${1:-} == --registration ]]; then auth+=(--add-host oauth.telegram.org:127.0.0.1); fi
db=$(docker run --rm -d --network none --tmpfs /var/lib/postgresql \
  "${auth[@]}" \
  -e POSTGRES_USER=pilot -e POSTGRES_PASSWORD=pilot -e POSTGRES_DB=pilot postgres:18.6-alpine "${pg_args[@]}")
room_driver= room_turn= room_network= source_id=
cleanup() {
  if [[ -n ${source_id:-} ]]; then docker rm "$source_id" >/dev/null || true; fi
  if [[ -n ${room_driver:-} ]]; then
    kill "$room_driver" 2>/dev/null || true
    wait "$room_driver" 2>/dev/null || true
  fi
  if [[ -n ${room_turn:-} ]]; then docker rm -f "$room_turn" >/dev/null || true; fi
  if [[ -n ${room_network:-} ]]; then docker network rm "$room_network" >/dev/null || true; fi
  docker rm -f "$db" >/dev/null
}
trap cleanup EXIT
for ((i=0; i<30; i++)); do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U pilot -d pilot >/dev/null; then break; fi
  sleep 1
done
docker exec "$db" pg_isready -h 127.0.0.1 -U pilot -d pilot

if $ingress; then
  # Both test processes share this namespace. No direct listener is published.
  [[ $(docker inspect -f '{{.HostConfig.NetworkMode}} {{len .HostConfig.PortBindings}}' "$db") == 'none 0' ]]
fi

if [[ ${1:-} == --rust-db ]]; then
  (source test/contracts/rust-db.sh)
  exit
fi

if [[ ${1:-} == --readiness || ${1:-} == --registration || ${1:-} == --sessions || ${1:-} == --media-switch || ${1:-} == --sync || ${1:-} == --stream || ${1:-} == --availability || ${1:-} == --pages || ${1:-} == --feeds || ${1:-} == --metadata || ${1:-} == --variants || ${1:-} == --catalog-http ]]; then
  feature=contract-clock
  if [[ $1 == --media-switch || $1 == --sync || $1 == --pages || $1 == --feeds ]]; then feature=contract-clock,contract-metadata; fi
  if [[ $1 == --stream || $1 == --availability || $1 == --metadata ]]; then feature=contract-metadata; fi
  build=(--bins --features "$feature")
  if [[ $1 == --readiness || $1 == --registration || $1 == --sessions ]]; then build=(--bin yanemedia-public); fi
  if [[ $scenario == --playback-switch ]]; then build+=(--features contract-metadata); fi
  if [[ $scenario == --discovery ]]; then build+=(--bin probe-torrent-discovery --features contract-metadata); fi
  if [[ $scenario == --avatars ]]; then build+=(--bin avatar-cleanup); fi
  if [[ $scenario == --community-switch || $scenario == --notifications ]]; then build+=(--features contract-metadata,contract-clock); fi
  if [[ $scenario == --room-switch || $scenario == --room-web || $scenario == --room-life || $scenario == --room-access || $scenario == --room-chat || $scenario == --room-voice || $scenario == --room-sync ]]; then build+=(--features contract-clock); fi
  if [[ $scenario == --bot ]]; then build+=(--features contract-metadata); fi
  if [[ $scenario != --public ]] && ! $ingress; then build+=(--features contract-fixtures); fi
  (cd .. && cargo build --locked -p yanemedia-server "${build[@]}")
  bins=$(cd .. && realpath "${CARGO_TARGET_DIR:-target}/debug")
  if [[ $scenario == --discovery ]]; then probe+=(-v "$bins/probe-torrent-discovery:/probe:ro"); fi
  if [[ $scenario == --avatars ]]; then probe+=(--tmpfs /avatars:size=4m -v "$bins/avatar-cleanup:/avatar-cleanup:ro"); fi
  probe+=(-v "$bins/yanemedia-public:/public-server:ro")
fi

if [[ ${1:-} == --readiness || ${1:-} == --registration || ${1:-} == --sessions || ${1:-} == --access || ${1:-} == --media-switch || ${1:-} == --sync || ${1:-} == --stream || ${1:-} == --availability || ${1:-} == --pages || ${1:-} == --feeds || ${1:-} == --metadata || ${1:-} == --variants || ${1:-} == --catalog-http || ${1:-} == --migrations || ${1:-} == --registry || ${1:-} == --rust-registry || ${1:-} == --rust-catalog || ${1:-} == --catalog || ${1:-} == --external ]]; then
  suite=registry
  if [[ $scenario == --migrations ]]; then
    suite=migrations
    (cd .. && cargo build --locked -p yanemedia-server --bin db-migrate)
    bin=$(cd .. && realpath "${CARGO_TARGET_DIR:-target}/debug/db-migrate")
    probe+=(-v "$bin:/db-migrate:ro")
  fi
  if [[ $1 == --registration || $1 == --sessions || $1 == --access ]]; then
    suite=access
    if [[ $1 == --registration || $scenario == --sessions || $discovery == true ]]; then
      smtp=$(mktemp -d "${TMPDIR:?}/smtp.XXXXXXXX")
      openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
        -addext subjectAltName=IP:127.0.0.1,DNS:localhost,DNS:oauth.telegram.org,DNS:api.telegram.org -addext basicConstraints=CA:FALSE \
        -keyout "$smtp/key.pem" -out "$smtp/cert.pem" 2>/dev/null
      probe+=(-v "$smtp:/smtp:ro")
    fi
    client=$(mktemp -d "${TMPDIR:?}/web.XXXXXXXX")
    cat >"$client/client.ts" <<EOF
export * from "$PWD/../frontend/src/entities/auth/api/authApi";
export {updateProfileAvatar, deleteProfileAvatar, updateAvatarFrame, getPrivateProfile, updateProfile, getProfileSettings, updateProfileSettings} from "$PWD/../frontend/src/entities/profile/api/profileApi";
export * from "$PWD/../frontend/src/features/kids-lock/kidsPin";
export {apiRequest} from "$PWD/../frontend/src/shared/api/apiClient";
EOF
    if [[ $scenario == --accounts || $scenario == --moderation || $scenario == --comments ]]; then
      cat >>"$client/client.ts" <<EOF
export * from "$PWD/../frontend/src/entities/review-comment/api/reviewCommentApi";
export * from "$PWD/../frontend/src/entities/media-comment/api/mediaCommentApi";
EOF
    fi
    if [[ $scenario == --accounts || $scenario == --moderation ]]; then
      cat >>"$client/client.ts" <<EOF
export * from "$PWD/../frontend/src/entities/moderation/api/moderationApi";
export {getPublicProfile} from "$PWD/../frontend/src/entities/profile/api/profileApi";
export * from "$PWD/../frontend/src/entities/moderation/api/moderationWorkspaceApi";
export * from "$PWD/../frontend/src/entities/review/api/reviewApi";
EOF
    fi
    if [[ $scenario == --reviews ]]; then echo "export * from '$PWD/../frontend/src/entities/review/api/reviewApi';" >>"$client/client.ts"; fi
    if [[ $scenario == --community || $scenario == --profiles ]]; then
      cat >>"$client/client.ts" <<EOF
export {getPublicProfile, getPublicFavorites, searchPublicProfiles, getProfileRatings} from "$PWD/../frontend/src/entities/profile/api/profileApi";
export {getAdminReports, setAdminAccountBan} from "$PWD/../frontend/src/entities/moderation/api/moderationWorkspaceApi";
EOF
    fi
    if [[ $scenario == --community-switch || $scenario == --notifications ]]; then
      cat >>"$client/client.ts" <<EOF
export * from "$PWD/../frontend/src/features/release-notifications/api";
export * from "$PWD/../frontend/src/entities/media-comment/api/mediaCommentApi";
EOF
    fi
    if [[ $scenario == --playback || $scenario == --ad-videos || $scenario == --ad-settings || $scenario == --ad-statistics || $discovery == true ]]; then
      cat >>"$client/client.ts" <<EOF
export * from "$PWD/../frontend/src/entities/playback-ads";
export * from "$PWD/../frontend/src/entities/torrent-session/api/torrentDiscovery";
EOF
    fi
    if [[ $scenario == --rollback ]]; then
      cat >>"$client/client.ts" <<EOF
export * from "$PWD/../frontend/src/features/favorite/api/favoritesApi";
export * from "$PWD/../frontend/src/features/companion/api/companionClient";
EOF
    fi
    if [[ $scenario == --library ]]; then
      cat >>"$client/client.ts" <<EOF
export * from "$PWD/../frontend/src/features/opening-history/api/historyApi";
export * from "$PWD/../frontend/src/features/favorite/api/favoritesApi";
export * from "$PWD/../frontend/src/features/playback-session/api/continueWatchingApi";
export * from "$PWD/../frontend/src/entities/rating/api/ratingApi";
export {getProfileRatings} from "$PWD/../frontend/src/entities/profile/api/profileApi";
EOF
    fi
    if [[ $scenario == --rooms || $scenario == --room-life || $scenario == --room-access || $scenario == --room-chat || $scenario == --room-voice || $scenario == --room-sync ]]; then echo "export {postRoom} from '$PWD/../frontend/src/features/rooms/useRooms';" >>"$client/client.ts"; fi
    if [[ $scenario == --room-sync ]]; then echo "export {roomPosition} from '$PWD/../frontend/src/features/rooms/playback';" >>"$client/client.ts"; fi
    bun build "$client/client.ts" --target=node --format=cjs \
      --define 'import.meta.env.VITE_API_BASE_URL="http://127.0.0.1:3100/api/v1"' --outfile="$client/web.cjs"
    probe+=(-v "$client/web.cjs:/web.cjs:ro")
  fi
  if [[ $1 == --media-switch || $1 == --sync ]]; then suite=sync; probe+=(-v "$bins/catalog-sync:/catalog-sync:ro" -v "$bins/catalog-cleanup:/catalog-cleanup:ro"); fi
  if [[ $1 == --media-switch ]]; then
    probe+=(-v "$PWD/../frontend/index.html:/template.html:ro" -v "$PWD/../frontend/index.html:/srv/index.html:ro"
      -v "$PWD/../scripts/probes:/probes:ro")
  fi
  if [[ $1 == --pages ]]; then suite=pages; probe+=(-v "$PWD/../frontend/index.html:/template.html:ro"); fi
  if [[ $1 == --availability || $1 == --stream ]]; then suite=availability; fi
  if [[ $1 == --stream || $1 == --media-switch ]]; then
    client=$(mktemp -d "${TMPDIR:?}/stream.XXXXXXXX")
    bun build ../frontend/src/entities/media-source/api/streamMediaAvailability.ts \
      --target=node --format=cjs --define 'import.meta.env.VITE_API_BASE_URL="http://127.0.0.1:18180/api/v1"' \
      --outfile="$client/web.cjs"
    probe+=(-v "$client/web.cjs:/web.cjs:ro")
  fi
  if [[ $1 == --registration || $1 == --sessions || $1 == --stream || $1 == --media-switch ]]; then
    if [[ -z ${CADDY_BIN:-} ]]; then
      source_id=$(docker create "${CADDY_IMAGE:-caddy:2.11.9}")
      docker cp "$source_id:/usr/bin/caddy" "$client/caddy"
      docker rm "$source_id" >/dev/null
      source_id=
      CADDY_BIN="$client/caddy"
    fi
    probe+=(-v "$CADDY_BIN:/usr/local/bin/caddy:ro" --tmpfs /bridge)
  fi
  if [[ $scenario == --readiness ]]; then suite=readiness; fi
  if $ingress; then suite=ingress; fi
  if [[ $scenario == --public ]]; then
    suite=public
    tls=$(mktemp -d "${TMPDIR:?}/public-tls.XXXXXXXX")
    openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=api.telegram.org \
      -addext subjectAltName=DNS:api.telegram.org,DNS:fcm.googleapis.com -addext basicConstraints=CA:FALSE \
      -keyout "$tls/key.pem" -out "$tls/cert.pem" 2>/dev/null
    probe+=(-v "$tls:/tls:ro")
  fi
  if [[ $scenario == --bot ]]; then suite=bot; fi
  if [[ $1 == --metadata ]]; then suite=metadata; fi
  if [[ $1 == --feeds ]]; then suite=feeds; fi
  if [[ $1 == --external ]]; then suite=external; fi
  if [[ $1 == --variants ]]; then suite=variants; fi
  if [[ $1 == --catalog-http ]]; then suite=catalog-http; fi
  if [[ $1 == --catalog ]]; then suite=catalog; fi
  if [[ $1 == --rust-catalog ]]; then suite=catalog-read; fi
  output=$(mktemp -d "${TMPDIR:?Set TMPDIR to a private task directory}/$suite.XXXXXXXX")
  echo "$suite artifacts: $output"
  if [[ $scenario == --room-switch || $scenario == --room-web ]]; then
    bun build ../frontend/scripts/room-contract.jsx --production --define 'import.meta.env={"VITE_API_BASE_URL":"/api/v1"}' --outfile="$output/public.js"
    room_network=$(docker network create --internal "room-${output##*/}")
    openssl rand -hex 32 | tr -d '\n' >"$output/secret"
    room_turn=$(docker run --rm -d --network "$room_network" --tmpfs /var/lib/coturn coturn/coturn -n --no-cli --no-tls \
      --no-multicast-peers --realm=room.test --use-auth-secret --static-auth-secret="$(cat "$output/secret")")
    docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$room_turn" | tr -d '\n' >"$output/relay"
    node test/contracts/room-web.mjs "$output" "$scenario" &
    browser_pid=$!
    room_driver=$browser_pid
    for ((i=0; i<100; i++)); do
      if [[ -s "$output/origin" ]]; then break; fi
      kill -0 "$room_driver"
      sleep 0.1
    done
    test -s "$output/origin"
  elif $browser; then
    bun build ../frontend/scripts/library-contract.jsx --production --define 'import.meta.env={"VITE_API_BASE_URL":"http://localhost:5173/api/v1"}' --outfile="$output/public.js"
    node test/contracts/library-web.mjs "$output" "$scenario" &
    browser_pid=$!
  fi
  docker run --rm --network "container:$db" \
    -v "$PWD/src:/backend/src:ro" -v "$PWD/test:/backend/test:ro" \
    -v "$PWD/drizzle:/backend/drizzle:ro" -v "$PWD/drizzle.config.ts:/backend/drizzle.config.ts:ro" \
    -v "$PWD/package.json:/backend/package.json:ro" -v "$PWD/bun.lock:/current.lock:ro" \
    --tmpfs /fixture "${probe[@]}" -v "$output:/output" "$image" env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp \
    NODE_ENV=test DATABASE_URL=postgresql://pilot:pilot@127.0.0.1:5432/pilot \
    sh -ec 'cmp bun.lock /current.lock && test ! -e .env && node -r ts-node/register/transpile-only test/contracts/"$2".cjs "$1"' sh "$scenario" "$suite"
  if [[ $scenario == --migrations ]]; then
    for name in pilot fresh upgrade; do
      docker exec "$db" pg_dump -U pilot --schema-only --no-owner --restrict-key=fixture "$name" >"$output/$name.sql"
    done
    diff -u "$output/pilot.sql" "$output/fresh.sql"
    diff -u "$output/pilot.sql" "$output/upgrade.sql"
  fi
  if $browser; then wait "$browser_pid"; room_driver=; fi
  exit
fi

mode=public
echo "Checking NestJS $mode on isolated loopback"
docker run --rm --network "container:$db" --tmpfs /fixture \
  -v "$PWD/src:/backend/src:ro" -v "$PWD/test/contracts:/backend/test/contracts:ro" \
  -v "$PWD/bun.lock:/fixture/bun.lock:ro" \
  "$image" env -i PATH=/usr/local/bin:/usr/bin:/bin NODE_ENV=test PORT=3100 \
  DATABASE_URL=postgresql://pilot:pilot@127.0.0.1:5432/pilot \
  FRONTEND_ORIGIN=http://localhost:5173 \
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
