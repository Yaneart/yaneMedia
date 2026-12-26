# Домашний торрент-просмотр и режимы запуска

Home поддерживает раздельные подготовленные audio/video renditions, чтение incomplete
Matroska Cues и кеш проверенных offsets с bounded scan/cancellation. Интеграция
проверена с опубликованным Player. Возможности и ограничения Home/Public описаны
в [правилах воспроизведения](./playback.md).

Серверный просмотр в Home использует `backend/src/torrent`, адаптер frontend
и TorrServer. Оба режима запускаются из одной рабочей копии проекта.
Для Public с HTTPS и Caddy см. [развёртывание на сервере](./deployment.md).

## Переключение

Windows, из корня проекта:

```powershell
# Папка: yaneMedia/ (корень проекта)
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1 -Mode Home -Build
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1 -Mode Public -Build
```

Linux/macOS, из корня проекта:

```sh
# Папка: yaneMedia/ (корень проекта)
sh scripts/start.sh Home --build
sh scripts/start.sh Public --build
```

Выполняется одна выбранная команда. `-Check` / `--check` только проверяет конфигурацию;
`-Build` / `--build` нужен при первой сборке выбранного режима и после изменений исходников. В Windows ExecutionPolicy Bypass
действует только для этого процесса PowerShell, системная политика не меняется.
Без стартового скрипта `docker compose up` сохраняет прежнее поведение Home.

В Compose backend слушает порт `3000` во всех режимах. На Laptop Caddy обращается
к `backend:3000`. Значение `PORT` из `backend/.env` применяется при запуске без Docker.
Если в окружении или корневом `.env` включён профиль `home-torrent`, обёртка
`deploy/laptop/compose.sh` завершится до запуска сервисов. Уберите этот профиль для Laptop.

| Режим  | Сервисы                                        | Торрент-просмотр                                                          |
| ------ | ---------------------------------------------- | ------------------------------------------------------------------------- |
| Home   | frontend, backend:home, PostgreSQL, TorrServer | Серверный просмотр, поиск через JacRed + Knaben API                       |
| Public | frontend, backend:public, PostgreSQL           | Внешние источники и локальный yaneCompanion; отдельный metadata discovery |

Public использует `compose.yaml` + `compose.public.yaml`: выбирает Docker target `public`,
убирает engine secrets/networks/dependency и выбирает локальный torrent adapter во frontend.
`backend:public` компилируется от `main.public.ts`; серверные torrent routes/reconciler/media
workers, клиент TorrServer и FFmpeg отсутствуют в его runtime. Общие каталог/аккаунты/библиотека,
миграции и команды обслуживания каталога сохранены. Home собирается отдельным target `home`.
Теги образов различаются, поэтому переключение не использует образ другого режима.

