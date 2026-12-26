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
