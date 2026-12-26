# HTTP-контракт пилота B01

Запуск из корня на Linux с Docker и Bash. Нужен образ стадии `source` из
[Dockerfile](../../Dockerfile) с текущим `bun.lock`. Тег образа отдельный от DEV.
Если образ отсутствует или устарел, сначала выполните первую команду.

```bash
docker build --target source -t yanemedia-contracts:source backend
./backend/test/contracts/run.sh
```

[Сценарий](run.sh) не читает Compose или настройки сервера. PostgreSQL 18.6
работает с `--network none`, без публикации портов. Два последовательных
контейнера NestJS используют только loopback этой БД, собственные tmpfs и
чистое окружение. Из проекта подключаются только src, test/contracts и
bun.lock для сравнения, все только для чтения. В образе не должно быть
`.env`. База пустая, проверяется подключение, миграции для этих путей не нужны.
При выходе контейнеры и их данные удаляются.

[Тестовый запуск](nest.cjs) отключает прогрев релизов, доставку уведомлений,
опрос Telegram, планировщики, очистку и таймеры сокетов и комнат. Серверный
TorrServer отключён в обоих режимах. Запускаются штатные main и main.public
с глобальными обработчиками и MediaAssetStore. Запрос гостя к списку комнаты
различает сборки по 404 в Home и 401 в Public.

## Повтор на другом сервере

Пример из корня в изолированной среде с Node 24 и зависимостями backend.
Для полного набора создайте новый каталог в приватной временной директории
задачи, задайте серверу его путь как MEDIA_ASSETS_ROOT и FRONTEND_ORIGIN
равным `http://localhost:5173`. Генератор и проверку запускайте на одной
версии sharp и libvips, ключи зависят от байтов. Подставьте порт стенда.

```bash
node backend/test/contracts/http.mjs seed "${TMPDIR:?Укажите временную директорию задачи}/media"
# После запуска приложения на отдельном loopback
node backend/test/contracts/http.mjs http://127.0.0.1:3100 --health
node backend/test/contracts/http.mjs http://127.0.0.1:3100
```

Режим `--health` проверяет только health и неизвестный маршрут без файлов.
Полный набор также проверяет шесть настоящих изображений, отсутствующие
файлы, неверный тип, ключи и закодированный выход к контрольному файлу
за пределами media. Для отрицательной проверки в отдельной копии backend
замените в [контроллере](../../src/media/assets/media-assets.controller.ts)
`max-age=31536000` на `max-age=60` и повторите run.sh этой копии.
Ожидается ненулевой код с указанием cache-control первого JPEG.

## Наблюдаемое поведение

[Проверки](http.mjs) сравнивают статусы, точные байты и заголовки.
Health возвращает 200 и `{"data":{"status":"ok"}}`. Ошибки 404 одинаковы
для неизвестного маршрута и файла, код RESOURCE_NOT_FOUND и текст Not Found.
HEAD сохраняет заголовки GET без тела. OPTIONS отвечает 204 даже для
неизвестного адреса, с длиной 0 и Vary по Origin и Access-Control-Request-Headers.
CORS выдаёт настроенный origin, включая запрос с чужого origin.

Оригиналы возвращают MIME по расширению, длину файла, nosniff, Vary по Origin,
годовой immutable-кеш и ETag из первых 64 символов ключа в кавычках.
При чтении сервер не пересчитывает SHA-256. Точное совпадение
If-None-Match, включая элемент списка, даёт 304 с теми же заголовками
и без тела. Слабая метка, звёздочка и другая метка дают 200.

При повторных сериях GET на NestJS иногда видны ERR_STREAM_PREMATURE_CLOSE
в pipeline и затем ERR_HTTP_HEADERS_SENT в фильтре ошибок. В проверенных
случаях клиент получил все байты. Проверка HTTP не гарантирует отсутствие
ошибок в серверном журнале. Обрыв потока проверяется отдельно на Axum.

