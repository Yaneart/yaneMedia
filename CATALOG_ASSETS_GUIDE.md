# Обновление каталога

Все команды выполняйте из корня проекта `yaneMedia`, где лежит `compose.yaml`.
Откройте терминал в этой папке скачанного или склонированного репозитория.

Изображения загружаются только из двух источников:

- фильмы и сериалы — TMDB (`image.tmdb.org`);
- аниме — Shikimori (`shikimori.io`).

При сетевых сбоях скрипт повторяет загрузку с паузами и сохраняет каждое готовое изображение.
Для публикации требуется полный комплект обязательных изображений из TMDB и Shikimori.

Перед сохранением все изображения нормализуются в WebP: постеры ограничены размером `640×960`,
бэкдропы — `3840×2160`; маленькие исходники не увеличиваются. Постерный профиль обычных media cards
не меняется. После изменения профиля изображений нужно использовать полную пересборку, чтобы заменить
уже сохранённые assets и получить новое разрешение hero banner.

## Изолированная разработка

Для [стенда Public DEV](LOCAL_SETUP.md#разработка-рядом-с-работающим-сервером)
используйте только команды стенда. Обычные команды Home и Public ниже могут
затронуть работающий сервер. После запуска DEV проверьте план без загрузок
и публикации командой `./scripts/dev.sh catalog --dry-run`. Для загрузки и
публикации в БД разработки выполните `./scripts/dev.sh catalog`.

## Обычное обновление подборок

Измени manifest и увеличь его `version`:

`backend/src/media/catalog/editorial-catalog.manifest.json`

Выберите команды для текущего режима локальной установки. Убедитесь, что его
зависимости уже запущены. Флаг `--no-deps` обновляет только backend.

**Home**

```powershell
docker compose -f compose.yaml up --build -d --no-deps backend
docker compose -f compose.yaml exec -T backend npm run catalog:sync
```

**Public** (без профиля `home-torrent`)

```powershell
docker compose -f compose.yaml -f compose.public.yaml up --build -d --no-deps backend
docker compose -f compose.yaml -f compose.public.yaml exec -T backend npm run catalog:sync
```

## Полная пересборка каталога

```powershell
# Home
docker compose -f compose.yaml exec -T backend npm run catalog:rebuild
```

```powershell
# Public
docker compose -f compose.yaml -f compose.public.yaml exec -T backend npm run catalog:rebuild
```

Команда готовит новую ревизию и переключает каталог после загрузки всех изображений. Во время
пересборки сайт продолжает использовать опубликованную ревизию, если она существует.
Если команда прервалась, запусти её снова. Она проверит сохранённые файлы и скачает недостающие.