В обоих режимах работают друзья и настройки видимости. Для [совместного просмотра](./watch-party.md)
и списка «Посмотреть вместе» запустите Public. В нём `VITE_SERVER_TORRENT_ENABLED=false`,
а в Home флаг включён. Параметры загрузки [установщиков Companion](./companion.md#настройка-загрузок)
передаются frontend через `compose.public.yaml`. При перезапуске backend комнаты
закрываются, при возврате в Public общий список пары снова доступен из базы.

Скрипт явно останавливает прежний backend и TorrServer перед запуском Public: изменение профиля
само по себе не останавливает уже запущенный контейнер. Текущий просмотр при смене
режима прерывается. Ни один режим не удаляет volumes, БД, медиафайлы или credentials.
Старая active torrent-session браузера в Public не восстанавливается; сохранённая
история остаётся и не запускает скрытую серверную загрузку.

Скрипт запускает Vite в режиме разработки и использует локальные API и origin.
Для публичного сервера отдельно настраивают ingress, HTTPS, cookies и секреты.
Public поддерживает реальное сопряжение и локальный просмотр через yaneCompanion.
Порядок выпуска и проверки установщиков описан в [инструкции выпуска](../../yaneCompanion/docs/release.md).

Поиск JacRed/Knaben не зависит от server streaming. Public принимает те же три настройки
поиска, что Home; их пустые значения оставляют ручной ввод magnet/`.torrent` в помощник.
Свежий Public запускается без файлов engine secrets; Home при возврате использует прежние
секреты и volumes. Public отклоняет включённый серверный streaming или переданные engine
credentials. Активный `COMPOSE_PROFILES=home-torrent` также отклоняется стартовыми скриптами.

## Подготовка Home

- Для первого запуска на Windows, Linux и macOS используйте [три простых шага](../torrserver/SETUP.md):
  настройки API поиска, создание паролей TorrServer и запуск приложения.
- Поиск использует JacRed с резервными адресами и независимый Knaben API. Настройки,
  ограничения, кэш и диагностическая команда — в [backend README](../backend/README.md).
- Нужны рабочий `backend/.env`, настройки источников, Docker и исходные assets.
  Почта необязательна для запуска приложения, но нужна для регистрации нового аккаунта.
- Версия engine зафиксирована в Compose, player — в frontend manifest/lockfile.
- Уже поддерживается просмотр 1440p и 4K в исходном разрешении при совместимости
  формата с браузером. Это не ограничено 720p/1080p; подробности —
  [разрешение, кодеки и звук](./playback.md#разрешение-кодеки-и-звук).
- Нужны вход и подтверждённая почта: сессии принадлежат аккаунту. Лимиты старой
  реализации — одна активная сессия на аккаунт, две на сервер, один video transcode.
  Их увеличение не означает подтверждённую поддержку большей аудитории.
- Декодирование для показа выполняет браузер; торрент-загрузка, HLS и необходимое
  преобразование выполняются на машине, где запущен Home. T480/Quick Sync пока не измерены.
- Engine не публикует host port. Не открывать raw engine API в интернет.

Эксплуатационные команды и восстановление находятся в [OPERATIONS](../torrserver/OPERATIONS.md),
технические границы — в [ARCHITECTURE](../torrserver/ARCHITECTURE.md).
Эти документы относятся к Home. Для Public см. [документацию yaneCompanion](./companion.md).

## Просмотр сборников

После выбора распознанной раздачи приложение открывает сохранённую серию либо первую
доступную серию первого сезона, который действительно есть в сборнике. Сезоны и серии
выбираются в плеере, на телефоне — через настройки. Следующая серия может запускаться
автоматически после окончания текущей.

Если нужной серии нет, первая доступная серия запускается с начала. Если номера серий
не распознаны, приложение открывает первый основной видеофайл в порядке имён.
Другой файл можно выбрать в плеере. Подробности восстановления, озвучки,
субтитров и отмены находятся в [правилах воспроизведения](./playback.md#торрент-сборники).

## Контроль и откат режима

```powershell
# Папка: yaneMedia/ (корень проекта)
docker compose ps
Invoke-RestMethod http://localhost:3000/api/v1/health/ready/torrent
```

Исправный Home возвращает `ready`, Public — `disabled`. При ошибке переключения выполнить
команду Home повторно. Не использовать удаление volumes как способ переключения.
Production frontend при появлении static build должен получить согласованный
`VITE_SERVER_TORRENT_ENABLED` при сборке; сейчас Vite читает runtime environment процесса.

Для LC012 нужны Docker с поддержкой Linux-контейнеров, Compose с `!override` и `!reset`,
установленные зависимости backend и доступный образ `postgres:18.6-alpine`.
Тест запускается с `--no-build`. Если локальные образы `yanemedia-backend:home`,
`yanemedia-backend:public` или `yanemedia-torrserver` отсутствуют или устарели,
сначала соберите их из корня проекта.

```powershell
docker compose -p yanemedia -f compose.yaml build backend torrserver
docker compose -f compose.yaml -f compose.public.yaml build backend
Set-Location backend
$env:LC012_DOCKER_TEST = '1'
npm.cmd test -- --runInBand --runTestsByPath test/deployment/mode-switch.integration.spec.ts
```

В Linux/macOS последняя команда: `LC012_DOCKER_TEST=1 npm test -- --runInBand --runTestsByPath test/deployment/mode-switch.integration.spec.ts`.

Стенд заменяет `backend/.env` временным файлом с `PORT=3100` для проверки порта Compose и сам задаёт
`FRONTEND_ORIGIN=http://localhost:5173` для обоих режимов. Это значение совпадает с
заголовком `Origin` тестовых запросов. Запускать frontend или менять рабочий `.env` не нужно.
Прогон использует отдельный случайно названный Compose project, динамический loopback-port,
свою БД, assets и секреты. Проверяет fresh Public без credentials, затем Home→Public→Home:
оба readiness contracts, account cookie, history/favorites/progress, assets, engine volumes,
отсутствие engine/FFmpeg/video routes/secret mounts в Public. По завершении удаляет только
собственные контейнеры, volumes и временные файлы. Обычный стек и пользовательские данные
не переключает. Без opt-in этот интеграционный тест пропускается.