## Пилот Axum

Запуск из корня на Linux с rustup, системным линкером C, Bash, GNU coreutils,
curl, Node 24+, зависимостями backend (sharp) и доступом к /proc своего процесса.
Версию Rust задаёт [rust-toolchain.toml](../../../rust-toolchain.toml),
версии зависимостей — [Cargo.lock](../../../Cargo.lock). Укажите в TMPDIR
абсолютный путь к приватному временному каталогу задачи. Порт 3100 должен быть свободен.

```bash
cargo build --locked -p yanemedia-server --bin yanemedia-home
cargo build --locked -p yanemedia-server --bin yanemedia-public
./backend/test/contracts/axum.sh
cargo fmt -p yanemedia-server --check
cargo clippy --locked -p yanemedia-server --bins -- -D warnings
```

[Сценарий](axum.sh) собирает оба бинарника, проверяет отказы при старте,
запускает их по очереди с чистым окружением и шестью изображениями, проверяет
полный HTTP-контракт и завершение по SIGTERM. Docker, БД, NestJS и TorrServer не нужны.
Для ручного запуска выберите бинарник нужного режима и остановите его Ctrl-C.

```bash
mkdir -p "${TMPDIR:?}/pilot-media"
env -i PORT=3100 FRONTEND_ORIGIN=http://localhost:5173 MEDIA_ASSETS_ROOT="$TMPDIR/pilot-media" \
  "${CARGO_TARGET_DIR:-target}/debug/yanemedia-public"
# В другом терминале
node backend/test/contracts/http.mjs http://127.0.0.1:3100 --errors --axum
```

Режим задаёт точка входа. Обязательны PORT от 1 до 65535, канонический
HTTP(S) origin без пути и доступный для чтения каталог MEDIA_ASSETS_ROOT.
Приложение слушает только 127.0.0.1. Public допускает только отсутствие
TORRENT_STREAMING_ENABLED или значение false и отклоняет даже пустые
переменные с префиксом `TORRSERVER_` и TORRENT_IDEMPOTENCY_SECRET_FILE.
Это строже NestJS для таймаутов TorrServer. В Home флаг true допустим, движок пока
не подключается. Health показывает только работоспособность процесса Axum.
Оба адреса readiness возвращают 404.

