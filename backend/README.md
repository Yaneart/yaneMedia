# Сервер yaneMedia

[Приложение на Rust](src/lib.rs) входит в корневой [Cargo workspace](../Cargo.toml).
В `backend/.env` хранится локальная конфигурация Public. В [assets](assets/editorial-catalog.manifest.json)
находятся встроенные ресурсы, в [migrations](migrations/meta/_journal.json) — SQL и журнал.
[DEV](../docs/local-setup.md) запускается из корня через `./scripts/dev.sh up`.
[Установка и восстановление](../docs/deployment.md) используют один образ
для API, `db-migrate`, [команд каталога](../docs/catalog-assets-guide.md),
`avatar-cleanup` и [диагностики раздач](../docs/torrent-discovery.md).

## Проверки

Из корня на Linux x86-64 с Docker, Bash и OpenSSL. Укажите в TMPDIR
абсолютный путь к приватному временному каталогу. Выберите нужный сценарий.

```bash
./backend/tests/run.sh migrations
./backend/tests/run.sh public
cargo test --locked -p yanemedia-server --lib media::tests::
```

[Стенд](tests/run.sh) запускает одноразовый PostgreSQL без внешней сети.
`migrations` проверяет установку, права, конкуренцию, отказ, обновление с 44 миграций
и восстановление дампа. `public` проверяет права, WebSocket, таймеры, TLS
с локальными получателями, исключительное владение и остановку сервера.
Node нужен клиенту проверок внутри тестового образа.
Для теста транзакций используйте пустую одноразовую БД pilot на loopback
с изоляцией repeatable read в отдельной среде без рабочего PostgreSQL.

```bash
DATABASE_URL=postgresql://pilot:pilot@127.0.0.1:5432/pilot cargo test --locked -p yanemedia-server --lib database::tests::transactions -- --ignored --exact
```

## Вход через Telegram

