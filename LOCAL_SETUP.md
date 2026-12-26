# Локальный запуск yaneMedia

## Разработка рядом с работающим сервером

На Linux и macOS из корня проекта с Docker Compose 2.24.4 или новее выполните

```sh
./scripts/dev.sh up
```

Дождитесь ссылки [localhost:5173](http://localhost:5173). Для браузера используйте
именно `localhost`, этот адрес задан в CORS. Откройте главную и разделы фильмов,
сериалов и аниме. [Готовность API](http://localhost:3000/api/v1/health/ready)
должна показать `ready` и `torrent.status = disabled` для Public.

| Команда из корня | Результат |
| --- | --- |
| `./scripts/dev.sh up` | Собирает и запускает DEV, ожидает готовности PostgreSQL, NestJS и Vite |
| `./scripts/dev.sh ps` | Показывает состояние трёх контейнеров DEV |
| `./scripts/dev.sh logs` | Следит за логами DEV. Ctrl+C завершает просмотр |
| `./scripts/dev.sh down` | Останавливает и удаляет контейнеры DEV, сохраняет БД и файлы в томах |

[Скрипт](scripts/dev.sh) фиксирует проект `yanemedia-dev` и использует только
[compose.dev.yaml](compose.dev.yaml). Порты 5173 и 3000 доступны на 127.0.0.1.
PostgreSQL доступен внутри сети DEV. Данные лежат в отдельных томах
`yanemedia-dev_database` и `yanemedia-dev_storage`. Не запускайте обычный
`docker compose up` или `scripts/start.sh` для разработки рядом с рабочим
сервером. Они могут заменить его контейнеры и подключают рабочие файлы.

Vite подхватывает изменения в `frontend/src`, NestJS пересобирает код из
`backend/src`, используемый точкой входа Public. После изменения зависимостей,
настроек или миграций повторите `down` и `up`. Миграции Drizzle применяются при
старте backend. После переключения ветки запущенные наблюдатели также увидят
изменения исходников. Перед переключением лучше остановить DEV.

### Данные и внешние сервисы DEV

При отсутствии опубликованной редакции [скрипт каталога](scripts/dev-catalog.mjs)
добавляет восемь произведений с локальными тестовыми обложками. Учетные записи
и файлы рабочего сервера не копируются. Начните с гостевого режима. Почта,
Telegram и Web Push не настроены, регистрация с подтверждением по почте недоступна.
При старте NestJS запрашивает новинки аниме у внешнего провайдера. Поиск,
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

## Быстрый старт

Нужен Docker с Compose **2.24.4 или новее**. Выполняйте команды из корня проекта, где лежит `compose.yaml`.

1. Скопируйте настройки:

   ```sh
   cp backend/.env.example backend/.env
   ```

2. В `backend/.env` укажите `TMDB_API_KEY` для каталога. Источники подключаются автоматически, если заданы их ключи `KODIK_API_KEY`, `VEOVEO_API_KEY` или `FILMIX_API_KEY` (токен устройства Filmix).

   По умолчанию API Filmix передаёт токен по HTTP без TLS. Адрес можно задать через `FILMIX_API_BASE_URL`. Для регистрации [настройте SMTP](backend/README.md#почта-на-публичном-сервере). Гостевой режим работает без почты.

3. Запустите приложение в режиме [Home или Public](#режимы-home-и-public). Для Home сначала выполните команду создания паролей TorrServer. Существующие пароли сохраняются.

   **Windows / PowerShell**

   ```powershell
   # Home
   powershell -NoProfile -ExecutionPolicy Bypass -File .\torrserver\init-secrets.ps1
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1 -Mode Home -Build

   # Или Public
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1 -Mode Public -Build
   ```

   **Linux / macOS**

   ```sh
   # Home
   sh torrserver/init-secrets.sh
   sh scripts/start.sh Home --build

   # Или Public
   sh scripts/start.sh Public --build
   ```

4. При первом запуске создайте таблицы и заполните подборки каталога:

   ```sh
   docker compose exec -T backend npm run db:migrate
   docker compose exec -T backend npm run catalog:sync
   ```

   Наполнение каталога требует доступа к внешним источникам данных. После обновлений проекта применяйте новые миграции командой `db:migrate`.

Откройте **[localhost:5173](http://localhost:5173)**. API доступен на [localhost:3000/api/v1](http://localhost:3000/api/v1).

## Режимы Home и Public

| Режим      | Как работает                                                                    |
| ---------- | ------------------------------------------------------------------------------- |
| **Home**   | Внешние источники и торрент-просмотр через TorrServer на вашем сервере.         |
| **Public** | Внешние источники и торрент-просмотр через yaneCompanion на устройстве зрителя. |

Скрипты запуска подбирают конфигурацию Compose для выбранного режима. Переключение сохраняет базу, файлы, секреты и тома Docker. Текущий просмотр прерывается.

- Подготовка сервера и паролей описана в [инструкции Home](torrserver/SETUP.md).
- Настройки поиска раздач через JacRed и Knaben описаны в [README бэкенда](backend/README.md#torrent).

В Public установите yaneCompanion. Если адрес сайта ещё не настроен, укажите его HTTPS-адрес
в настройках помощника. На странице просмотра откройте вкладку «Торренты», нажмите
«Подключить yaneCompanion» и подтвердите подключение в приложении. Можно
найти раздачу или указать magnet-ссылку либо файл `.torrent`. После обновления страницы
или перезапуска помощника выберите раздачу снова, чтобы продолжить с сохранённой позиции.
Установщики для Windows и Linux доступны на [странице выпусков yaneCompanion](https://github.com/Yaneart/yaneCompanion/releases).

## Разработка

- [Frontend](frontend/README.md) — интерфейс на React и TypeScript, запуск через Vite.
- [Backend](backend/README.md) — API на NestJS, PostgreSQL и миграции.
- [Торрент-просмотр дома](torrserver/README.md) — настройка и работа TorrServer.
