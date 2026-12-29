#!/bin/sh
set -eu

build=false
check=false
for argument in "$@"; do
  case "$argument" in
    --build) build=true ;;
    --check) check=true ;;
    *) echo "Unknown argument: $argument" >&2; exit 2 ;;
  esac
done
project_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
set -- docker compose --project-directory "$project_root" -f "$project_root/compose.yaml"
"$@" config --quiet
if "$check"; then
  echo "Compose configuration is valid. No services changed."
  exit 0
fi
if "$build"; then "$@" up --build -d; else "$@" up -d; fi
echo "yaneMedia started."