В настройках бота в `@BotFather` откройте **Login Widget**, добавьте адрес возврата в **Allowed URLs** и скопируйте Client ID и Client Secret. Для публичного сайта укажите `https://yanemedia.online/api/v1/auth/telegram/callback`. Оставьте для подписи ID-токенов стандартный алгоритм RS256. [Документация Telegram](https://core.telegram.org/bots/telegram-login#registering-your-allowed-urls)

Задайте `TELEGRAM_CLIENT_ID`, `TELEGRAM_CLIENT_SECRET` и `TELEGRAM_REDIRECT_URI` в серверном `.env`. Адрес возврата должен совпадать с адресом в BotFather и вести на тот же API, к которому обращается сайт при запуске входа. Примените миграции через `db-migrate migrations` и перезапустите backend. При пустых настройках кнопка входа скрыта.

## Бот yaneMedia в Telegram

Для кнопки «Поделиться» и поиска по названию в других чатах включите /setinline в @BotFather и задайте подсказку «Найти фильм, сериал или аниме…». При использовании webhook повторно зарегистрируйте его с inline_query. Для отправки постеров Telegram нужен публичный доступ к HTTPS-адресу сайта.

В личном чате отправьте название для поиска или откройте главное меню командой `/start` или `/menu`. Поиск работает без аккаунта. Чтобы сохранять тайтлы в избранное, использовать `/continue` и `/notifications`, подключите бота по одноразовой ссылке из «Профиль → Уведомления». Для штатного меню Telegram зарегистрируйте через `/setcommands` в BotFather команды `/menu`, `/continue` и `/notifications`.

В серверном `.env` задайте `TELEGRAM_BOT_TOKEN` (токен Bot API из BotFather), `TELEGRAM_BOT_USERNAME` (без `@`), `TELEGRAM_BOT_WEBHOOK_SECRET` (32–256 символов из букв ASCII, цифр, `_` и `-`) и `TELEGRAM_BOT_SITE_ORIGIN` (HTTPS-адрес сайта без завершающего слеша). Примените миграции через `db-migrate migrations` и перезапустите backend.

По умолчанию бот принимает обновления через webhook. После запуска зарегистрируйте его. Команда для среды с Bun, из каталога `backend`, читает токен и секрет из `.env` и выводит только результат операции. По умолчанию URL строится из адреса сайта. Если API доступен на другом домене, задайте `TELEGRAM_BOT_WEBHOOK_URL` в окружении команды.

```sh
bun --env-file=.env -e 'const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_BOT_WEBHOOK_SECRET: secret_token, TELEGRAM_BOT_SITE_ORIGIN: site, TELEGRAM_BOT_WEBHOOK_URL: endpoint } = process.env; if (!token || !secret_token || !site) process.exit(1); try { const r = await fetch("https://api.telegram.org/bot" + token + "/setWebhook", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: endpoint ?? site + "/api/v1/telegram-bot/webhook", secret_token, allowed_updates: ["message", "callback_query", "inline_query"] }) }); if (!r.ok || !(await r.json()).ok) throw Error(); console.log("Webhook registered"); } catch { console.error("Webhook registration failed"); process.exit(1); }'
```

Для разработки используйте отдельного бота и публичный HTTPS-адрес тестового API. Telegram отправляет обновления на зарегистрированный endpoint и передаёт секрет в заголовке. [Документация Bot API](https://core.telegram.org/bots/api#setwebhook)

Если Telegram не может подключиться к публичному API, задайте `TELEGRAM_BOT_UPDATES=polling` и запустите один экземпляр backend для этого бота. В режиме polling backend сам получает обновления через `getUpdates`. Сохраните `TELEGRAM_BOT_WEBHOOK_SECRET`: он также подписывает кнопки бота. Если webhook был зарегистрирован, удалите его через `deleteWebhook` с `drop_pending_updates: false`, чтобы сохранить очередь. [Документация Bot API](https://core.telegram.org/bots/api#deletewebhook)

Доставка включается отдельно. Личные события приходят сразу, включая режим сводки. Каналы для каждого события выбираются [в профиле](../docs/product.md#уведомления). Для релизов действует общая настройка избранного. О фильмах бот напоминает за три дня и в день премьеры, о сериях — накануне. Фактическое появление видео у конкретного источника может произойти позже. Сводка отправляется раз в день после 20:00 МСК, если есть события. Отключение тайтла действует в Telegram, его можно вернуть через `/notifications`.

## Почта на публичном сервере

В Brevo добавьте и подтвердите отправителя, активируйте отправку транзакционных писем и создайте SMTP-ключ. SMTP-логин указан на странице SMTP в Brevo. Заполните `backend/.env` на сервере:

```dotenv
FRONTEND_ORIGIN=https://89.112.10.57
SMTP_HOST=smtp-relay.brevo.com
SMTP_PORT=587
SMTP_USER=your-smtp-login
SMTP_PASSWORD=your-smtp-key
MAIL_FROM="yaneMedia <your-verified-sender@example.com>"
```

Подставьте реальные значения логина, ключа и адреса отправителя. При переходе со старой конфигурации удалите `RESEND_API_KEY` и замените старый `MAIL_FROM`. Если сервер использует дополнительный Compose-файл, проверьте, что он не задаёт другой `FRONTEND_ORIGIN`. Пересоберите backend с теми же Compose-файлами, с которыми запущен сервер. [Настройка Brevo SMTP](https://help.brevo.com/hc/en-us/articles/7924908994450-Send-transactional-emails-using-Brevo-SMTP) · [Активация и диагностика](https://help.brevo.com/hc/en-us/articles/115000188150-Troubleshooting-Issues-with-Brevo-SMTP)

## Push-уведомления

На доверенном компьютере с Node.js сгенерируйте пару ключей командой `npx --yes web-push@4.0.0 generate-vapid-keys`. Запишите `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY` и `WEB_PUSH_CONTACT` (адрес `mailto:` оператора или публичный HTTPS-адрес) в `backend/.env` на целевом сервере. Храните ту же пару между выкладками. При смене ключей пользователям нужно заново подключить браузеры. Сборка фронтенда не требует ключей.

При обычной выкладке приложение применит миграции `0033` и `0045` через `deploy/laptop/update.sh`. Для доставки нужен исходящий HTTPS до push-служб браузеров. `localhost` подходит для локальной проверки Service Worker, а для проверки с телефона нужен HTTPS. Если ключи не заданы, сайт продолжает показывать уведомления в колокольчике.
