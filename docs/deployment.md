# Публичный сервер yaneMedia

Команды выполняйте в Bash из корня репозитория на Linux. Для локального
запуска используйте [инструкцию по установке](../LOCAL_SETUP.md).

[Обёртка Compose](../deploy/laptop/compose.sh) объединяет [базовый файл](../compose.yaml)
и [настройки ноутбука](../deploy/laptop/compose.yaml)
под именем проекта `yanemedia`. Она допускает только `postgres`, `backend`, `frontend`,
`happ`, `media-direct` и `turn`. Раздачи
воспроизводит [Companion](./companion.md) на устройстве зрителя.

Для разработки на этом же ноутбуке используйте `./scripts/dev.sh up`.
Новая поставка использует Rust. До согласованного переключения оставьте
рабочий сайт на прежней ревизии NestJS. Все команды ниже репетируйте только
на отдельном хосте с изолированными данными, тестовыми секретами, без
публичного трафика и реальных отправок. Обновление из старой ревизии запускает
старый скрипт, который вызывает npm. Для первого перехода используйте порядок
установки после остановки старого владельца и проверки восстановления.

## Ручная пересборка на ноутбуке

Перед первым запуском или обновлением [настройте TURN](#голосовой-ретранслятор-turn).
Если `deploy/laptop/run/turn.conf` уже настроен, сохраните его.

Для уже настроенного стенда Axum с голосовым чатом
пересоберите текущую рабочую копию из корня репозитория.

```bash
./deploy/laptop/compose.sh up --build -d --wait
```

Для полной остановки сайта вместе с TURN выполните `./deploy/laptop/compose.sh down`.
Обёртка выбирает файлы Compose, фиксирует
имя проекта и проверяет список сервисов. Обычный `docker compose up` читает
только базовую конфигурацию и может заменить рабочие контейнеры локальными.
Ручная пересборка не получает код из Git, не создаёт резервную копию и не
применяет миграции. Для обновления из `main` см. [обновление](#обновление).

## Первый переход со старой папки docs

После публикации документации в `origin/main` проверьте сервер **до обновления**.
Старые игнорируемые файлы могут отсутствовать в выводе обычного `git status`.
Автоматический дамп базы их не сохраняет.

```bash
git branch --show-current
git status --short --ignored -- docs
git ls-files -- docs
git fetch origin main
git ls-tree -r --name-only FETCH_HEAD -- docs
```

Убедитесь, что выбрана `main`, а в полученной версии есть `docs/deployment.md`.
Если `git ls-files -- docs` уже показывает файлы, оставьте каталог на месте.
Сохраните локальные изменения отдельно и разберите их перед обновлением.

Только для старой **полностью неотслеживаемой** папки выполните следующий блок.
Он перемещает её целиком в отдельный каталог вне рабочей копии. Сохраните выведенный путь.

```bash
(
  set -eu
  tracked=$(git ls-files -- docs)
  test -z "$tracked" && test -d docs && test ! -L docs || exit 1
  git cat-file -e FETCH_HEAD:docs/deployment.md
  umask 077
  mkdir -p "$HOME/yanemedia-backup"
  saved=$(mktemp -d "$HOME/yanemedia-backup/docs-XXXXXXXX")
  printf '%s\n' "$saved"
  mv -- docs "$saved/docs"
)
```

Выполните [обычное обновление](#обновление) и сравните новую папку со старой
через `diff -ru "$saved/docs" docs`, предварительно задав `saved` выведенным путём.
Код 1 означает различия. Общие инструкции правьте через Git. Личные записи
из старого `laptop-server.md`, команды доступа и задачи объедините вручную
в `docs/development/`. Этот каталог исключён из Git и требует отдельной копии.
Не копируйте старую папку поверх новой. Проверьте `git status --short` и
`git check-ignore -v docs/development/roadmap.md`. Храните исходную копию до сверки.

## Первый запуск на новом сервере

1. На Linux x86-64 подготовьте Docker Compose с поддержкой `!reset` и `!override`.
   Если файла `backend/.env` ещё нет, выполните `cp backend/.env.example backend/.env`.
   Укажите `TMDB_API_KEY` для каталога. Дополнительные источники используют
   `KODIK_API_KEY`, `VEOVEO_API_KEY` и `FILMIX_API_KEY`. Для Filmix проверьте
   `FILMIX_API_BASE_URL`, по умолчанию токен передаётся по HTTP без TLS.
   Сверьте [почту](../backend/README.md#почта-на-публичном-сервере), Telegram,
   push и ключи провайдеров. Секреты храните вне Git.
   До запуска контейнеров [настройте TURN](#голосовой-ретранслятор-turn).
2. Направьте DNS A на публичный IPv4 и пробросьте TCP 80 и 443 на сервер.
   При смене адреса сверьте [Caddyfile](../deploy/laptop/Caddyfile),
   `FRONTEND_ORIGIN`, `VITE_API_BASE_URL` и разрешённый HTTPS origin Companion.
   Caddy обслуживает статику, включая иконки реакций в `/reactions/*`,
   передаёт API и страницы в backend, перенаправляет
   старый IP с сохранением URI. Сертификаты и данные ACME хранятся в томе
   `yanemedia_laptop-caddy-data`. PostgreSQL и API не публикуют 5432 и 3000.
   Caddy делит сеть с backend, поэтому Docker показывает порты 80, 443 и
   локальный 8080 у backend. API на 3000 и шаблон на 8081 доступны только
   на loopback этой пары. Пересоздавайте оба контейнера вместе.
3. Настройте [выход в интернет](#выход-в-интернет). Проверьте владельца каталога
   сокетов. UID и GID backend и прокси по умолчанию 1000. Если они отличаются,
   задайте MEDIA_EGRESS_UID и MEDIA_EGRESS_GID в корневом `.env` по выводу
   `id -u` и `id -g`. Владельцу необходимы чтение turn.conf, доступ к сокетам,
   чтение и запись во всех трёх деревьях storage, включая старые файлы.
   Сначала проверьте права на копии. Не расширяйте доступ для всех пользователей.
4. Для чистой установки создайте отдельный ключ входа. Если корневой `.env`
   существует, добавьте только отсутствующие параметры вручную. Не передавайте
   ключ в Vite, Git или логи. Caddy и Axum должны получить одинаковое значение.
   Для сборки нужны GitHub, crates.io, реестры Docker и npm.

```bash
(
  set -euC
  umask 077
  key=$(openssl rand -hex 32)
  printf 'AUTH_PROXY_KEY=%s\n' "$key" > .env
)
```

После подготовки ключа выполните блок целиком. При сбое мигратора запуск
сервиса прервётся. Сверьте журнал и устраните причину до повтора.

```bash
(
  set -eu
  install -d -m 700 deploy/laptop/run storage/media-assets/{posters,backdrops} storage/profile-assets storage/playback-ad-videos
  ./deploy/laptop/compose.sh config --services
  ./deploy/laptop/compose.sh build backend frontend
  ./deploy/laptop/compose.sh up -d --wait postgres
  ./deploy/laptop/compose.sh up -d happ media-direct turn
  ./deploy/laptop/compose.sh run --rm --no-deps -T backend db-migrate drizzle
  ./deploy/laptop/compose.sh up -d --wait backend frontend
)
```

При восстановлении существующей базы загрузите дамп в пустую БД до миграций.
До первой публикации каталога запрос `/api/v1/media/home/featured` возвращает
503 и проверка обновления не проходит. Выполните [публикацию подборок](../CATALOG_ASSETS_GUIDE.md)
перед первым обновлением.

### Миграции Rust на стенде

В новой поставке и DEV миграции применяет только `db-migrate` из образа backend. Для
[репетиции](../backend/test/contracts/README.md#миграции-b10-02) на отдельной
копии с проверенным `DATABASE_URL` из окружения запустите из корня проекта

```bash
cargo run --locked -p yanemedia-server --bin db-migrate -- backend/drizzle
```

[Исполнитель](../server/src/bin/db-migrate.rs) принимает доверенный каталог
релиза с SQL и meta/_journal.json версии 7. Нужны CONNECT и CREATE в базе,
права на создание объектов в public, изменение существующих объектов, данных
и журнала drizzle (на стенде роль владельца БД и объектов без суперпользователя).
Не запускайте два разных инструмента вместе. Блокировка PostgreSQL (725134, 10)
сериализует только Rust. Ожидание каждой блокировки ограничено 30 секундами.

Команда сверяет время и SHA-256 исходных файлов по порядку записей в журнале.
Git сохраняет SQL с LF. Если старая установка применяла CRLF, хеши могут
отличаться. При расхождении остановите обновление и сверьте дамп и исходные
файлы релиза, включая окончания строк. Не переписывайте журнал.

Все новые SQL и записи журнала выполняются одной транзакцией. Допустимы
только транзакционные SQL без собственного управления транзакцией. При ошибке
код выхода 1. Устраните причину и повторите запуск на копии. После обрыва
соединения при фиксации повторный запуск сверит результат по журналу.
Пропуски номеров serial после отката допустимы. Успех даёт код 0 и число
применённых миграций. Возврат к Drizzle не отменяет уже зафиксированные SQL.

## Обновление

[Скрипт обновления](../deploy/laptop/update.sh) предполагает работающий PostgreSQL,
чистую ветку `main` и доступ к Git без интерактивного ввода.

```bash
./deploy/laptop/update.sh --check
git status --short
./deploy/laptop/update.sh
```

`--check` проверяет Compose, доступ к `origin/main`, главную страницу, подборки
и иконку реакции по локальному HTTP. Чистоту ветки проверяет сам запуск обновления.
Скрипт блокирует параллельный запуск, выполняет fast-forward, собирает образы,
проверяет ключ, доступ к каталогам хранилищ, миграциям и turn.conf, останавливает Caddy
и backend, создаёт дамп PostgreSQL, проверяет оглавление и применяет миграции.
Затем он пытается запустить оба прокси, обновляет backend, frontend и TURN
и повторяет HTTP-проверку. Ошибка запуска прокси даёт предупреждение.

Заранее предупредите участников комнат, остановите ручные команды записи
и дождитесь завершения активных запросов. После старта Axum доступны health
и readiness. Остальные маршруты отвечают 503 с Retry-After первую минуту,
[длинные ограничения](backend-architecture.md#вход-и-смена-процесса-public)
действуют 600 секунд. Это касается также аварийного перезапуска.

Если обновление
прервалось после fast-forward, проверьте версию контейнеров и состояние миграций
перед повтором. При ошибке дампа или миграции API и Caddy остаются
остановлены. Сохраните первый дамп отдельно, устраните причину, повторите
обновление и проверьте readiness, вход, каталог и файлы. Ошибка HTTP после
запуска может означать, что новый процесс уже принимает запись. Остановите
его до возврата прежнего владельца. Автоматического отката базы нет.

## Выход в интернет

`happ` связывает сокет `happ.sock` с HTTP-прокси Happ на `127.0.0.1:10809`.
`media-direct` использует `direct.sock`, физический интерфейс и Cloudflare DNS
over HTTPS. Для другого интерфейса задайте `MEDIA_EGRESS_INTERFACE`, для другого
владельца сокетов — `MEDIA_EGRESS_UID` и `MEDIA_EGRESS_GID` в окружении Compose.
После восстановления создайте каталог `run` с правами 700 до запуска контейнеров.

При сетевой ошибке или задержке заголовков backend может перейти на прямой
маршрут. Для обычного запроса порог составляет 900 мс, для поиска источников
видеопровайдеров — 1,9 с, для [изображений](./backend-architecture.md) — 3 с.
После успешного обхода повторная проба Happ для этого origin возможна через
15 секунд при следующем запросе. Встроенные плееры и потоки браузер получает
по адресам провайдеров.

## Голосовой ретранслятор TURN

Для [голоса в комнате](./watch-party.md#чат-реакции-и-голос) используется
отдельный сервис coturn. Закрепите адрес ноутбука на роутере и направьте
на него TCP и UDP 3478, а также UDP 25000–25031 без замены номеров портов.
В Compose заданы адреса ноутбука и публичного интерфейса роутера. При смене
сети проверьте `TURN_LAN_IP`, `TURN_PUBLIC_IP` и `MEDIA_EGRESS_INTERFACE`.
Сокеты coturn привязаны к физическому интерфейсу. На маршруты браузеров
это не влияет. Диапазон рассчитан на 32 одновременных выделения портов,
поэтому число доступных звонков зависит от количества участников и соединений.

Один раз создайте общий секрет. Не публикуйте его в клиентской сборке или логах.
Команда откажется перезаписать уже существующий файл.

```bash
install -d -m 700 deploy/laptop/run
(
  set -euC
  umask 077
  key=$(openssl rand -hex 32)
  printf 'static-auth-secret=%s\n' "$key" > deploy/laptop/run/turn.conf
)
```

В `backend/.env` задайте обе переменные. Имя хоста должно указывать на
публичный адрес роутера.

```dotenv
TURN_HOST=yanemedia.online
TURN_CONFIG_FILE=/run/media-egress/turn.conf
```

На работающем сервере примените настройки командой
`./deploy/laptop/compose.sh up -d --no-deps --wait backend frontend turn`.
Перезапуск завершит текущие комнаты. После обновления сайта заново войдите
в голосовой чат из двух сетей. Проверьте звук в обе стороны и маршрут в
настройках голоса. Для диагностики контейнера используйте
`./deploy/laptop/compose.sh logs --tail=30 turn`.
Без обеих переменных backend поддерживает прямые звонки без ретранслятора.

## Диагностика

```bash
./deploy/laptop/compose.sh ps
./deploy/laptop/compose.sh logs --tail=80 frontend backend happ media-direct turn
curl -fsS -o /dev/null http://127.0.0.1:8080/
curl -fsS -o /dev/null http://127.0.0.1:8080/reactions/love.png
curl -fsS http://127.0.0.1:8080/api/v1/health
curl -fsS -o /dev/null http://127.0.0.1:8080/api/v1/media/home/featured
curl -fsS --proxy http://127.0.0.1:10809 --noproxy '' https://api.ipify.org
test -S deploy/laptop/run/happ.sock
test -S deploy/laptop/run/direct.sock
```

Порт 8080 доступен только на loopback. Отдельно через мобильную сеть проверьте
HTTPS, поиск, постеры и перенаправления `/install/yane.deb` и `/install/yane.pkg.tar.zst`.
[Скрипт сборки](../frontend/scripts/companion-redirects.ts) берёт адреса пакетов
из конфигурации frontend. При смене origin заново войдите и подтвердите сопряжение.

### Служебные команды на стенде

Пять HTTP-проб запускайте из корня с Node.js 24 без установки зависимостей
backend. Раньше это были npm-команды `probe:имя`. Задайте адрес отдельного
стенда с префиксом API. По умолчанию используется `http://localhost:3000/api/v1`.
Запросы могут обращаться к поставщикам, менять реестр и прогревать кеш.

```bash
export DISCOVERY_PROBE_BASE_URL=http://127.0.0.1:3100/api/v1
export MEDIA_PROBE_BASE_URL="$DISCOVERY_PROBE_BASE_URL"
node scripts/probes/probe-discovery.mjs
node scripts/probes/probe-media-providers.mjs
node scripts/probes/probe-media-platform.mjs
node scripts/probes/probe-kodik-coverage.mjs
MEDIA_PROBE_IDS=21,20 MEDIA_PROBE_CONCURRENCY=2 node scripts/probes/probe-anime-matrix.mjs
```

Первая проба использует DISCOVERY_PROBE_BASE_URL, остальные — MEDIA_PROBE_BASE_URL.
Каждая печатает JSON по строкам. Код 0 означает выполнение критерия пробы,
1 — ошибку. Аргументы командной строки не принимаются.

- Discovery и providers проверяют HTTP для главной, каталога и поиска либо
  карточек и доступности. Число источников и деградацию смотрите в отчёте.
- Platform проверяет пагинацию, совпадение ссылок, источники и сводки.
- Kodik выводит покрытие по типам. Для успеха нужен Kodik у One Piece.
- Anime проверяет карточки и координаты серий. Отсутствие прямого видео
  допустимо. Без списка ID проверяется вся матрица, по умолчанию в два потока.
  Используйте ID из [списка](../scripts/probes/probe-anime-matrix.mjs)
  через запятую и положительное целое число одновременных проверок.

Для [раздач](torrent-discovery.md#диагностика) используйте Rust CLI напрямую.
[Публикация и очистка каталога](../CATALOG_ASSETS_GUIDE.md#rust-на-изолированном-стенде)
и [очистка аватаров](backend-architecture.md#аватары-и-рамки)
работают с отдельной БД и копиями файлов. Запускайте одну команду за раз.
До перехода Public команды в контейнере NestJS остаются у прежнего владельца.
Не запускайте удаление на рабочем сервере до проверки восстановления.

## Резервная копия и восстановление

Три последних автоматических дампа в `~/yanemedia-backup/update-*/postgres.dump`
содержат только PostgreSQL. Для полного снимка Laptop нужны также три хранилища,
конфигурация и том Caddy. Ниже команды Bash из корня проекта для Docker Compose
на Linux. Заранее подготовьте образ `debian:bookworm-slim` с GNU tar, свободное
место и защищённое хранилище вне сервера. Запишите время начала остановки,
окончания копирования, начала восстановления, готовности API и успешного входа.

### Согласованный снимок

Сверьте Docker context, ревизию работающей поставки, образы и реальные монтирования
с Compose. Сохраните доступ к этим образам и исходникам, включая локальные
изменения. Пример рассчитан на стандартные пути без символьных ссылок, оба
файла окружения и настроенный TURN. При отличиях сначала уточните источники.
Предупредите участников комнат, закройте внешний вход, дождитесь завершения
запросов, остановите обновления, внешние задания, CLI и другие процессы записи.
Не возобновляйте их до завершения всего снимка. При ошибке оставьте запись
закрытой, устраните причину и повторите в новом каталоге.

```bash
(
  set -euo pipefail
  umask 077
  c=./deploy/laptop/compose.sh
  mkdir -p "$HOME/yanemedia-backup"
  backup=$(mktemp -d "$HOME/yanemedia-backup/manual-$(date +%F)-XXXXXX")
  git rev-parse HEAD > "$backup/revision"
  "$c" config > "$backup/resolved.yaml"
  "$c" images > "$backup/images.txt"
  "$c" stop frontend
  "$c" stop backend turn happ media-direct
  test "$("$c" ps --services --status running)" = postgres
  test "$("$c" exec -T postgres psql -U yanemedia -Atc \
    "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
     AND backend_type='client backend' AND pid<>pg_backend_pid()")" = 0
  "$c" exec -T postgres pg_dump -U yanemedia -d yanemedia -Fc > "$backup/postgres.dump"
  "$c" exec -T postgres pg_restore -l < "$backup/postgres.dump" > /dev/null
  tar -czf "$backup/assets.tar.gz" storage/media-assets storage/profile-assets storage/playback-ad-videos
  tar -tzf "$backup/assets.tar.gz" > /dev/null
  cp .env "$backup/compose.env"
  cp backend/.env "$backup/backend.env"
  tar --exclude=deploy/laptop/run -czf "$backup/laptop.tar.gz" deploy/laptop
  cp deploy/laptop/run/turn.conf "$backup/"
  if test -d deploy/laptop/run/indexnow; then cp -a deploy/laptop/run/indexnow "$backup/"; fi
  if test -d docs/development; then cp -a docs/development "$backup/"; fi
  docker run --rm --network none --volumes-from "$("$c" ps -aq frontend):ro" \
    debian:bookworm-slim tar -C /data -czf - . > "$backup/caddy.tar.gz"
  tar -tzf "$backup/caddy.tar.gz" > /dev/null
  (cd "$backup" && find . -type f ! -path ./SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)
  printf '%s\n' "$backup"
)
```

Защитите копию и контрольную сумму списка файлов отдельно. Внутри есть ключи TLS,
пароли, данные пользователей и раскрытые переменные Compose. Сокеты прокси
создаются заново. Для запуска исходной версии верните прежних владельцев
по инструкции запуска этой ревизии, проверьте их перед открытием входа.

### Восстановление на отдельном хосте

Исключите доступ к рабочим сетям, почте, ботам, push и внешним API до запуска
любых контейнеров. Используйте отдельный Docker daemon без проекта `yanemedia`,
новые тома и чистую копию ревизии из `revision`. Обёртка фиксирует имя проекта,
второй каталог на том же хосте сам по себе не изолирует данные.
Подготовьте исходные образы локально. Задайте `backup` абсолютным путём
к доверенной копии. Проверьте список до распаковки.

```bash
(
  set -eu
  (cd "$backup" && sha256sum -c SHA256SUMS)
  test "$(git rev-parse HEAD)" = "$(cat "$backup/revision")"
  install -m 600 "$backup/compose.env" .env
  install -m 600 "$backup/backend.env" backend/.env
  tar -xzf "$backup/laptop.tar.gz"
  install -d -m 700 deploy/laptop/run
  mkdir -p deploy/laptop/run/indexnow
  install -m 600 "$backup/turn.conf" deploy/laptop/run/turn.conf
  if test -d "$backup/indexnow"; then cp -a "$backup/indexnow/." deploy/laptop/run/indexnow/; fi
  tar -xzpf "$backup/assets.tar.gz"
)
```

Сверьте UID/GID и доступ на чтение и запись внутри трёх каталогов для backend,
чтение turn.conf для TURN. Сравните результат `./deploy/laptop/compose.sh config`
с `resolved.yaml` в закрытом окружении, учтите переменные оболочки, пути и
ограничения стенда. Не публикуйте вывод. Создайте контейнеры без запуска
приложения, верните данные Caddy в пустой том и загрузите дамп в пустую БД
до миграций. При ошибке разберите причину и повторите на новых томах.

```bash
(
  set -eu
  c=./deploy/laptop/compose.sh
  "$c" create --no-build --pull never frontend
  docker run --rm -i --pull never --network none --volumes-from "$("$c" ps -aq frontend)" \
    debian:bookworm-slim tar -C /data -xzpf - < "$backup/caddy.tar.gz"
  "$c" up -d --no-build --pull never --wait postgres
  "$c" exec -T postgres pg_restore --exit-on-error --single-transaction \
    -U yanemedia -d yanemedia < "$backup/postgres.dump"
)
```

### Приёмка и возврат

Сравните журнал `drizzle.__drizzle_migrations`, число записей и заранее
выбранные контрольные строки с исходными. Проверьте содержимое `/data`
до запуска Caddy. Запускайте только восстановленную версию с одним владельцем
записи. Для NestJS используйте команды его ревизии. Для Axum с подготовленными
образами выполните блок ниже. На той же ревизии ожидается ноль новых миграций.

```bash
(
  set -eu
  c=./deploy/laptop/compose.sh
  "$c" up -d --no-build --pull never happ media-direct turn
  "$c" run --rm --pull never --no-deps -T backend db-migrate drizzle
  "$c" up -d --no-build --pull never --wait backend frontend
)
```

1. Проверьте `/api/v1/health/ready` через Caddy. Учитывайте минутную паузу
   Axum и ограничения до 600 секунд. Войдите тестовой учётной записью,
   проверьте `/api/v1/auth/me` и прежнюю действующую сессию. Сверьте
   `mediaRef`, источник, эпизод и позицию в `/api/v1/continue-watching`.
   Без cookie ожидается 401. Не используйте реальные пароли на стенде.
2. Сверьте ссылки каталога на `media_assets`, пользователей на `profile_assets`
   и локальные URL из `playback_ad_settings.video_urls`. Проверьте наличие
   и контрольные суммы файлов. Откройте через API постер, аватар и ролик
   по сохранённым ссылкам, сравните байты, включая диапазон видео. Проверьте
   ключ IndexNow, если он настроен. При расхождении не открывайте трафик
   и не запускайте очистку.

Если после снимка запись возобновлялась, снова закройте вход и сделайте
**второй полный снимок** в отдельном каталоге. Сохраните оба до приёмки.
При совместимой схеме верните прежнюю версию на текущих данных и файлах
с прежними владельцами заданий. Проверьте также запись и файл, появившиеся
после первого снимка. Смена маршрута не отменяет транзакций.

Если текущие данные повреждены или несовместимы, оставьте запись закрытой.
На копиях сравните оба состояния, выделите исправные изменения, включая
удаления, связанные строки и файлы. Перенесите их в восстановленную копию
с проверкой связей, конфликтов, последовательностей и уже отправленных
уведомлений. Повторите приёмку. Автоматического слияния нет. Изменения,
которых нет ни в одной доступной копии, такой способ не восстановит.
Согласуйте возможные потери до открытия доступа.
