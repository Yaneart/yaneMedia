#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd -- "$script_dir/../.."
exec docker compose -p yanemedia -f compose.yaml -f compose.public.yaml -f "$script_dir/compose.yaml" "$@"
