# yaneMedia

Фильмы, сериалы и аниме в одном приложении: найдите, что посмотреть, выберите источник и продолжайте с того места, где остановились.

![Главная страница yaneMedia в тёмной теме](assets/screenshots/home-dark.png)

- Каталог, поиск, подборки и фильтры.
- Выбор источника, серий, озвучки и субтитров, когда они доступны.
- Избранное, история просмотра и сохранение прогресса.
- Оценки, отзывы и профили пользователей.
- Светлая и тёмная темы, интерфейс для компьютера и телефона.

<details>
<summary>Ещё скриншоты</summary>

Главная в светлой теме:

![Главная страница yaneMedia в светлой теме](assets/screenshots/home-light.png)

Каталог фильмов:

![Каталог фильмов в тёмной теме](assets/screenshots/catalog-dark.png)

Страница фильма:

![Страница фильма с выбором источника](assets/screenshots/media-dark.png)

Мобильная версия:

<img src="assets/screenshots/mobile-dark.png" width="375" alt="Главная страница на телефоне">

</details>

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