Поднабор `--errors` проверяет health и все ответы 404 без sharp и реальных
файлов на пустом каталоге. Флаг `--axum` в конце команды
меняет одно ожидание. Для OPTIONS 204 Hyper исключает Content-Length
по [RFC 9110 §8.6](https://www.rfc-editor.org/rfc/rfc9110.html#section-8.6).
У NestJS по-прежнему проверяется значение 0. При переключении GET/HEAD
на стенде обработка OPTIONS останется у NestJS.

### Оригиналы на Axum

[Обработчик](../../../server/src/assets.rs) читает только существующие файлы.
Для GET и HEAD по `/api/v1/media/assets/:kind/:objectKey` допустимы poster
и backdrop, 64 символа из `[0-9a-f]` и расширение jpg, png или webp.
Укажите доверенный MEDIA_ASSETS_ROOT с доступом только для чтения.
Сервер открывает его при запуске. Внутри него подкаталог posters или backdrops
и сам файл открываются по очереди через openat с O_NOFOLLOW. Размер берётся
с открытого файла. Симлинки дают 404, включая ссылки внутри хранилища.
Это осознанное усиление защиты по сравнению со stat в NestJS.

[Проверка файлов](axum-files.mjs) внутри axum.sh подставляет ссылки на
тестовый файл и каталог за пределами media, проверяет отказ GET и HEAD
и отсутствие варианта card. На разреженном файле 128 МиБ проверяет через
/proc позицию чтения во время передачи и закрытие файла после отмены.
Варианты, внешний artwork, генерация и очистка остаются у NestJS.

## Переключение на стенде B01-06

Из корня на Linux нужны инструменты пилота, Docker, Chromium Playwright
и свободные порты 15173 и 18180 на 127.0.0.1. Укажите в TMPDIR короткий
абсолютный путь к приватному каталогу задачи для сокетов и профилей.
Подготовка при отсутствии образов и браузера, затем запуск одной командой
с автоматическим откатом и удалением стенда.

```bash
docker build --target source -t yanemedia-contracts:source backend
docker build -t yanemedia-contracts:web frontend
: "${TMPDIR:?Set TMPDIR to a private task directory}"
npm install --prefix "$TMPDIR" playwright-core@1.65.1
node "$TMPDIR/node_modules/playwright-core/cli.js" install chromium
export PLAYWRIGHT_MODULE="$TMPDIR/node_modules/playwright-core/index.mjs"
./backend/test/contracts/switch.sh
```

[Сценарий](switch.sh) берёт бинарник из caddy:2.11.9. Можно указать
CADDY_IMAGE с тем же /usr/bin/caddy и WEB_IMAGE из [Dockerfile Web](../../../frontend/Dockerfile)
с текущим bun.lock. Для каждого режима Vite собирает Web один раз с
VITE_SERVER_TORRENT_ENABLED=true в Home и false в Public. Одна и та же
сборка открывается с http://127.0.0.1:15173 и http://127.0.0.1:18180.
API всегда на http://127.0.0.1:18180/api/v1. Два локальных TCP-порта
связаны с Unix-сокетами Caddy. PostgreSQL и серверы изолированы через
--network none. Не используйте на общем хосте с недоверенными пользователями.

[Конфигурация стенда](Caddyfile) повторяет API, сжатие, статику и SEO
[рабочего Caddy](../../../deploy/laptop/Caddyfile) без доменов и TLS.
По умолчанию маршруты обслуживает NestJS. [Управление](switch.mjs)
выполняет внутри тестового контейнера из /backend следующие команды
для переключения и отката соответственно.

```bash
PILOT=axum caddy reload --config test/contracts/Caddyfile
PILOT=nest caddy reload --config test/contracts/Caddyfile
```

Меняется только владелец GET и HEAD оригиналов с допустимым ключом.
Для проверки отказа сценарий останавливает Axum до отката. Ожидаем 502
для оригинала и 200 для карточки и health. После отката повторяем весь
набор через Caddy с остановленным Axum. При нарушении контракта или
порогов прерываем пилот, возвращаем NestJS и удаляем тестовые контейнеры.

- [Фикстура](switch-fixture.cjs) задаёт две карточки каталога, тестовую
  сессию WS, отключает рассылку присутствия и подаёт два события SSE.
  Настоящие обработчики проверяются через /robots.txt, friends/live
  (101, ping/pong) и availability/stream. Реальные аккаунты и провайдеры
  не участвуют. Проверяем новые подключения в каждой фазе.
- Chromium без кеша сверяет currentSrc, загрузку и X-Pilot-Owner для
  оригиналов poster и backdrop и вложенного card-v1. Сверяем лог Axum
  именно за время открытия страницы. [HTTP](http.mjs) проверяет те же
  байты и CORS напрямую и за прокси. Caddy добавляет X-Robots-Tag noindex,
  опускает Content-Length для 204, а для 304 убирает Content-Type и
  Content-Length и дополняет Vary значением Accept-Encoding.
- [Замер](probe.mjs) для каждой фазы внутри стенда через Caddy по HTTP/1.1
  прогревает 20 GET и измеряет три серии по 200 последовательных чтений
  JPEG 2×3 до последнего байта. Для порога берём p95 по всем 600 ответам
  (570-е время в отсортированной выборке), отдельно выводим p95 каждой серии. RSS
  процессов backend из /proc после серии в МиБ. Для Axum и отката предел
  относительно исходной фазы NestJS того же режима и origin составляет
  +max(50%, 2 мс) для p95 и +64 МиБ для суммы RSS. Допускается ноль
  неожиданных HTTP-ошибок и расхождений доступа, байтов или владельца.
  После инициализации БД журнал PostgreSQL должен содержать только
  четыре стартовых select 1.
  Это проверка регрессии на малом файле, результаты зависят от нагрузки
  хоста и сборки мусора Node. Запускайте отдельно от других проверок.

## Реестр PostgreSQL B02-01

Из корня с тем же образом source и приватной временной директорией задачи
(абсолютный путь в TMPDIR) выполните

```bash
./backend/test/contracts/run.sh --registry
```

[Сценарий](registry.cjs) запускается в сетевом пространстве одноразового
PostgreSQL, с чистым окружением и текущими src, test, package.json,
drizzle и drizzle.config.ts только для чтения. До `npm run db:migrate`
проверяет loopback, адрес, порт, имя базы, роль и отсутствие media_works.
Сохраняет чистую схему в fixture до запуска Jest на pilot. Обе серии
[регистрации](../media/registry/media-registry-postgres.integration.spec.ts)
и [слияния](../media/registry/user-media-merge-postgres.integration.spec.ts)
обязаны пройти целиком при MEDIA_REGISTRY_POSTGRES_TEST=1.

После загрузки [данных двух пользователей](registry.sql) CREATE DATABASE
TEMPLATE копирует fixture в baseline и replay. Проверяется общий для Home
и Public сервис NestJS напрямую, без HTTP, провайдеров и фоновых процессов.
В напечатанной директории остаются jest.json, baseline.json и replay.json.
Каждая операция содержит вход, результат (Map как пары по порядку, отсутствие
как null, ошибка со статусом и сообщением), границы времени в микросекундах
Unix и все строки 14 таблиц до и после. Копии используются последовательно
без параллельных писателей. Удаление строки истории для проверки сравнения
происходит после записи обоих файлов.

Первичные ID и даты из шаблона общие только внутри одного запуска. Снимки
сохраняют микросекунды через row_to_json. При сравнении заменяем только новый
work_UUIDv4 во всех связях и проверенные новые даты на номер операции.
Для now() работы и алиасов и clock_timestamp() удаления рецензии используем
границы PostgreSQL. Для updated_at редиректа округляем нижнюю границу вниз
до миллисекунды из-за new Date(). Повторно увиденная дата обязана совпасть
буквально. Чтение, конфликт (включая поздний конфликт tvdb) и повтор слияния
не должны менять снимок.

### Связь с потребителями

- [Каталог](../../src/media/catalog/media-catalog.service.ts) разрешает ссылки
  и маршруты и объединяет проверенные алиасы. [Релизы](../../src/media/releases/releases.service.ts)
  регистрируют без слияния. Jest покрывает коллизии и связи одного и разных
  типов. В снимках есть новая работа, добавление алиаса и оба вида конфликта.
- [Библиотека](../../src/user-media/user-media-canonicalization.service.ts)
  использует resolveRefs и перенос одного пользователя. Снимки разделяют
  перенос одного владельца и общее слияние. Jest дополнительно проверяет
  конкурирующие записи, откат и пакетное чтение.
- [Публикация комментария](../../src/media-comments/media-comments.repository.ts)
  блокирует строку работы FOR UPDATE. Jest проверяет оба порядка слияния
  и ответа. Снимки сохраняют ветку, модерацию и ссылку уведомления.
- [Планировщик релизов](../../src/release-notifications/release-notifications.scheduler.ts)
  при записи напоминания берёт shared lock и перечитывает работу FOR SHARE.
  Jest проверяет дедупликацию и очистку входящих, снимки также охватывают
  каскадное удаление доставок Push и Telegram. Гонка самого планировщика
  по старой ссылке и смешанные писатели NestJS и Rust остаются для B02-06.
