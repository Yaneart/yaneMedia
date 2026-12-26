# Sourced in a subshell by run.sh with its isolated PostgreSQL container.
[[ ${BASH_SOURCE[0]} != "$0" ]] || exit 1
cd ..
sql() {
  docker exec "$db" psql -XAtq -v ON_ERROR_STOP=1 -U pilot -d pilot -c "$1"
}

cargo build --locked -p yanemedia-server --bins
test_bin=$(cargo test --locked -p yanemedia-server --lib --no-run --message-format=json |
  node -e 'for (const line of require("fs").readFileSync(0,"utf8").trim().split("\n")) {
    const {executable} = JSON.parse(line);
    if (executable) console.log(executable);
  }')
url=postgresql://pilot:pilot@127.0.0.1:5432/pilot
network=(--network "container:$db")
clean=(env -i PATH=/usr/local/bin:/usr/bin:/bin PORT=3100 MEDIA_ASSETS_ROOT=/tmp FRONTEND_ORIGIN=http://localhost:5173)
sessions="select count(*) from pg_stat_activity where datname='pilot' and pid<>pg_backend_pid()"

for mode in home public; do
  echo "Checking PostgreSQL startup and shutdown for $mode"
  bin=$(realpath "${CARGO_TARGET_DIR:-target}/debug/yanemedia-$mode")
  app=$(docker run -d "${network[@]}" -v "$bin:/axum:ro" "$image" "${clean[@]}" \
    DATABASE_URL="$url" sh -ec '
      for bad in "bad-secret" "postgresql://pilot:bad-secret@127.0.0.1:5432/pilot"; do
        status=0
        timeout 8 env DATABASE_URL="$bad" /axum >/tmp/error 2>&1 || status=$?
        test "$status" = 1
        grep -Eq "invalid DATABASE_URL|PostgreSQL connection failed" /tmp/error
        if grep -Eq "bad-secret|postgresql://" /tmp/error; then exit 1; fi
      done
      exec /axum')
  trap 'docker rm -f "$app" >/dev/null 2>&1 || true' EXIT
  timeout 20 bash -c 'until docker logs "$1" 2>&1 | grep -q listening; do sleep .1; done' bash "$app"
  [[ $(sql "$sessions and state='idle' and query='select 1'") == 1 ]]
  docker kill --signal TERM "$app" >/dev/null
  [[ $(timeout 10 docker wait "$app") == 0 ]]
  docker logs "$app" 2>&1 | grep -q stopped
  docker rm "$app" >/dev/null
  trap - EXIT
  [[ $(sql "$sessions") == 0 ]]
  [[ $(sql "select count(*) from pg_tables where schemaname='public'") == 0 ]]
done

sql "alter database pilot set default_transaction_isolation = 'repeatable read'"
docker run --rm "${network[@]}" -v "$test_bin:/probe:ro" "$image" "${clean[@]}" \
  DATABASE_URL="$url" timeout 20 /probe --ignored --exact database::tests::transactions
[[ $(sql "select count(*) from probe") == 2 ]]
