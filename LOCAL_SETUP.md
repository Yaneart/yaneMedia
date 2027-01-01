# Локальный запуск yaneMedia

Для разработки на ПК и ноутбуке используйте `./scripts/dev.sh up`. Этот стенд
не обновляет [рабочий сайт yanemedia.online](docs/deployment.md#ручная-пересборка-на-ноутбуке).

## Разработка рядом с работающим сервером

Запустите Docker с Compose 2.24.4 или новее. На Windows откройте Docker Desktop
и Git Bash, на Linux и macOS используйте терминал. Из корня репозитория выполните

```sh
./scripts/dev.sh up
```

Дождитесь ссылки [localhost:5173](http://localhost:5173). Для браузера используйте
именно `localhost`, этот адрес задан в CORS. Откройте главную и разделы фильмов,
сериалов и аниме. [Готовность API](http://localhost:3000/api/v1/health/ready)
должна показать `ready` и `torrent.status = disabled` для Public.

| Команда из корня | Результат |
| --- | --- |
| `./scripts/dev.sh up` | Собирает и запускает DEV, ожидает готовности PostgreSQL, Axum и Vite |
| `./scripts/dev.sh ps` | Показывает состояние трёх контейнеров DEV |
| `./scripts/dev.sh logs` | Следит за логами DEV. Ctrl+C завершает просмотр |
| `./scripts/dev.sh down` | Останавливает и удаляет контейнеры DEV, сохраняет БД и файлы в томах |

[Скрипт](scripts/dev.sh) фиксирует проект `yanemedia-dev` и использует только
[compose.dev.yaml](compose.dev.yaml). Порты 5173 и 3000 доступны на 127.0.0.1.
PostgreSQL доступен внутри сети DEV. Данные лежат в отдельных томах
`yanemedia-dev_database` и `yanemedia-dev_storage`. Не запускайте обычный
`docker compose up` для разработки. На ноутбуке он может заменить контейнеры
рабочего сайта. DEV не требует `backend/.env`. Для первой сборки нужны доступ к
GitHub, crates.io, npm и реестру образов, Docker с Linux-контейнерами x86-64
и несколько минут на компиляцию. Rust и libvips входят в сборку.

Vite подхватывает изменения в `frontend/src`. После изменения Rust, зависимостей,
каталога, настроек или миграций повторите `./scripts/dev.sh up`.
При старте контейнера `db-migrate drizzle` сверяет журнал, затем Node наполняет
тестовый каталог и запускается `yanemedia-public`. Для смены ветки остановите DEV.

В PowerShell с Docker Desktop для уже запущенного DEV можно вызвать те же
Linux CLI из корня репозитория. Аргументы путей относятся к контейнеру.

```powershell
docker compose -p yanemedia-dev -f compose.dev.yaml exec -T backend catalog-sync --dry-run
docker compose -p yanemedia-dev -f compose.dev.yaml exec -T backend catalog-cleanup
docker compose -p yanemedia-dev -f compose.dev.yaml exec -T backend avatar-cleanup
docker compose -p yanemedia-dev -f compose.dev.yaml exec -T backend probe-torrent-discovery --query North --rounds 1
docker compose -p yanemedia-dev -f compose.dev.yaml exec -T backend db-migrate drizzle
```

На свежем DEV все пять команд должны завершиться с кодом 0. Обе очистки
только показывают отчёт. Без настроенных каталогов раздач проба вернёт
пустой набор источников. После штатного старта мигратор выведет
`Applied 0 migrations`.

### Данные и внешние сервисы DEV

При отсутствии опубликованной редакции [скрипт каталога](scripts/dev-catalog.mjs)
добавляет восемь произведений с локальными тестовыми обложками. Учетные записи
и файлы рабочего сервера не копируются. Начните с гостевого режима. Почта,
Telegram и Web Push не настроены, регистрация с подтверждением по почте недоступна.
При старте Axum запрашивает новинки аниме у внешнего провайдера. Поиск,
детали и воспроизведение также могут обращаться к внешним сервисам.

Для проверки стартовых данных откройте сводки
[фильма по IMDb](http://localhost:3000/api/v1/media/catalog/imdb%3Att15239678)
и [аниме по AniList](http://localhost:3000/api/v1/media/catalog/anilist%3A154587).
Оба запроса должны вернуть HTTP 200. Подставьте полученный `data.mediaRef`
вместо последнего сегмента URL. Название должно совпасть.

Для полной редакции при необходимости задайте отдельный ключ TMDB через
переменную окружения `DEV_TMDB_API_KEY` перед `./scripts/dev.sh up`. Затем выполните
`./scripts/dev.sh catalog` при работающем стенде. Команда запускает обычную
[синхронизацию каталога](CATALOG_ASSETS_GUIDE.md) внутри DEV. Нужен доступ к
провайдерам. Успешная публикация заменит стартовую подборку только в DEV.
Файлы `backend/.env` и `frontend/.env` для этого стенда не нужны.

## Торренты через yaneCompanion

- Настройки поиска раздач через JacRed и Knaben описаны в [руководстве по поиску](docs/torrent-discovery.md).

Установите yaneCompanion. Если адрес сайта ещё не настроен, укажите его HTTPS-адрес
в настройках помощника. На странице просмотра откройте вкладку «Торренты», нажмите
«Подключить yaneCompanion» и подтвердите подключение в приложении. Можно
найти раздачу или указать magnet-ссылку либо файл `.torrent`. После обновления страницы
или перезапуска помощника выберите раздачу снова, чтобы продолжить с сохранённой позиции.
Установщики для Windows и Linux доступны на [странице выпусков yaneCompanion](https://github.com/Yaneart/yaneCompanion/releases).

## Разработка

- [Frontend](frontend/README.md) — интерфейс на React и TypeScript, запуск через Vite.
- [Backend](docs/backend-architecture.md) — Axum, прежний NestJS и PostgreSQL.
