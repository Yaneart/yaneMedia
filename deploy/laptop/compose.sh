#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd -- "$script_dir/../.."
compose=(docker compose -p yanemedia -f compose.yaml -f compose.public.yaml -f "$script_dir/compose.yaml")

# Check the resolved model so profiles from the project .env are covered too.
services=$("${compose[@]}" config --services)
while IFS= read -r service; do
  case "$service" in
    postgres|backend|frontend|happ|media-direct|turn) ;;
    *) echo "Unexpected Laptop service '$service'. Check COMPOSE_PROFILES and .env." >&2; exit 2 ;;
  esac
done <<< "$services"

exec "${compose[@]}" "$@"
