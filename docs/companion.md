# yaneCompanion: контракт сайта и локального помощника

В режиме Public yaneCompanion готовит торрент-видео на устройстве зрителя и
передаёт поток браузеру. Сайт ведёт каталог, аккаунты и историю. Подключение
доступно гостям и требует локального подтверждения. Home использует серверный
TorrServer по [своим правилам](./home-torrent.md).

Порядок выпуска и проверки установщиков описан в [инструкции выпуска](../../yaneCompanion/docs/release.md).

Для проверки локального управления используйте `yanecompanion manage`.
Команды запуска описаны в [руководстве разработчика Companion](../../yaneCompanion/docs/development.md).

## Подключение на сайте

1. В Public выберите локальный торрент и откройте диалог yaneCompanion.
   Если приложение уже установлено, его можно открыть через `yanecompanion://open`.
   В противном случае выберите Windows, Debian/Ubuntu или Arch Linux. Предложенную
   по данным браузера платформу можно поменять вручную.
2. Запустите приложение и повторите подключение. Разрешите браузеру обращаться
   к приложениям на устройстве. Сверьте адрес сайта и код в локальном окне,
   подтвердите запрос. При отказе браузера проверьте разрешение для сайта
   по [инструкции](./playback.md#доступ-с-https-к-локальному-помощнику).
3. Выберите раздачу. Сайт автоматически выбирает [стартовый файл](./playback.md#торрент-сборники).
   Помощник проверяет файл, определяет дорожки и готовит
   поток. После обновления запущенный процесс нужно перезапустить через трей.
   Сайт проверяет версию и возможности работающего процесса через `/hello`.

### Настройка загрузок

В сборке frontend переменная `VITE_COMPANION_DOWNLOAD_BASE_URL` задаёт HTTPS-адрес
каталога без учётных данных, параметров и фрагмента. `VITE_COMPANION_DOWNLOAD_VERSION`
задаёт версию из трёх чисел. Без корректной пары сайт не формирует прямую ссылку
на пакет. Имена файлов и команды установки определяет
`frontend/src/features/companion/model/installation.ts`. Сокращённая команда
доступна только при `VITE_COMPANION_SHORT_INSTALL=true` на HTTPS.

### Работа в комнате

Для [совместного просмотра](./watch-party.md) требуется вход в аккаунт сайта.
Сопряжение по-прежнему выполняется отдельно на каждом устройстве. Комната сверяет
хеш раздачи, индекс и размер выбранного файла. Если помощник не передал данные
для сверки, проверьте выбор файла и версию приложения. Каждый клиент самостоятельно
готовит поток и выбирает дорожки. Локальные URL и токены остаются у зрителя.

## Компоненты и поставка

yaneCompanion поставляется отдельно от yaneMedia. Приложение управляет
TorrServer и FFmpeg/ffprobe, входящими в пакет. Приложение рассчитано на
Windows 10 2004 и новее, Windows 11, Debian 12, Ubuntu 24.04 и Arch Linux x64.
Фактические проверки и ограничения перечислены в
[документации Companion](../../yaneCompanion/docs/verification.md).
Пакеты и инструкции доступны в [репозитории yaneCompanion](https://github.com/Yaneart/yaneCompanion).

## Роли, пользователи и жизненный цикл

```mermaid
flowchart LR
  A[Backend: каталог, аккаунты, история, API поиска] <--> B[Сайт и yanePlayer]
  B <-->|loopback API и media| H[yaneCompanion: Go host и FFmpeg]
  H <-->|закрытый API| E[TorrServer]
  E <-->|BitTorrent| P[Участники раздачи]
```

- **Public:** backend ищет metadata через API JacRed/Knaben и выдаёт выбранный locator.
  Pieces, HLS, FFmpeg, extraction, fonts и cache остаются на устройстве зрителя;
  backend не создаёт server playback session и не проксирует video bytes.
- **Home:** прежний server adapter и его account/email policy сохраняются; режим
  выбирается явно. Ошибка helper не включает server fallback.
- **Гость:** после локального сопряжения может искать и смотреть; история/настройки
  остаются в guest storage. Аккаунт нужен для их синхронизации, не для local admission.
- Сопряжение привязано к exact origin, browser profile и OS-пользователю, отдельно
  от аккаунта. Другой профиль/компьютер сопрягается заново. Облачный список устройств,
  удалённое управление и LAN playback вне v1.
- Helper не получает cookies сайта, email, user ID, provider keys или пароли аккаунта.
  App adapter изолирует guest/account storage; helper не удостоверяет аккаунты.
  Canonical media/episode refs разрешены как непривилегированные hints.

Logout, смена guest/account, уход со страницы и выбор другого источника сохраняют
confirmed progress и отзывают controller прежнего просмотра. WatchDock остаётся
карточкой продолжения. Refresh сохраняет логическую серию/позицию; для просмотра
нужна новая admission. Tab `sessionStorage` содержит только краткоживущий proof
незавершённого отзыва controller, используемый исключительно для DELETE.
При выходе сайт ждёт завершения записи подтверждённого прогресса до 5 секунд,
пока ещё действует cookie аккаунта. Недоступность истории не блокирует выход.
При входе гостевая session не наследуется. Pause сохраняет lease, но не разрешает
неограниченную фоновую загрузку.

## Подключение и сопряжение

Один instance на OS-пользователя слушает только `http://127.0.0.1:45723`.
Сайт не сканирует порты; занятый порт даёт `PORT_IN_USE` в launcher. `Host`/authority
ровно `127.0.0.1:45723`, forwarded headers не меняют эту проверку. Raw engine на
отдельном loopback port с непредсказуемыми credentials, включая auth stream routes;
его UI/API не проксируются, DLNA и UPnP mapping выключены.

Release содержит exact HTTPS origins сайта, без wildcard и доверия всему домену
хостинга. Production origin задаётся при подготовке deployment. Добавление нового
origin требует локального действия в helper; сайт не расширяет allowlist.
Dev origin — отдельный opt-in, не разрешение production package по умолчанию.
Для обычного HTTP запуска на локальном компьютере используется только `--dev-origin`
с одним exact loopback origin; этот режим не доказывает production HTTPS/LNA.

1. После кнопки «Подключить»/выбора локального просмотра сайт запрашивает `/hello`.
   Первое открытие страницы не запускает permission prompt или торрент.
2. Browser permission «Приложения на устройстве» (`loopback-network` в Chromium)
   отделён от pairing. Unsupported Permissions API не доказывает отсутствие helper:
   после действия пользователя выполняется обычная попытка подключения.
3. `POST /v1/pairings` создаёт запрос на 120 s: `requestId`, случайный `pollToken`,
   код сравнения. Сайт показывает код, локальное окно helper — exact origin и тот
   же код. Только подтверждение в helper разрешает доступ; кнопки сайта недостаточно.
4. Poll с poll bearer возвращает pending/denied/approved; approved выдаёт случайный
   256-bit `pairingToken`. Повтор poll тем же proof до истечения запроса возвращает
   тот же результат. Cancel/expiry закрывает pending запрос. Один pending, до 5/min.
5. Token хранится в origin-scoped IndexedDB, на устройстве — его verifier. Отзыв
   локально или через API останавливает controllers grant. Pairing не уходит в
   account preferences, URL/diagnostics и не заменяет безопасность OS.

Все requests проверяют exact allowlisted Origin и Host. Pairing creation требует
JSON/preflight, poll/cancel — poll bearer, остальные control endpoints — свой bearer.
CORS: exact origin, `Vary: Origin`, без `*`, cookies и redirects; `null` origin
отклоняется. Проверки предшествуют side effects. GET/HEAD не запускают admission,
FFmpeg или выбор источника. Management UI самого helper требует отдельной CSRF/auth
boundary, доступ по одному loopback IP недостаточен.

Сайт разрешает exact loopback origin в CSP `connect-src`/`media-src` и учитывает
актуальные LNA rules; собственные control fetch используют `targetAddressSpace:
"loopback"` при поддержке. Media transport registry player проверяется фактически,
без приватной копии библиотеки. Permission denial не обходится proxy/flags. Если
Permissions API не различает причину fetch failure, UI сообщает «Не удалось
подключиться: проверьте запуск и разрешение», не утверждая, что helper не установлен.

## Handshake и владение

`GET /hello` — стабильный bootstrap без token, только product/version/API/случайный
bootId/capabilities; никаких accounts, paths, hashes или списка sessions:

```json
{
  "product": "yaneCompanion",
  "helperVersion": "0.2.0",
  "api": { "major": 1, "minor": 0 },
  "bootId": "boot_example",
  "capabilities": [
    "pairing.v1",
    "torrent-admission.v1",
    "torrent-files.v1",
    "sessions.v1",
    "hls.mse",
    "timeline.windowed-vod",
    "audio.select",
    "text.ass"
  ]
}
```

Сайт требует yaneCompanion версии от `0.2.0`, API major 1 и `pairing.v1`.
Для приёма раздачи и выбора файла нужны `torrent-admission.v1` и `torrent-files.v1`.
Для воспроизведения нужны `sessions.v1`, `hls.mse` и `timeline.windowed-vod`.
Элементы управления зависят также от фактических capabilities файла
и браузера; версия приложения не заменяет handshake. Новый bootId инвалидирует
sessions/controllers/refs/read grants, pairing сохраняется.

Pairing bearer создаёт controller с отдельным случайным `controllerToken` (до 8
одновременно на устройстве). Последний
авторизует только собственные sessions/operations и живёт в памяти текущего просмотра.
При отзыве tab `sessionStorage` удерживает cleanup proof только для повторного DELETE;
новому пользователю playback credentials не передаются. Heartbeat каждые 20 s продлевает lease на
180 s; media GET его не продлевает. Delete controller немедленно прекращает его работу;
freeze/crash/пропавшая страница завершаются по lease, без зависимости от unload.

На устройстве одна активная torrent session, одна video preparation и один
ограниченный probe/subtitle job. Другой controller получает `DEVICE_BUSY` без
идентификаторов чужого просмотра; остановить чужой просмотр можно локально в helper.
Каждый явный запуск в каждой вкладке создаёт новый controller; live controller не
передаётся через storage в клонированную вкладку. Heartbeat не является просмотром:
историю обновляют только подтверждённые media events.

## API v1: команды и состояния

| Метод и путь                                                               | Авторизация и результат                                                           |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `GET /hello`                                                               | Bootstrap, exact разрешённый origin, без token                                    |
| `POST /v1/pairings`                                                        | Создать запрос, без token                                                         |
| `GET/DELETE /v1/pairings/{requestId}`                                      | Poll bearer: результат / отмена                                                   |
| `GET/DELETE /v1/pairings/current`                                          | Pairing bearer: проверка / отзыв grant; отзыв связанных controllers               |
| `POST /v1/controllers`                                                     | Pairing bearer: `controllerId`, `controllerToken`                                 |
| `POST /v1/controllers/current/heartbeat`; `DELETE /v1/controllers/current` | Controller bearer: lease / остановка и отзыв                                      |
| `POST /v1/sessions`                                                        | Controller bearer + `Idempotency-Key`: locator, `202` с session/operation         |
| `GET /v1/sessions/active`; `GET /v1/sessions/{id}`                         | Только свой snapshot: state/revision/files/tracks/target/source/error             |
| `POST /v1/sessions/{id}/commands`                                          | Controller bearer + key + `expectedRevision`: probe файла / configure всей target |
| `GET /v1/operations/{commandId}`                                           | Controller bearer: найти admission даже при потере create response                |
| `DELETE /v1/operations/{commandId}`                                        | Controller bearer + `If-Match` session revision: отменить принятую работу         |
| `DELETE /v1/sessions/{id}`                                                 | Controller bearer: идемпотентный stop, включая revision 1                         |
| `GET/HEAD /v1/media/{readGrant}/…`                                         | Отдельный read grant + Origin/Host, только подготовленные ресурсы                 |

Create body: `{ "locator": ... }` с полным magnet/metainfo из раздела discovery.
Сначала `action: "probe"`, `expectedRevision` и `fileRef` выбирают файл и возвращают
его metadata без media preparation. Затем `action: "configure"` передаёт полную
target и `clientMedia` — массив `{ "contentType": "...", "supported": true }`
с проверенными browser MIME/codecs из probe. Configure example (`watch.example` — placeholder,
не trusted origin):

```http
POST /v1/sessions/session_example/commands
Origin: https://watch.example
Authorization: Bearer <controllerToken>
Idempotency-Key: 492509bc-89b4-492a-b3ab-4b7f0f425ef3
Content-Type: application/json

{
  "action": "configure",
  "expectedRevision": 3,
  "target": {
    "fileRef": "file_example",
    "audioRef": "audio_example",
    "textRef": null,
    "positionSeconds": 90,
    "output": "original"
  },
  "clientMedia": [
    { "contentType": "video/mp4; codecs=\"avc1.640028\"", "supported": true },
    { "contentType": "audio/mp4; codecs=\"mp4a.40.2\"", "supported": true }
  ]
}
```

```json
{
  "operationId": "492509bc-89b4-492a-b3ab-4b7f0f425ef3",
  "sessionId": "session_example",
  "revision": 4,
  "state": "preparing"
}
```

`output`: `original`, `sdr-720p`, `sdr-1080p`, последние только при capability.
`textRef: null` — Off; refs берутся из свежего snapshot. Initial target выбирает
adapter: однозначный film/episode либо file picker, без догадок о неизвестной серии.

- Session revision — CAS счётчик принятых probe/configure/cancel; progress не увеличивает
  его. Несовпавший `expectedRevision` → `409 REVISION_CONFLICT`: прочитать snapshot
  и согласовать последнюю полную цель. Пока pending, другая configure даёт conflict;
  для замены сначала отменить pending operation. Stop не зависит от revision.
- Idempotency key — UUID внутри controller. Одинаковые method/path/body возвращают
  прежнюю admission, другой body → `409 IDEMPOTENCY_CONFLICT`. Replay проверяется
  перед CAS. Result хранится 10 min, tombstone до конца controller: затем `410
OPERATION_EXPIRED`, а не новая мутация. Лимит 1024 ключа/controller, превышение → 429.
- Session: `metadata → awaiting_file → probing → awaiting_target → preparing → ready`.
  Смена файла требует probe и свежих track refs, seek/audio configure возвращает
  preparing; stop/revoke/lease → `stopping → stopped`, ошибка → `failed`.
  Metadata может потребовать file picker. Operation: pending/ready/cancelled/failed.
- AbortSignal отменяет ожидание, не принятый POST. При потере ответа adapter ищет
  operation по исходному key. Явная отмена завершает job и запрещает позднюю публикацию.
  Уже применённое изменение согласуется по snapshot, возврат прежних URL не обещается.
  Stop прекращает всю session, включая её pending work.
- Poll не чаще 1/s; ready не требует постоянного polling кроме heartbeat/действий.
  Control HTTP timeout 15 s, metadata/prepare deadline 120 s с завершением job.
  Нет бесконечной очереди/retry loop. Admission/429/503 retry — действие пользователя;
  при `UNAVAILABLE` клиент повторяет чтение состояния или идемпотентный heartbeat
  через 500 мс и ещё через 1000 мс (всего до трёх попыток). Отмена прерывает ожидание.
  Если потерян ответ на изменение состояния, клиент сверяет результат по ID операции.

## Готовый поток и player adapter

Ready snapshot содержит source id/revision, URL/type, descriptions audio/text/output,
capabilities и фактический timeline. Минимальный фрагмент source:

```json
{
  "id": "source_example",
  "revision": 2,
  "type": "hls",
  "url": "http://127.0.0.1:45723/v1/media/read_example/master.m3u8",
  "timeline": {
    "mode": "windowed-vod",
    "absoluteAnchorSeconds": 89.6,
    "mediaAnchorSeconds": 0,
    "durationSeconds": 7200
  }
}
```

Source id стабилен для файла, source revision меняется на опубликованном replacement.
File refs живут session, audio/text refs — metadata выбранного файла; после смены файла
нужны свежие refs. Absolute position = `absoluteAnchorSeconds + currentTime -
mediaAnchorSeconds`; requested 90 s не подменяет измеренный 89.6 s. Неизвестные anchors
не выдумываются и отключают точный host seek.

Probe snapshot даёт MIME/codecs, размеры/fps, bitrate, audio channels/sample rate.
Adapter сверяет их с browser MediaCapabilities/MSE и передаёт в configure поле
`clientMedia` с результатами проверки доступных MIME/codecs. Это hint совместимости,
не полномочие и не замена фактическому декодированию; helper проверяет допустимость
output сам. При `UNSUPPORTED_MEDIA` нет скрытого понижения качества.

Read grant — отдельный случайный 256-bit секрет только GET/HEAD данной source revision:
manifest, segments, subtitle/ASS/fonts. Живёт не дольше controller lease, продлевается
heartbeat, отзывается при stop/revoke/replacement. Не разрешает control/raw torrent
stream/произвольный path/proxy. Nested URLs остаются внутри grant и loopback origin;
Origin/Host проверяются до bytes. Token/URL/path исключены из логов, cloud history
и diagnostics, ответы `no-store`.

V1: MSE/HLS со строгой player request policy: только этот origin, `credentials: "omit"`,
без redirects и account/pairing/controller bearer. Read URL работает также для fonts
и subtitles. Native HLS/Safari не включается скрыто как fallback. Adapter yaneMedia
переводит snapshot в публичный PlayerSource/HostAdapter, сохраняет один video и
применяет всю target после ready/проверки boot/session/revision/AbortSignal.
Position, pause/play intent, rate, audio/text preferences и fullscreen сохраняются
по player contract. EOF промежуточного окна продлевает файл, только absolute EOF даёт Next.

Совместимое H.264/HEVC, включая 1440p/4K/HDR, сохраняет исходное разрешение.
Звук можно преобразовать в AAC независимо от видео. Неподдержанное
video требует объявленного SDR output либо ошибки; 4K transcode/HDR→SDR/ASR/bitmap
subtitles не обещаются. Hardware acceleration включается после реального client probe.

### Субтитры и шрифты

Companion готовит встроенные SRT, WebVTT, `mov_text` и `text` в формате VTT.
ASS/SSA сохраняют оформление. PGS, VobSub и неизвестные кодеки отображаются
как недоступные. Режим Off отключает подготовку субтитров.

Внешние файлы `.srt`, `.vtt`, `.ass` и `.ssa` должны лежать рядом с видео
в раздаче и иметь то же базовое имя. Допустимы код языка и метки `forced`,
`sdh`, `default` через точку. Для `Film.mkv` подойдут `Film.srt` и
`Film.ru.forced.ass`. Помощник учитывает до 16 текстовых дорожек суммарно
и до четырёх вложенных шрифтов TTF/OTF. Перед выдачей шрифт проходит проверку.

## Discovery и граница locators

Public discovery — backend, отдельно от Home admission. Реализованный `GET
/api/v1/torrent-discovery/candidates` возвращает opaque candidates, `POST
/api/v1/torrent-discovery/resolve` после выбора — один locator на 120 s. Это новый
resolve, не нынешний `from-candidate`, создающий server session. Guest candidates
привязаны к случайному browser context сайта, account candidates — к аккаунту;
CSRF/rate limits действуют для обоих. Cookies этого API не передаются helper.

```json
{
  "locator": {
    "kind": "magnet",
    "value": "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567"
  },
  "expiresAt": "2026-11-05T12:02:00Z"
}
```

Второй locator: `{ "kind": "metainfo", "base64": "…" }`, до 2 MiB после decode,
JSON envelope до 3 MiB. Ручные magnet/.torrent после действия пользователя проходят
ту же helper validation. Никаких `torrentUrl`, произвольных URL fetch, filesystem
paths, shell arguments или credential forwarding.

Backend проверяет candidate ownership/TTL; helper заново валидирует содержимое:
v1 btih/magnet до 4 KiB/20 trackers, bencode/path/size, до 500 files/200 GiB.
Traversal, symlink, webseed и неподдержанные locator features запрещены.
`expiresAt` — freshness hint, не полномочие. API выдаёт публичные locators без provider
passkeys; пользовательский private metainfo остаётся локально.

Tracker/peer egress не должен достигать loopback/LAN/link-local/reserved/metadata
addresses, включая DNS rebinding/redirect: проверки строки magnet недостаточно.
В конфигурации TorrServer для Companion отключены DHT, uTP, PEX, IPv6,
UPnP и отдача данных другим пирам. Проверяйте адрес трекера или пира
после разрешения DNS и при каждом перенаправлении. Локальный источник
разрешён только в изолированном тестовом режиме, недоступном с сайта.

Validated input живёт только с текущей session для повторной admission при engine
recovery. Старого hash недостаточно: для холодного запуска нужна повторная передача
metainfo. После crash helper нужна новая session/resolve/ручной ввод; старые Home DB
sessions и refs не восстанавливаются локально.

## Ошибки и ограничения ресурсов

Error envelope: `{ "error": { "code": "REVISION_CONFLICT", "retry": "refresh" } }`.
Retry hints: `none`, `refresh`, `user`; UI показывает перевод code, не stderr/secret/path.

| HTTP / локальный статус              | Codes и действие                                                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| 400 / 413                            | `INVALID_INPUT`, `INPUT_TOO_LARGE`, `UNSAFE_LOCATOR`: исправить ввод                                                      |
| 401 / 403                            | `PAIRING_REQUIRED`, `TOKEN_REVOKED`, `ORIGIN_DENIED`: re-pair / локальное разрешение origin                               |
| 404 / 410                            | `NOT_FOUND`, `SESSION_EXPIRED`, `OPERATION_EXPIRED`: чужой ресурс не раскрывается, сверить своё состояние                 |
| 409                                  | `REVISION_CONFLICT`, `IDEMPOTENCY_CONFLICT`, `DEVICE_BUSY`: refresh / локально освободить устройство                      |
| 422                                  | `UNSUPPORTED_MEDIA`, `UNSUPPORTED_CAPABILITY`: другой output/источник                                                     |
| 429 / 503 / 507                      | `RESOURCE_LIMIT`, `ENGINE_UNAVAILABLE`, `NO_PEERS`, `PREPARATION_TIMEOUT`, `CACHE_FULL`: ограниченный отказ и явный retry |
| UI/launcher, не helper HTTP response | `CONNECTION_FAILED`, `PERMISSION_DENIED`, `API_INCOMPATIBLE`, `PORT_IN_USE`                                               |

Начальные enforceable limits: engine cache 256 MiB, общий media/extraction disk cache
2 GiB, минимум свободного места 1 GiB, preparation вперёд до 45 s; byte limit важнее
длительности. Subtitle/font jobs и bytes ограничены отдельно и входят в общий cache.
Фактическое потребление памяти и CPU зависит от файла и устройства.
Pause заполняет только окно, весь файл в фоне не скачивается.
Stop/lease/exit отзывают grants, прекращают engine activity/children и чистят session
cache; crash cleanup не трогает чужие файлы. Это не постоянная библиотека загрузок.

Сайт предлагает installer, ручной выбор ОС и «Повторить», без скрытой установки/запуска.
После установки: запуск, окно/tray со статусом, сайт, pairing/revoke, cache, exit.
Autostart только по явному выбору. Denial показывает возврат разрешения, несовместимый
API — версию/обновление; другие источники сайта доступны при любой helper error.

## Установка и обновление

Доступные пакеты, запуск приложения, подтверждение подключения, обновление,
откат и удаление описаны в [инструкции yaneCompanion](../../yaneCompanion/docs/installation.md).
На сайте остаются ручной выбор ОС и открытие установленного приложения через
`yanecompanion://open`. Ссылки на пакеты появляются при заданном HTTPS-адресе
релиза и версии. Порядок финального выпуска описан в
[инструкции выпуска](../../yaneCompanion/docs/release.md).
