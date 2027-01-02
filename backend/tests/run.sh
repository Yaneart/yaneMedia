#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
case ${1:-} in
  public|migrations) suite=$1 ;;
  *) echo "Usage: $0 public|migrations" >&2; exit 2 ;;
esac

work=$(mktemp -d "${TMPDIR:?Set TMPDIR to a private directory}/$suite.XXXXXXXX")
db=
cleanup() {
  if [[ -n $db ]]; then docker stop "$db" >/dev/null; fi
  rm -r "$work"
}
trap cleanup EXIT
docker build -f backend/Dockerfile --target runtime -t yanemedia-test:public .
docker build -t yanemedia-test:contracts backend/tests
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=api.telegram.org \
  -addext subjectAltName=DNS:api.telegram.org,DNS:fcm.googleapis.com -addext basicConstraints=CA:FALSE \
  -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null
db=$(docker run --rm -d --network none --tmpfs /var/lib/postgresql \
  --add-host api.telegram.org:127.0.0.1 --add-host fcm.googleapis.com:127.0.0.1 \
  -e POSTGRES_USER=pilot -e POSTGRES_PASSWORD=pilot postgres:18.6-alpine \
  -c shared_preload_libraries=pg_stat_statements)
for i in {1..30}; do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U pilot >/dev/null; then break; fi
  sleep 1
done
docker exec "$db" pg_isready -h 127.0.0.1 -U pilot
docker run --rm --network "container:$db" --tmpfs /fixture -v "$work:/tls:ro" \
  -e NODE_ENV=test -e DATABASE_URL=postgresql://pilot:pilot@127.0.0.1:5432/pilot \
  yanemedia-test:contracts node "$suite.cjs"

if [[ $suite == migrations ]]; then
  # PostgreSQL can rewrite casts in CHECK expressions on restore.
  # Compare restored schemas after the same dump/restore cycle.
  for source in pilot upgrade; do
    docker exec "$db" createdb -U pilot "${source}_copy"
    docker exec "$db" pg_dump -U pilot -Fc "$source" |
      docker exec -i "$db" pg_restore -U pilot --exit-on-error --single-transaction -d "${source}_copy"
  done
  docker run --rm --network "container:$db" \
    -e DATABASE_URL=postgresql://pilot:pilot@127.0.0.1:5432/upgrade_copy \
    yanemedia-test:public db-migrate migrations | grep -Fx 'Applied 0 migrations'
  [[ $(docker exec "$db" psql -U pilot -At -d upgrade_copy -c 'select display_name from users') == Before ]]
  for name in pilot fresh upgrade pilot_copy upgrade_copy; do
    docker exec "$db" pg_dump -U pilot --schema-only --no-owner --restrict-key=fixture "$name" >"$work/$name.sql"
    reference=pilot
    if [[ $name == *_copy ]]; then reference=pilot_copy; fi
    diff -u "$work/$reference.sql" "$work/$name.sql"
  done
fi
