# Публичный сервер yaneMedia

Команды выполняйте в Bash из корня репозитория на Linux. Для локального
запуска используйте [инструкцию по установке](../LOCAL_SETUP.md).

[Обёртка Compose](../deploy/laptop/compose.sh) объединяет [базовый файл](../compose.yaml)
и [настройки ноутбука](../deploy/laptop/compose.yaml)
под именем проекта `yanemedia`. Она допускает только `postgres`, `backend`, `frontend`,
`happ`, `media-direct` и `turn`. Раздачи
воспроизводит [Companion](./companion.md) на устройстве зрителя.

Для разработки на этом же ноутбуке используйте `./scripts/dev.sh up`.
Все команды ниже относятся к рабочему сайту.

## Ручная пересборка на ноутбуке

Перед первым запуском или обновлением [настройте TURN](#голосовой-ретранслятор-turn).
Если `deploy/laptop/run/turn.conf` уже настроен, сохраните его.

Для уже настроенного `yanemedia.online` с включённым голосовым чатом
пересоберите текущую рабочую копию из корня репозитория.

```bash
./deploy/laptop/compose.sh up --build -d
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

1. Подготовьте Docker Compose с поддержкой `!reset` и `!override`.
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
   `yanemedia_laptop-caddy-data`. PostgreSQL и backend не публикуют порты хоста.
3. Настройте [выход в интернет](#выход-в-интернет). Проверьте владельца каталога
   сокетов. Для чистой установки запустите сервисы в следующем порядке.

```bash
install -d -m 700 deploy/laptop/run
./deploy/laptop/compose.sh config --services
./deploy/laptop/compose.sh build backend frontend
./deploy/laptop/compose.sh up -d --wait postgres
./deploy/laptop/compose.sh up -d happ media-direct turn
./deploy/laptop/compose.sh run --rm --no-deps -T backend npm run db:migrate
./deploy/laptop/compose.sh up -d --wait backend frontend
```

При восстановлении существующей базы загрузите дамп в пустую БД до миграций.
Для наполнения нового каталога см. [руководство по подборкам](../CATALOG_ASSETS_GUIDE.md).

### Миграции Rust на стенде

В Public, update.sh и DEV схему по-прежнему меняет только Drizzle. Для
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
создаёт дамп PostgreSQL, проверяет его оглавление и применяет миграции.
Затем он пытается запустить оба прокси, обновляет backend, frontend и TURN и повторяет
HTTP-проверку. Ошибка запуска прокси даёт предупреждение. Если обновление
прервалось после fast-forward, проверьте версию контейнеров и состояние миграций
перед повтором. Автоматического отката базы нет.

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
`./deploy/laptop/compose.sh up -d --no-deps --wait backend turn`.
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

Скрипт обновления хранит три последних автоматических дампа в
`~/yanemedia-backup/update-*/postgres.dump`. Перед крупными изменениями
приостановите запись в базу и файлы на всё время копирования. Оставьте PostgreSQL
запущенным. Сверьте наличие всех трёх каталогов с монтированиями backend.

```bash
(
  set -eu
  umask 077
  mkdir -p "$HOME/yanemedia-backup"
  backup=$(mktemp -d "$HOME/yanemedia-backup/manual-$(date +%F)-XXXXXX")
  git rev-parse HEAD > "$backup/revision"
  ./deploy/laptop/compose.sh exec -T postgres pg_dump -U yanemedia -d yanemedia -Fc > "$backup/postgres.dump"
  ./deploy/laptop/compose.sh exec -T postgres pg_restore -l < "$backup/postgres.dump" > /dev/null
  tar -czf "$backup/assets.tar.gz" storage/media-assets storage/profile-assets storage/playback-ad-videos
  tar -tzf "$backup/assets.tar.gz" > /dev/null
  cp backend/.env "$backup/backend.env"
  tar --exclude=deploy/laptop/run -czf "$backup/laptop.tar.gz" deploy/laptop
  if test -f deploy/laptop/run/turn.conf; then cp -a deploy/laptop/run/turn.conf "$backup/"; fi
  if test -d deploy/laptop/run/indexnow; then cp -a deploy/laptop/run/indexnow "$backup/"; fi
  if test -d docs/development; then cp -a docs/development "$backup/"; fi
  printf '%s\n' "$backup"
)
```

Храните копию с секретами и пользовательскими данными отдельно от сервера
в защищённом месте. Отдельно сохраните параметры окружения Compose и данные
тома Caddy. Сокеты создаются заново при старте прокси.

Проверяйте восстановление на изолированном хосте без публичного трафика.
Возьмите ревизию из `revision`, восстановите `backend/.env`, распакуйте
`assets.tar.gz` из корня проекта, сверив владельца и права. Сравните
`laptop.tar.gz` с конфигурацией этой ревизии. Верните файлы IndexNow при наличии.
Восстановите `deploy/laptop/run/turn.conf` с правами 600
перед запуском backend и TURN.
Запустите только PostgreSQL по инструкции первого запуска. Задайте `backup`
путём к копии и выполните для новой пустой базы:

```bash
./deploy/laptop/compose.sh exec -T postgres pg_restore --exit-on-error --single-transaction -U yanemedia -d yanemedia < "$backup/postgres.dump"
```

Завершите запуск, проверьте API, каталог и пользовательские файлы.
Проверка оглавления дампа сама по себе не подтверждает успешное восстановление.
