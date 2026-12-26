#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

dev_compose() {
  docker compose --env-file /dev/null -p yanemedia-dev -f compose.dev.yaml "$@"
}

case "${1:-}" in
  up)
    dev_compose up --build -d --wait --wait-timeout 120
    echo 'yaneMedia Public DEV — http://localhost:5173'
    ;;
  catalog)
    shift
    dev_compose exec -T backend node dist-public/scripts/sync-editorial-catalog.js "$@"
    ;;
  logs) dev_compose logs --tail 100 -f ;;
  ps) dev_compose ps ;;
  down) dev_compose down ;;
  *) echo 'Usage: ./scripts/dev.sh up|logs|ps|catalog [--dry-run]|down' >&2; exit 2 ;;
esac
