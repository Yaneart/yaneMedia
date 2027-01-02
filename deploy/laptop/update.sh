#!/usr/bin/env bash
set -euo pipefail
umask 077

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd -- "$script_dir/../.."
compose=("$script_dir/compose.sh")
export GIT_SSH_COMMAND='ssh -o BatchMode=yes'

check_http() {
  local path
  for path in /api/v1/health/ready / /api/v1/media/home/featured /reactions/love.png; do
    curl -fsS --retry 40 --retry-all-errors --retry-delay 2 --max-time 10 \
      "http://127.0.0.1:8080$path" -o /dev/null
  done
}

if [[ ! -f "$script_dir/run/turn.conf" || ! -s "$script_dir/run/turn.conf" ]]; then
  echo "Подготовьте deploy/laptop/run/turn.conf по инструкции в docs/deployment.md." >&2
  exit 1
fi

if [[ ${1:-} == --check && $# == 1 ]]; then
  "${compose[@]}" config --quiet
  "${compose[@]}" ps
  git ls-remote --exit-code origin refs/heads/main
  check_http
  echo 'Compose, Git и локальный HTTP доступны.'
  exit 0
fi
if (( $# != 0 )); then
  echo "Использование: $0 [--check]" >&2
  exit 2
fi

exec 9>.git/laptop-update.lock
flock -n 9 || { echo 'Обновление уже запущено.' >&2; exit 1; }

if [[ $(git branch --show-current) != main || -n $(git status --porcelain) ]]; then
  echo 'Для обновления нужна ветка main без локальных изменений.' >&2
  exit 1
fi
git fetch origin main
if ! git merge-base --is-ancestor HEAD FETCH_HEAD; then
  echo 'В локальной main есть коммиты, которых нет в origin/main.' >&2
  exit 1
fi
git merge --ff-only FETCH_HEAD
"${compose[@]}" config --quiet
install -d -m 700 "$script_dir/run"
"${compose[@]}" build backend frontend

# Validate the new image and bind mounts while the previous owner still serves.
"${compose[@]}" run --no-deps --pull never --rm --interactive=false -T backend sh -ec '
  case "$AUTH_PROXY_KEY" in
    *[!0-9a-fA-F]*) echo "Invalid AUTH_PROXY_KEY" >&2; exit 1 ;;
  esac
  test "${#AUTH_PROXY_KEY}" = 64 || { echo "Expected 64 hex digits in AUTH_PROXY_KEY" >&2; exit 1; }
  for file in /run/media-egress/turn.conf migrations/meta/_journal.json migrations/*.sql; do
    test -r "$file" || { echo "Cannot read $file" >&2; exit 1; }
  done
  for dir in "$MEDIA_ASSETS_ROOT" "$PROFILE_ASSETS_ROOT" "$PLAYBACK_AD_VIDEOS_ROOT"; do
    blocked=$(find "$dir" -type d ! \( -readable -writable -executable \) -print -quit)
    test -z "$blocked" || { echo "Storage permissions: $blocked" >&2; exit 1; }
  done
'

# Do not restart a writer on failure. A retry takes another dump before migration.
"${compose[@]}" stop frontend backend
backup_root="$HOME/yanemedia-backup"
mkdir -p -- "$backup_root"
backup_dir=$(mktemp -d -- "$backup_root/update-$(date +%F)-XXXXXX")
dump="$backup_dir/postgres.dump"
trap 'rm -f -- "$dump.partial"; rmdir --ignore-fail-on-non-empty -- "$backup_dir"' EXIT
"${compose[@]}" exec -T postgres pg_dump -U yanemedia -d yanemedia -Fc > "$dump.partial"
"${compose[@]}" exec -T postgres pg_restore -l < "$dump.partial" > /dev/null
mv -- "$dump.partial" "$dump"
trap - EXIT
printf 'Копия PostgreSQL: %s\n' "$dump"

"${compose[@]}" run --no-deps --pull never --rm --interactive=false -T backend db-migrate migrations
for service in happ media-direct; do
  "${compose[@]}" up -d --no-deps --no-build "$service" ||
    printf 'Не удалось запустить необязательный сервис %s.\n' "$service" >&2
done
"${compose[@]}" up -d --no-deps --no-build --wait --wait-timeout 60 backend frontend turn
check_http
# Keep this dump and the two most recent previous deployment dumps.
find "$backup_root" -mindepth 2 -maxdepth 2 -type f \
  -path '*/update-????-??-??-??????/postgres.dump' ! -samefile "$dump" -printf '%T@ %p\0' |
  sort -znr | tail -z -n +3 |
  while IFS= read -r -d '' entry; do
    old_dump=${entry#* }
    rm -- "$old_dump"
    rmdir --ignore-fail-on-non-empty -- "${old_dump%/*}"
  done

printf 'Обновление завершено. Версия: %s\n' "$(git rev-parse --short HEAD)"
