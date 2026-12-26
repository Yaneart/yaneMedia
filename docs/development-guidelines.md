# Разработка yaneMedia

Начни с действия пользователя. По [описанию продукта](product.md) определи режим,
найди действующий вызов, его реализацию и ближайший тест. Для изменения контракта
проследи путь от клиента до хранилища или поставщика данных и обратно.

Для локальной проверки Public рядом с работающим сервером используй
[изолированный запуск](../LOCAL_SETUP.md#разработка-рядом-с-работающим-сервером).
Стенд запускается командой `./scripts/dev.sh up` из корня проекта.

## Где разместить код

| Ответственность | Где искать пример |
| --- | --- |
| Сборка приложения, провайдеры, фоновые задачи всей сессии | В [app](../frontend/src/app/UserMediaCanonicalization.tsx). Общие [пути маршрутов](../frontend/src/shared/routing/routes.ts) доступны нижним слоям без импорта из app. |
| Связь нескольких действий | На [странице медиа](../frontend/src/pages/media/ui/MediaCommunity.tsx) или в переиспользуемом [виджете](../frontend/src/widgets/people/index.ts). При переносе проверь, сохраняются ли выбор вкладки и черновик при её скрытии. |
| Действие, данные, универсальный UI | Действие принадлежит features, модель и клиент её API — entities. Для UI без предметной логики проверь [экспорты shared](../frontend/src/shared/index.ts) и [руководство по UI](ui-guidelines.md). |
| HTTP, бизнес-правила, SQL | Внутри модуля Nest раздели [контроллер](../backend/src/media-comments/media-comments.controller.ts), [сервис](../backend/src/media-comments/media-comments.service.ts) и [репозиторий](../backend/src/media-comments/media-comments.repository.ts). Общие механизмы HTTP находятся в platform/http. |

На frontend импортируй через публичный вход среза по направлению
`app → pages → widgets → features → entities → shared`. Связь двух страниц или
двух features собирай выше. Исключения для вложенных данных перечислены в
[архитектуре frontend](frontend-architecture.md). Например, комментарий использует
`mapReviewAuthor` из `@/entities/review`. На backend подключай экспортируемый
сервис модуля-владельца. Перед добавлением зависимости проверь состав обеих
[сборок backend](backend-architecture.md).

Из `frontend` запусти `bun test ./test/uiConventions.test.ts`.
[Тест](../frontend/test/uiConventions.test.ts) проверяет JSX `<select>` и две
границы импортов. Нижние слои не могут зависеть от `app`, а одна страница
не может импортировать другую. Точка входа `src/main.tsx` подключает `app`,
маршрутизатор в `app` может загружать разные страницы. Проверка использует
`tsconfig.app.json` для разрешения относительных путей и алиасов, включая
импорты типов, реэкспорты и `import()` со строковым литералом.
Вычисляемые пути и неразрешённые модули эта проверка пропускает.

## Контракт и ошибки

1. Сопоставь [запрос комментария](../frontend/src/entities/media-comment/api/mediaCommentApi.ts)
   с контроллером. Проверь метод, кодирование идентификатора, cookie, CSRF, тело,
   пагинацию, статус и преобразование ответа. Для записи проверь доступ на сервере,
   включая чужую запись и ограничения аккаунта.
2. Различай отсутствующее поле, явный `null` и неверный тип. Если лишний ключ
   должен давать 400, проверь его [до удаления через whitelist](../backend/src/platform/http/strict-body-fields.guard.ts).
   В [HTTP-тесте профиля](../backend/test/profile/profile-http.spec.ts) проверь также,
   что отказ не вызвал запись и сохранился порядок проверок доступа и частоты.
3. Разбирай внешний JSON как `unknown` до записи в кеш. В [рекомендациях](../backend/src/media/media-recommendations.service.ts)
   запись без ID или названия пропускается, неверный контейнер даёт 503.
   В [потоке доступности](../frontend/src/entities/media-source/api/streamMediaAvailability.ts)
   проверь [структуру события](../frontend/src/entities/media-source/api/mediaAvailabilityDto.ts)
   до передачи прогресса. Обрыв после pending и повреждённый complete должны
   оставить результат незавершённым. [Тесты потока](../frontend/test/mediaAvailability.test.ts)
   различают допустимый null и пропуск поля.
4. Сверь статус и код с [фильтром ошибок](../backend/src/platform/http/api-error/api-exception/api-exception.filter.ts).
   Сохрани доменный код. Для обычного 404 исключи путь и query из сообщения.
   Для 502 и 503 проверь реакцию клиента на `UPSTREAM_UNAVAILABLE`.

## Запись и чтение данных

**Владелец транзакции** открывает её вокруг всей атомарной операции и передаёт
`tx` во вложенные вызовы. Независимый запрос через общий пул может пережить откат.
При добавлении связи с произведением найди все места записи, включая фоновые
задачи, удаление, очистку списков и обрезку прогресса.

- История, избранное, прогресс, оценки, рецензии, уведомления о релизах,
  отключения Telegram и «Посмотреть вместе» используют [writeUserMedia](../backend/src/user-media/user-media-write.ts).
  В открытой транзакции планировщика проверь `lockUserMedia` и обработку редиректа.
- До блокировки строк работ и пользователей писатель берёт разделяемую блокировку,
  [слияние](../backend/src/media/registry/media-registry.service.ts) сразу берёт исключительную.
  После ожидания перечитай ссылки отдельным запросом при READ COMMITTED.
  Для комментариев публикация блокирует строку работы через FOR UPDATE.
  Сверь [порядок блокировок и разрешение конфликтов](backend-architecture.md).
- В [тесте слияния](../backend/test/media/registry/user-media-merge-postgres.integration.spec.ts)
  проверь оба порядка операций на отдельных соединениях, итоговые ссылки,
  сохранность данных и отсутствие дублей. Для новой таблицы определи, какая
  запись выигрывает при равном времени и что происходит при повторном переносе.

**Курсор** должен воспроизводить полный порядок SQL. Для избранного и оценок
[курсор v2](../backend/src/profile/profile-collection-cursor.service.ts) хранит время
PostgreSQL до микросекунд и `media_ref`. Дата из JSON с миллисекундами потеряет
часть границы. Проверь [соседние страницы](../backend/test/profile/profile-postgres.integration.spec.ts)
при разных временах внутри одной миллисекунды, равных временах и старом курсоре.

## Запросы, кеши и освобождение ресурсов

- В [MediaCatalog](../frontend/src/widgets/media-catalog/ui/MediaCatalog.tsx) отделяй
  черновик от применённых фильтров URL. Обычный каталог загружается при
  `searchStatus === 'idle'`. [AppShell](../frontend/src/app/layout/AppShell.tsx)
  отдельно предзагружает данные при намерении перейти по ссылке. Проверь
  [прямой вход с поиском и сброс](../frontend/test/mediaCatalogSearch.test.tsx)
  с пустым и свежим кешем. При возврате через историю браузера отдельно посчитай
  запросы поиска и каталога.
- Для списка разрешай ссылки пакетно. В [сервисе каталога](../backend/src/media/catalog/media-catalog.service.ts)
  после возможного слияния маршруты читаются повторно. Для кеша задай ключ,
  срок свежести, допустимость устаревшего ответа, предел размера и вытеснение.
  Здесь запасные карточки свежи 5 минут, при сбое доступны ещё 30 минут.
  Предел — 500 карточек. Первой вытесняется та, которую дольше всего не обновляли.
  [Проверь](../backend/test/media/catalog/media-catalog.service.spec.ts) истечение срока
  с управляемыми часами, одновременные обращения и повтор после ошибки.
- Назначь владельца асинхронной операции и условия её завершения. Например,
  [MediaView](../frontend/src/pages/media/ui/MediaView.tsx) продлевает выбранную комнату
  владельца даже на паузе. [useRoomRenewal](../frontend/src/features/rooms/useRooms.ts)
  исключает перекрытие запросов, при смене комнаты, аккаунта или размонтировании
  снимает таймеры и отменяет запрос. Проверь поздний ответ после смены владельца.
  Для подписок и устройств освобождай только ресурсы своей операции, как в
  [проверке двух звонков](../frontend/test/voice.test.ts).

## Как выбрать проверку

Воспроизведи дефект до исправления и оставь регрессионный тест. Для преобразования
данных выбери тест функции и её потребителя, для API — клиентский запрос и HTTP
через Nest, для SQL и гонок — PostgreSQL. Для интерфейса добавь
[проверки в браузере](ui-guidelines.md). Ниже независимые примеры для PowerShell.
Выбирай только затронутые сценарии. Пропущенный набор не подтверждает результат.

### Frontend

Из `frontend` запускай [скрипты пакета](../frontend/package.json) через `bun run`.
Они изолируют модульные подмены по файлам и задают режим до импорта.
Пример Home проверяет порядок вкладок профиля и прогресс подготовки торрента.
Public проверяет восстановление без запуска серверной сессии.

```powershell
bun run test ./test/publicProfilePresentation.test.ts ./test/torrentLoading.test.tsx
bun run test:public
```

В [Home](home-torrent.md) серверный TorrServer проверяй через `bun run test:torrent`.
В Public для подключения [yaneCompanion](companion.md) используй `bun run test:companion`,
для локального плеера — `bun run test:local-playback`. При изменении общего пути
проверь и доступную функцию, и запрет серверного запуска в Public.

### PostgreSQL

Из `backend` в отдельной сессии укажи в `DATABASE_URL` пустую одноразовую БД.
Применяй миграции только после проверки адреса. Пример для конфликта email
и отката вложенной транзакции в [auth](../backend/test/auth/auth-postgres.integration.spec.ts).

```powershell
npm.cmd run db:migrate
$env:AUTH_POSTGRES_TEST = '1'
npm.cmd test -- --runInBand --runTestsByPath test/auth/auth-postgres.integration.spec.ts
```

Для других сценариев замени флаг и путь в последней паре команд.

| Флаг со значением `1` | Путь от backend |
| --- | --- |
| `HISTORY_POSTGRES_TEST` | [test/history/history-postgres.integration.spec.ts](../backend/test/history/history-postgres.integration.spec.ts) |
| `FAVORITES_POSTGRES_TEST` | [test/favorites/favorites-postgres.integration.spec.ts](../backend/test/favorites/favorites-postgres.integration.spec.ts) |
| `CONTINUE_WATCHING_POSTGRES_TEST` | [test/continue-watching/continue-watching-postgres.integration.spec.ts](../backend/test/continue-watching/continue-watching-postgres.integration.spec.ts) |
| `PROFILE_POSTGRES_TEST` | [test/profile/profile-postgres.integration.spec.ts](../backend/test/profile/profile-postgres.integration.spec.ts) |
| `MEDIA_REGISTRY_POSTGRES_TEST` | [test/media/registry/user-media-merge-postgres.integration.spec.ts](../backend/test/media/registry/user-media-merge-postgres.integration.spec.ts) |

Передавай репозиторию транзакцию из [itWithRollback](../backend/test/postgres-transaction.ts),
чтобы вложенные операции использовали savepoint. Для независимых транзакций
создай уникальные фикстуры и удали их по ID в finally. После теста проверь
с другого соединения, что в затронутых таблицах не осталось тестовых данных.

### Состав поставки и переключение режима

Из корня проверь итоговую конфигурацию без запуска сервисов. Для Home ожидается
TorrServer, для Public он исключён. В обеих конфигурациях внутренний порт backend
для Caddy остаётся 3000 даже при `PORT=3100` в env_file.

```powershell
docker compose -f compose.yaml config --services
docker compose -f compose.yaml -f compose.public.yaml config --services
```

Для проверки порта сравни `services.backend.environment.PORT` в `config --format json`
с теми же файлами. Не публикуй полный вывод с секретами. Для Laptop из Bash
используй [обёртку](../deploy/laptop/compose.sh) `bash deploy/laptop/compose.sh config --services`.
Она допускает пять сервисов и отклоняет унаследованный профиль home-torrent.
Для обновления каталога сохрани тот же набор файлов по [инструкции каталога](../CATALOG_ASSETS_GUIDE.md).

Из `backend` с доступным Docker проверь границы сборок и Compose первой командой.
Для смены режима нужны также [условия LC012 и актуальные образы](home-torrent.md).
Последние две строки запускают [изолированный стенд](../backend/test/deployment/mode-switch.integration.spec.ts)
без сборки. Проверь Home → Public → Home, готовность torrent
`ready → disabled → ready` и сохранность данных.

```powershell
npm.cmd test -- --runInBand --runTestsByPath test/deployment/public-boundary.spec.ts test/deployment/compose-boundary.spec.ts
$env:LC012_DOCKER_TEST = '1'
npm.cmd test -- --runInBand --runTestsByPath test/deployment/mode-switch.integration.spec.ts
```

## Перед завершением

При изменении поведения, API, маршрутов, прав, режимов, версий или команд обнови профильный документ
из [оглавления](README.md) и его примеры. При переносе ответственности поправь
архитектурную схему и ссылки на код. Проверь пути и команды из указанного каталога.
В результате укажи режим, пройденные проверки, подменённые зависимости и оставшиеся пробелы.
