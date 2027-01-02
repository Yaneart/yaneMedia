# Публичные профили и пользовательский контент: API-контракт v1

Этот документ фиксирует принятый wire-контракт социальной части yaneMedia. Все маршруты имеют
префикс `/api/v1`. Ответы используют app-owned DTO и не раскрывают устройство базы данных или
ответы внешних провайдеров.

## Возможности

- Личная страница frontend: `/profile`; публичный профиль: `/u/:handle`; постоянная страница
  рецензии: `/reviews/:reviewId`.
- Оценка — целое число от 1 до 10. У пользователя может быть одна актуальная оценка произведения и
  одна активная рецензия на него.
- Рецензия показывается и в профиле автора, и на странице произведения. Обсуждение рецензии и
  комментарии к произведению — независимые ресурсы. Комментарии к произведению поддерживают
  одноуровневые ветки ответов.
- Видимость оценок и избранного настраивается независимо. История, прогресс, сессии и настройки
  безопасности всегда личные.
- Публичность профиля не даёт доступа к списку друзей или к их текущему просмотру.

## Друзья и общие списки

Пути ниже указаны относительно `/api/v1`. Нужна сессия пользователя, для изменений
действует CSRF-защита. Маршруты находятся в [модуле друзей](../backend/src/media/friends.rs) и [комнатах](../backend/src/media/friends/rooms.rs).

| Метод и путь | Назначение |
| --- | --- |
| `GET /friends` | `relationships` с полями `userId` и `status` для каждой связи |
| `GET /friends/directory` | Карточки связанных пользователей. Параметр `handles` задаёт до 20 точных имён через запятую |
| `GET /friends/inbox` | Уведомления `items` и собственные настройки `visible`, `shareWatching` |
| `POST /friends/read` | Пометить свои уведомления прочитанными по массиву `ids` |
| `POST /friends/visibility` | Тело `{ visible: boolean }` управляет показом онлайна |
| `POST /friends/watching` | Такое же тело управляет показом текущего просмотра |
| `POST /friends/:userId/:action` | UUID другого пользователя и действие. Необязательный параметр запроса `notificationId` связывает ответ с уведомлением |
| `GET /rooms/watchlist/:peer` | Массив `mediaRef` для пары друзей, в пути UUID друга |
| `POST /rooms/watchlist/:peer` | Тело `{ action, mediaRef }`, в ответе обновлённый массив |

Заявка `request` видна отправителю как `outgoing`, получателю как `incoming`.
Отправитель может её отменить (`cancel`), получатель принять (`accept`) или
отклонить (`decline`). После принятия статус у обоих `friends`. Действие
`remove` удаляет дружбу. Блокировка `block` видна инициатору как `blocked`,
снятие через `unblock` не восстанавливает прежнюю дружбу. При взаимной блокировке
каждый снимает свою. Поиск по имени показывает `unavailable` пользователю,
которого заблокировали, если он сам не заблокировал собеседника.

Для `accept`, `decline` и `cancel` устаревший `notificationId` даёт 404.
Прочитанная заявка остаётся во входящих до решения. При принятии отправитель
получает новый идентификатор уведомления. После прочтения оно исчезает.
Чужие идентификаторы в `ids` не меняют состояние прочтения.

У новых аккаунтов онлайн и просмотр видны друзьям. Для существующих аккаунтов
показ просмотра включён при наличии записи в `shared_watching`. Поле `online`
отсутствует при скрытом статусе. Отдельная настройка показа просмотра позволяет
другу получить `watching` и `watchId` для [запроса в комнату](./watch-party.md).
Отсутствие поля и значение `false` имеют разный смысл.

Список доступен обоим участникам подтверждённой дружбы. При отсутствии связи
API возвращает 404. Действие `add` добавляет новое произведение в начало без
дубликатов, `remove` убирает его. Изменение массива выполняется в PostgreSQL.
Повторное добавление не меняет порядок. Если произведения объединили,
запись по старому ключу применяется к новому. Удаление дружбы или блокировка
удаляет и список пары. Личное избранное хранится отдельно.

Оба действия принимают канонический ключ `work_<uuid>` в нижнем регистре.
После успешной записи оба участника получают `refresh`, в том числе при повторе
уже выполненного действия. Список хранит только ключи. Доступность карточки
Web проверяет отдельно через `POST /media/summaries/resolve`. Если карточка
недоступна, ключ по-прежнему можно удалить. Для просмотра каждый участник
выбирает собственный источник.

## Общие правила

### Идентификаторы и даты

- `handle` нормализуется в нижний регистр и соответствует `^[a-z0-9_]{3,30}$`. Начальный список
  запрещённых имён: `admin`, `api`, `login`, `register`, `profile`, `profiles`, `settings`,
  `reviews`, `comments`, `reports`, `media`, `auth`, `health`. К нему автоматически добавляются
  занятые верхнеуровневые маршруты приложения; одно правило используется при проверке доступности и
  сохранении.
- Read-route принимает `handle` без учёта регистра, возвращает нормализованный `handle` и
  `Content-Location` канонического API URL. Frontend сравнивает его с route-param и заменяет URL на
  `/u/<нормализованный-handle>`. Синтаксически неверный или неизвестный handle даёт одинаковый
  `PROFILE_NOT_FOUND`.
- `mediaRef` — существующий канонический app-owned идентификатор вида `work_*`. Legacy locator и
  provider ID не принимаются социальными write-маршрутами и не возвращаются публично.
- `reviewId`, `commentId` и `reportId` — непрозрачные стабильные публичные идентификаторы с
  префиксами `review_`, `comment_`, `media_comment_` и `report_` и случайной UUIDv4-частью. По ним
  нельзя восстановить внутренний ключ или порядок создания записей.
- Все даты — UTC в ISO 8601 с суффиксом `Z`.

### Аутентификация и защита записи

- `guest` — запрос без действующей сессии; `user` — пользователь с действующей сессией;
  `verified user` — пользователь с подтверждённым email; `admin` — пользователь с отдельно
  проверенной сервером ролью администратора.
- Публичные GET-маршруты разрешены гостю. Если они возвращают `viewerActions`, сессия читается
  опционально, а ответ имеет `Cache-Control: private, no-store`.
- Все личные маршруты и mutations требуют сессионную cookie. Все небезопасные методы дополнительно
  требуют существующую CSRF-проверку (`X-yaneMedia-CSRF: 1` и допустимый Origin).
- Публиковать рецензии, комментарии и жалобы может только `verified user`. Оценку можно поставить
  после входа; подтверждение email для неё не требуется.
- Отсутствующая или недействительная сессия даёт `401`; недостаточные права — `403`. Публичное
  чтение скрытого, удалённого или несуществующего чужого контента одинаково даёт `404`.

### Конверты ответа

Успех с body сохраняет действующее правило backend:

```ts
type ApiSuccess<T> = { data: T };
```

Ответы `204 No Content`, `304 Not Modified` и SSE не оборачиваются и не содержат JSON body.

Ошибка имеет единый контракт:

```ts
type ApiError = {
  error: {
    code: string;
    message: string;
    details?: {
      fields?: Array<{
        path: string;
        code: string;
        message: string;
      }>;
    };
  };
};
```

`message` пригоден для показа пользователю, но клиентская логика опирается только на `code`.
`details.fields` допустим для ошибок валидации и исправимых пользователем конфликтов конкретного
поля, например `HANDLE_TAKEN`. Он не содержит переданные секреты или полный пользовательский текст.

Стабильные доменные коды являются единым контрактом всего `/api/v1`, а не только social-маршрутов;
старые HTTP-enum коды вроде `BAD_REQUEST` не возвращаются. Social DTO используют route-scoped
strict validation с отклонением неизвестных полей. Глобальная валидация удаляет лишние поля для
старых endpoint, а строгие social-границы дополнительно отклоняют их с `VALIDATION_FAILED`.

Обязательные стабильные коды:

| HTTP | `code`                        | Значение                                          |
| ---- | ----------------------------- | ------------------------------------------------- |
| 400  | `VALIDATION_FAILED`           | Неверные поля body, query или path                |
| 400  | `CURSOR_INVALID`              | Cursor повреждён или относится к другой выдаче    |
| 400  | `MEDIA_REF_INVALID`           | Идентификатор не является каноническим `work_*`   |
| 401  | `AUTH_REQUIRED`               | Нужна действующая сессия                          |
| 403  | `EMAIL_VERIFICATION_REQUIRED` | Для публикации нужен подтверждённый email         |
| 403  | `ACTION_FORBIDDEN`            | Роль или владение не разрешает действие           |
| 404  | `PROFILE_NOT_FOUND`           | Публичный профиль не найден                       |
| 404  | `MEDIA_NOT_FOUND`             | Каноническое произведение не найдено              |
| 404  | `REVIEW_NOT_FOUND`            | Рецензия недоступна читателю                      |
| 404  | `COMMENT_NOT_FOUND`           | Комментарий недоступен читателю                   |
| 409  | `HANDLE_TAKEN`                | Нормализованный handle уже занят                  |
| 409  | `REVIEW_ALREADY_EXISTS`       | У автора уже есть активная рецензия произведения  |
| 409  | `REPORT_ALREADY_EXISTS`       | Пользователь уже отправил активную жалобу на цель |
| 409  | `EDIT_CONFLICT`               | Ресурс изменился после версии клиента             |
| 413  | `PAYLOAD_TOO_LARGE`           | Превышен лимит запроса или файла                  |
| 415  | `AVATAR_TYPE_UNSUPPORTED`     | Формат аватара не разрешён                        |
| 429  | `RATE_LIMITED`                | Превышен лимит; сервер возвращает `Retry-After`   |

### Cursor-пагинация

Все списки социальной части используют одинаковый контракт:

```ts
type CursorPage<T> = {
  items: T[];
  nextCursor: string | null;
  newerCursor?: string;
};
```

- Query-параметры: `cursor` — непрозрачная строка; `limit` — целое число `1..50`, по умолчанию
  `20`. Только для комментариев к рецензиям доступен `after=<newerCursor>`. Его нельзя совмещать с `cursor`. Он
  возвращает добавленные позже элементы в возрастающем порядке. Offset-пагинация не поддерживается.
- Cursor подписан сервером или иначе защищён от подмены, хранит граничный tuple keyset-пагинации и
  привязан к маршруту, владельцу выдачи, сортировке и фильтрам. Для сортировок по изменяемым полям
  (`updated`, `rating_*`) первая страница создаёт краткоживущий неизменяемый snapshot упорядоченных
  публичных ID, а cursor ссылается на него. Клиент cursor не разбирает.
- При изменении сортировки, фильтра или владельца cursor становится недействительным и даёт
  `CURSOR_INVALID`. Истёкший cursor также даёт эту ошибку, а не молча начинает выдачу заново.
- Равные timestamps всегда разрешаются стабильным tie-break key. `nextCursor: null` означает конец.
  `total` не возвращается, чтобы не давать ложной точности и не раскрывать скрытые записи.
- Новые элементы, появившиеся до уже пройденной границы, не дублируют и не сдвигают оставшиеся
  страницы. Удалённые или скрытые элементы пропускаются без пустых искусственных страниц.

Порядок по умолчанию:

- оценки и избранное профиля — `createdAt DESC, mediaRef DESC`; рецензии профиля —
  `createdAt DESC, reviewId DESC`;
- рецензии произведения: `new` — `createdAt DESC, reviewId DESC`, `updated` —
  `updatedAt DESC, reviewId DESC`, `rating-high`/`rating-low` — `rating`, затем `createdAt DESC`,
  затем `reviewId DESC`; рецензии без актуальной оценки идут после оценённых;
- комментарии обоих типов — `createdAt ASC, commentId ASC`. У произведений `cursor`
  задаёт только нижнюю границу. У рецензий он также фиксирует верхнюю границу
  первой страницы. Каждая страница обсуждения рецензии, включая пустую и финальную,
  возвращает `newerCursor` для запроса сообщений после этой верхней границы.
  Поэтому сначала дочитайте страницы по `nextCursor`, затем используйте `after`.

## DTO

```ts
type PublicUser = {
  handle: string;
  displayName: string;
  avatarUrl: string | null;
};

type AuthorProjection =
  | { state: "active"; user: PublicUser }
  | { state: "deleted"; label: "Удалённый пользователь" };

type PublicProfile = PublicUser & {
  isSponsor?: true;
  avatarFrame?: "gold" | "aurora" | "ruby" | "neon";
  bio: string;
  joinedAt: string;
  visibility: {
    ratings: boolean;
    favorites: boolean;
  };
  counts: {
    reviews: number;
    comments: number;
    ratings: number | null;
    favorites: number | null;
  };
};

type PrivateProfile = PublicProfile & {
  sponsorUntil?: string | null;
  email: string;
  emailVerified: boolean;
};

type ProfileSettings = {
  ratingsVisibility: "public" | "private";
  favoritesVisibility: "public" | "private";
};

type Rating = {
  media: MediaSummaryDto;
  value: number;
  createdAt: string;
  updatedAt: string;
};

type RatingSummary = {
  average: number | null;
  count: number;
  distribution: Record<
    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "10",
    number
  >;
};

type ViewerActions = {
  canEdit: boolean;
  canDelete: boolean;
  canComment: boolean;
  canReport: boolean;
  canModerate: boolean;
};

type ReviewSummary = {
  reviewId: string;
  media: MediaSummaryDto;
  author: AuthorProjection;
  title: string;
  excerpt: string | null;
  bodyState: "excerpt" | "spoiler-hidden";
  isSpoiler: boolean;
  rating: number | null;
  commentCount: number;
  createdAt: string;
  updatedAt: string;
  viewerActions: ViewerActions;
};

type ReviewDetail = Omit<ReviewSummary, "excerpt" | "bodyState"> & {
  body: string | null;
  bodyState: "visible" | "spoiler-hidden";
};

type OwnReviewSummary = ReviewSummary & {
  publicationState: "published" | "moderation-hidden";
};

type OwnReviewDetail = Omit<ReviewDetail, "body" | "bodyState"> & {
  body: string;
  bodyState: "visible";
  publicationState: "published" | "moderation-hidden";
};

type ReviewComment = {
  commentId: string;
  author: AuthorProjection;
  body: string;
  createdAt: string;
  updatedAt: string;
  viewerActions: Pick<
    ViewerActions,
    "canEdit" | "canDelete" | "canReport" | "canModerate"
  >;
};

type MediaComment = {
  commentId: string;
  parentCommentId: string | null;
  deleted: boolean;
  author: AuthorProjection;
  body: string;
  createdAt: string;
  updatedAt: string;
  viewerActions: {
    canEdit: boolean;
    canDelete: boolean;
    canReply: boolean;
    canReport: boolean;
    canModerate: boolean;
  };
};

type ReportReceipt = {
  reportId: string;
  status: "received";
  createdAt: string;
};
```

`AuthorProjection` — discriminated union: у живого автора имя берётся только из `user.displayName`,
у удалённого доступен только фиксированный label. Внешний DTO не содержит прежние `handle`, имя или
avatar удалённого аккаунта. `bio` всегда строка и равен `""`, если описание не заполнено. Публичные
DTO никогда не содержат email, внутренний
`userId`, токены, session ID, provider payload, историю, прогресс, IP, moderation reason, report
author или служебные timestamps.

`AuthUserDto` и frontend `AuthUser` содержат только `displayName`, приватный `email` и `createdAt`.
Маршруты `/auth/register`, `/auth/login` и `/auth/me` не возвращают внутренний ID; он остаётся только
в request context backend. Frontend разделяет account query-cache по приватному email текущей сессии.

`MediaSummaryDto` — существующая публичная проекция из `media/dto/media-summary.dto.ts`; социальная
часть не создаёт второй несовместимый media summary. Его поле `rating` остаётся внешним рейтингом
произведения, а пользовательская оценка yaneMedia находится только в `Rating.value` или
`ReviewSummary.rating`.

Публичные `counts.reviews` и `counts.comments` учитывают только контент, доступный обычному
публичному читателю. Авторское удаление, moderation hide/restore и скрытие родительской рецензии
атомарно меняют счётчики и инвалидируют их cache. Личные полные счётчики при необходимости входят
только в private DTO.

## Маршруты

### Личный профиль и настройки

| Метод и путь                               | Доступ | Body / результат                                          |
| ------------------------------------------ | ------ | --------------------------------------------------------- |
| `GET /profile`                             | user   | `PrivateProfile`                                          |
| `PATCH /profile`                           | user   | `{ displayName?, handle?, bio? }` → `PrivateProfile`      |
| `GET /profile/settings`                    | user   | `ProfileSettings`                                         |
| `PATCH /profile/settings`                  | user   | частичный `ProfileSettings` → полный `ProfileSettings`    |
| `GET /profile/handle-availability?handle=` | user   | `{ handle, available }`; отдельный строгий rate limit     |
| `GET /profile/kids-pin`                    | user   | `{ configured, email }`                                   |
| `PUT /profile/kids-pin`                    | user   | `{ pin, password }` → статус PIN                          |
| `DELETE /profile/kids-pin`                 | user   | `{ password }` → статус PIN                               |
| `POST /profile/kids-pin/verify`            | user   | `{ pin, email }` → `{ verified: true }`                   |
| `PUT /profile/avatar`                      | user   | `multipart/form-data` с одним `avatar` → `PrivateProfile` |
| `PATCH /profile/avatar-frame`              | user   | `{ frame }` → `PrivateProfile` (только спонсор)             |
| `DELETE /profile/avatar`                   | user   | `PrivateProfile`                                          |
| `GET /profile/ratings`                     | user   | `CursorPage<Rating>` независимо от публичности            |
| `GET /profile/reviews`                     | user   | `CursorPage<OwnReviewSummary>` включая moderation-hidden  |
| `GET /profile/reviews/:reviewId`           | author | `OwnReviewDetail` собственной рецензии                    |
| `GET /profile-assets/:objectKey`           | guest  | bytes опубликованного app-owned avatar                    |

Статус PIN содержит `configured` и `email`. До привязки почты у аккаунта Telegram
`email=null`. Установка и удаление без пароля аккаунта возвращают 403
`KIDS_PASSWORD_INVALID`. PIN передаётся строкой из четырёх цифр, включая ведущие нули.
При проверке чужой email даёт 401, отсутствие PIN — 404 `KIDS_PIN_NOT_CONFIGURED`,
неверный код — 403 `KIDS_PIN_INVALID`. Каждая из трёх операций записи или проверки
допускает пять попыток в минуту. При 429 учитывайте `Retry-After`.

`PATCH` принимает хотя бы одно поле. `displayName` после trim имеет длину `2..50`, `handle` —
`3..30`, `bio` — `0..300`. Неизвестные поля отклоняются. Смена email, пароля и сессий не входит в
эти маршруты. Избранное владельца продолжает обслуживать существующий личный `/favorites`, история —
`/history`, прогресс — `/continue-watching`; публичных аналогов истории и прогресса нет.

Загружайте один файл JPEG, PNG или WebP до 5 МиБ включительно и 40 млн пикселей.
Сервер сверяет MIME с содержимым, учитывает ориентацию, обрезает изображение по центру
и сохраняет WebP 512×512. Превышение размера даёт 413, неверный формат или слишком
много пикселей — 415. SVG, внешние URL и пути к файлам запрещены.

В `avatarUrl` приходит `/api/v1/profile-assets/avatar_<uuid>.webp` либо `null`.
GET доступен гостю и возвращает только опубликованный файл с `Cache-Control: public, no-cache`.
При совпадении ETag сервер отвечает 304. После замены или удаления прежний URL даёт 404.
Повтор PUT создаёт новый URL, повтор DELETE оставляет `avatarUrl: null`.

Рамку может менять только владелец с активным спонсорством. Для `frame` допустимы
`gold`, `aurora`, `ruby`, `neon` и `null` для снятия рамки. При отсутствии или истечении
спонсорства сервер отвечает 403 с кодом `SPONSOR_REQUIRED`.

### Публичный профиль

| Метод и путь                      | Доступ | Результат                                                       |
| --------------------------------- | ------ | --------------------------------------------------------------- |
| `GET /profiles?q=...`             | guest  | До 20 совпадений с именем или началом handle                    |
| `GET /profiles/:handle`           | guest  | `PublicProfile`                                                 |
| `GET /profiles/:handle/ratings`   | guest  | `CursorPage<Rating>` либо `404`, если список приватный          |
| `GET /profiles/:handle/favorites` | guest  | `CursorPage<MediaSummaryDto>` либо `404`, если список приватный |
| `GET /profiles/:handle/reviews`   | guest  | `CursorPage<ReviewSummary>`                                     |

Поиск сводит пробельные последовательности к одному пробелу. Имя ищется по подстроке
от 2 до 50 символов, handle по префиксу от 3 до 30 символов. Начальный `@` оставляет
только поиск по handle. Карточка возвращает нормализованный путь в `Content-Location`.
Блокировка между пользователями сохраняет гостевой доступ к этим публичным данным.
История и прогресс просмотра, контакты и настройки аккаунта в ответы не входят.

Признак публичности намеренно виден в `PublicProfile.visibility`. Для приватной коллекции её элементы
и count не раскрываются: count равен `null`, а endpoint отвечает `404` без ETag и shared cache.
Владелец читает личные данные через личные endpoints, а не получает исключение на публичном
маршруте.

### Оценки

| Метод и путь                           | Доступ | Body / результат                                          |
| -------------------------------------- | ------ | --------------------------------------------------------- |
| `GET /media/:mediaRef/rating`          | user   | `{ rating: Rating или null }` — только собственная оценка |
| `PUT /media/:mediaRef/rating`          | user   | `{ value: 1..10 }` → `Rating`; идемпотентный upsert       |
| `DELETE /media/:mediaRef/rating`       | user   | `204 No Content`; повторное удаление также `204`          |
| `GET /media/:mediaRef/ratings/summary` | guest  | `RatingSummary` только по публичным оценкам               |

Агрегат yaneMedia не подменяет рейтинги TMDB, IMDb, Кинопоиска или иных источников. Изменение
приватности немедленно исключает или добавляет оценки пользователя в публичный агрегат.

### Рецензии

| Метод и путь                            | Доступ        | Body / результат                                                    |
| --------------------------------------- | ------------- | ------------------------------------------------------------------- |
| `GET /media/:mediaRef/reviews?sort=new` | guest         | `CursorPage<ReviewSummary>`                                         |
| `POST /media/:mediaRef/reviews`         | verified user | `{ title, body, isSpoiler }` → `ReviewDetail`, статус `201`         |
| `GET /reviews/:reviewId`                | guest         | `ReviewDetail`; hidden доступна автору только через личный API      |
| `GET /reviews/:reviewId/content`        | guest         | `{ body }`; явное раскрытие spoiler body                            |
| `PATCH /reviews/:reviewId`              | author        | `{ title?, body?, isSpoiler?, expectedUpdatedAt }` → `ReviewDetail` |
| `DELETE /reviews/:reviewId`             | author        | `204 No Content`; повтор владельцем также `204`                     |

`title` после trim имеет длину `1..120`; `body` после нормализации переводов строк и внешних
пробелов — `20..10 000`. Оба поля — plain text; HTML не интерпретируется. `PATCH` требует хотя бы
одно изменяемое поле и `expectedUpdatedAt`. Несовпадение версии даёт `EDIT_CONFLICT`.
Длина считается в кодовых точках Unicode, как в редакторе Web и PostgreSQL.
Пропущенные поля сохраняют значение. Явный `null` и нулевой символ в тексте дают
400 `VALIDATION_FAILED`. Скрытая рецензия занимает место активной. После слияния
ссылка на произведение ведёт к общей карточке. Из нескольких активных рецензий
автора остаётся последняя по `updatedAt`, затем по `reviewId`. Старый ID
вытесненной рецензии и её текст дают 404.

Оценка и рецензия — независимые ресурсы. Создание, изменение или удаление рецензии не создаёт, не
меняет и не удаляет оценку. Поле `rating` в review DTO показывает актуальную оценку автора на момент
чтения и может быть `null`.

List endpoints никогда не возвращают полный body: для обычной рецензии они дают безопасный
plain-text `excerpt` до 280 символов, для spoiler — `excerpt: null`. Detail обычной рецензии
возвращает body сразу; detail spoiler-рецензии возвращает `body: null` и
`bodyState: "spoiler-hidden"`. Body spoiler выдаёт только `/content`, вызванный после явного действия
пользователя. `/content` всегда использует `Cache-Control: private, no-store` и заново проверяет
видимость; после hide/delete он отвечает тем же `404`, что отсутствующий ресурс.
Личные `/profile/reviews/:reviewId` и `/profile/reviews/media/:mediaRef` возвращают автору полный собственный body, включая
spoiler и moderation-hidden состояние, с `Cache-Control: private, no-store`, но без внутренней
причины модерации.

Выдача произведения принимает `sort=new|updated|rating-high|rating-low`; значение по умолчанию —
`new`. Рецензии без оценки идут после оценённых в обеих сортировках по оценке.

### Комментарии

| Метод и путь                       | Доступ        | Body / результат                                |
| ---------------------------------- | ------------- | ----------------------------------------------- |
| `GET /reviews/:reviewId/comments`  | guest         | `CursorPage<ReviewComment>`                     |
| `POST /reviews/:reviewId/comments` | verified user | `{ body }` → `ReviewComment`, статус `201`      |
| `PATCH /comments/:commentId`       | author        | `{ body, expectedUpdatedAt }` → `ReviewComment` |
| `DELETE /comments/:commentId`      | author        | `204 No Content`; повтор владельцем также `204` |

Комментарий после trim должен быть непустым и не длиннее `2 000` символов. Это plain text.
`parentId`, reply tree и произвольная глубина не принимаются. Нельзя добавлять комментарии к
удалённой или скрытой рецензии. При гонке с удалением рецензии транзакция не оставляет orphan.

### Комментарии к произведению

| Метод и путь                            | Доступ        | Body / результат                               |
| --------------------------------------- | ------------- | ---------------------------------------------- |
| `GET /media/:mediaRef/comments`         | guest         | `CursorPage<MediaComment>`                     |
| `POST /media/:mediaRef/comments`        | verified user | `{ body, parentCommentId? }` → `MediaComment`  |
| `PATCH /media-comments/:commentId`      | author        | `{ body, expectedUpdatedAt }` → `MediaComment` |
| `DELETE /media-comments/:commentId`     | author        | `204 No Content`                               |

`parentCommentId` может ссылаться на корневой комментарий или его ответ. Backend всегда сохраняет
ссылку на корень, поэтому глубина отображения ограничена двумя уровнями. Лента пагинируется в
возрастающем порядке `createdAt, commentId`; frontend собирает загруженные элементы в ветки.
Удалённый корень с публичными ответами остаётся безопасной заглушкой без текста и автора. Поток
хранится и загружается отдельно от комментариев к рецензиям, metadata и playback API.

Скрытие корня закрывает всю ветку для чтения и новых ответов. На удалённый
комментарий ответить нельзя. Под удалённым корнем можно отвечать на видимые ответы.
Ответ на скрытое или удалённое сообщение либо на комментарий другого произведения
даёт `404 COMMENT_NOT_FOUND`. После слияния старая ссылка
возвращает `404 MEDIA_NOT_FOUND`. Откройте актуальную карточку перед повтором.

Оба типа комментариев отклоняют U+0000 с 400. Повтор успешного POST создаёт
новую запись. При потере ответа сначала обновите ленту. Повтор DELETE автора
возвращает 204, PATCH со старой версией — 409.

### Уведомления об ответах

| Метод и путь | Результат |
| --- | --- |
| `GET /media-comments/notifications/replies` | `{ count, items }` |
| `POST /media-comments/notifications/replies/:commentId/read` | Прочесть один ответ, 204 |
| `POST /media-comments/notifications/replies/read` | Прочесть все ответы, 204 |

Требуется сессия, для POST также CSRF. Получатель — автор сообщения, на которое
ответили. Ответ себе и блокировка в любом направлении исключают уведомление.
Список включает до 50 последних ответов по убыванию времени и ID, `count`
учитывает все доступные. Элемент содержит `commentId` ответа, `createdAt`,
`preview` до 160 символов, `slug`, `handle`, `displayName` и `avatarUrl`.
Скрытие или удаление ответа, адресата или корня исключает запись из выдачи.
Прочтение удаляет только свои уведомления, повтор безопасен.

### Жалобы и модерация

```ts
type ProfileModerationField = "avatar" | "bio" | "handle" | "displayName";

type CreateReport = {
  target:
    | { type: "review"; reviewId: string }
    | { type: "comment"; commentId: string }
    | { type: "profile"; handle: string; field?: ProfileModerationField };
} & (
  | {
      reason:
        "spam" | "abuse" | "hate" | "sexual_content" | "violence" | "spoiler";
      note?: string; // после trim 1..1000 символов
    }
  | { reason: "other"; note: string } // после trim 1..1000 символов
);

type ModerationDecision = {
  decision: string; // plain text после trim, 1..1000 символов
};

type AdminReport = {
  reportId: string;
  reporterUserId: string | null;
  target:
    | { type: "review"; reviewId: string }
    | { type: "comment"; commentId: string }
    | { type: "profile"; userId: string; field?: ProfileModerationField };
  preview?: ModerationPreview;
  snapshot?: ModerationPreview;
  reason: CreateReport["reason"];
  note: string | null;
  status: "open" | "resolved" | "rejected";
  decision: string | null;
  decidedByUserId: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
};
```

| Метод и путь                              | Доступ        | Body / результат                               |
| ----------------------------------------- | ------------- | ---------------------------------------------- |
| `POST /reports`                           | verified user | `CreateReport` → `ReportReceipt`, статус `201` |
| `GET /admin/reports`                      | admin         | `CursorPage<AdminReport>`                       |
| `POST /admin/reviews/:reviewId/hide`      | admin         | `ModerationDecision` → `204`                    |
| `POST /admin/reviews/:reviewId/restore`   | admin         | `ModerationDecision` → `204`                    |
| `POST /admin/comments/:commentId/hide`    | admin         | `ModerationDecision` → `204`                    |
| `POST /admin/comments/:commentId/restore` | admin         | `ModerationDecision` → `204`                    |
| `POST /admin/reports/:reportId/resolve`   | admin         | `ModerationDecision` → `204`                    |
| `POST /admin/reports/:reportId/reject`    | admin         | `ModerationDecision` → `204`                    |
| `POST /admin/reports/:reportId/hide-and-resolve` | admin | `ModerationDecision` → `204` |
| `GET /admin/hidden-publications` | admin | Страница скрытых публикаций |
| `GET /admin/moderation-events` | admin | Страница журнала |
| `GET /moderation/inbox` | user | Свои события и жалобы |

Нельзя жаловаться на собственный контент или повторно создавать активную жалобу на ту же цель.
Для `reason: "other"` пояснение обязательно; для остальных причин оно необязательно.
`GET /admin/reports` принимает `status=open|resolved|rejected|all`, `cursor` и `limit`; по умолчанию
возвращается очередь `open`. Размер страницы от 1 до 50, по умолчанию 20.
[Модели Web](../frontend/src/entities/moderation/model/moderation.ts) различают снимок цели
при подаче жалобы (`snapshot`) и текущее состояние (`preview`). В пояснении и решении
недопустимы U+0000 и угловые скобки. Лимит после нормализации — 1000 кодовых точек.

`resolve` и `reject` закрывают одну открытую жалобу, повтор даёт 404.
`hide-and-resolve` скрывает публикацию и закрывает все открытые жалобы на неё.
Для профиля возвращается 404, для удалённой публикации или уже закрытой жалобы — 409.
Повтор скрытия или восстановления без смены состояния возвращает 204 без нового события.

Списки скрытых публикаций и журнала принимают `offset` от 0 до 100000 и возвращают
`items` и `nextOffset` по 20 записей. В `inbox` приходят до 20 личных событий
и до 20 своих жалоб. Автор видит причину изменения видимости, без данных о жалобе,
заявителе и администраторе. Заявитель видит статус своей жалобы без текста решения.

### Модерация аккаунтов

Пользователь с действующей сессией читает свои последние заявки по каждому полю
через `GET /moderation/profile-change-requests`. POST на тот же путь принимает
`field` (displayName или handle), `value` и `reason` длиной 1–1000 символов.
Длина значения до 50 кодовых точек до нормализации. Для причины и решения
границы проверяем в кодовых точках после нормализации. U+0000 даёт 400. До исчерпания попыток или при открытой
заявке на это поле сервер отвечает 409. Лимит — 5 заявок в минуту с IP.

Остальные маршруты доступны только администратору. Поиск `GET /admin/users?q=...`
возвращает до 20 совпадений. `GET /admin/users/:userId` добавляет остаток попыток,
поддержку и открытые заявки. `GET /admin/users/:userId/moderation-events` показывает
журнал пользователя, включая старые события его публикаций. Журнал и очередь
`GET /admin/profile-change-requests` принимают `offset` от 0 до 100000, по 20 записей.

Записи ниже используют POST на `/admin/users/:userId/` с указанным окончанием,
полем `decision` (1–1000 символов) и лимитом 30 в минуту на операцию с IP. Все записи требуют
CSRF и возвращают 204 при успехе. Если целевой аккаунт принадлежит администратору, разрешено только изменение поддержки.

| Окончание пути | Поля и действие |
| --- | --- |
| `posting-restriction` | `days` от 1 до 90 запрещает публикации, 0 снимает запрет |
| `account-ban` | `banned: true` отзывает все сессии, `days` 1, 3, 7, 14, 30 или 90, без срока бан бессрочный. `false` снимает бан, нужен новый вход |
| `sponsorship` | `term` 30, 90 или 365 дней продлевает активный срок, `permanent` выдаёт бессрочный статус, `remove` снимает статус и рамку |
| `profile-field` | `field` avatar, bio, displayName или handle. Имя заменяется на «Пользователь», адрес генерируется заново |
| `profile-identity` | `field` displayName или handle, `action` edit с `value`, grant с `attempts` 1–3, unlimited для обоих полей или reject. Для reject обязателен `requestId` |

По одному `requestId` проходит одно решение для указанного пользователя и поля,
повтор даёт 409. Безлимит закрывает все открытые заявки аккаунта. После потери
ответа перечитайте карточку и журнал. Повтор продления или выдачи попыток без
заявки суммируется, временный запрет отсчитывается заново, сброс адреса создаёт
новый адрес. Снятие уже неактивного запрета не добавляет запись в журнал.

## Матрица прав

Права аддитивны: admin остаётся обычным пользователем и может владеть профилем или быть автором.
`owner` означает владельца профиля или собственной оценки, `author` — автора рецензии или
комментария. Admin не изменяет чужой текст от имени автора: дополнительная роль разрешает только
отдельные moderation actions с аудитом.

| Действие                                      | Guest | Authenticated user                       | Owner / author               | Дополнительное право admin                                |
| --------------------------------------------- | ----- | ---------------------------------------- | ---------------------------- | --------------------------------------------------------- |
| Читать публичный профиль и открытые коллекции | да    | да                                       | да                           | нет дополнительного права                                 |
| Читать приватные оценки/избранное             | нет   | нет                                      | своё через личный API        | только отдельным аудитируемым инструментом вне public API |
| Читать историю, прогресс, email и настройки   | нет   | нет                                      | только своё через личный API | не через public API                                       |
| Изменять профиль, приватность и avatar        | нет   | нет                                      | только своё                  | отдельные действия модерации полей                                                       |
| Читать и менять собственную оценку            | нет   | да, для своего аккаунта                  | да                           | нет                                                       |
| Читать доступную рецензию и комментарии       | да    | да                                       | да                           | нет                                                       |
| Публиковать рецензию или комментарий          | нет   | только после подтверждения email         | да                           | не позволяет писать от чужого имени                       |
| Изменять или удалять текст                    | нет   | нет                                      | только свой                  | нет                                                       |
| Отправлять жалобу                             | нет   | verified user, кроме собственного текста | то же ограничение            | решение выполняется отдельным admin action                |
| Видеть заявителя и служебное решение          | нет   | нет                                      | нет                          | да, через admin API                                       |
| Скрывать/восстанавливать контент              | нет   | нет                                      | нет                          | да, с причиной и аудитом                                  |

## Жизненный цикл и видимость

- Удаление автором — soft delete с немедленным исключением body из публичных ответов и cache.
  Стабильный URL чужому читателю отвечает `404`; повторное удаление тем же автором идемпотентно.
- Модерационное скрытие не меняет авторский текст. Автор видит `publicationState` через
  `/profile/reviews` без служебной причины; посторонний получает тот же `404`, что для отсутствующего
  ресурса.
- Восстановление доступно только admin и возвращает исходный текст, если автор не удалил ресурс.
  Авторское удаление приоритетнее модерационного восстановления.
- Удаление аккаунта анонимизирует сохранённые публичные рецензии и комментарии:
  `author: { state: "deleted", label: "Удалённый пользователь" }`. Email, прежний handle, имя и
  avatar не сохраняются в публичной проекции. Политика полного удаления контента оформляется отдельным пользовательским
  действием, а не побочным эффектом удаления аккаунта.
- `updatedAt` меняется только при содержательном изменении публичных полей. Идемпотентный повтор того
  же значения не переставляет запись в выдаче.

## Примеры

Публичный профиль:

```http
GET /api/v1/profiles/yaneart
```

```json
{
  "data": {
    "handle": "yaneart",
    "displayName": "Артём",
    "avatarUrl": "/api/v1/profile-assets/avatar_a1b2.webp",
    "bio": "Смотрю кино и аниме.",
    "joinedAt": "2026-10-11T12:00:00.000Z",
    "visibility": { "ratings": true, "favorites": false },
    "counts": { "reviews": 4, "comments": 18, "ratings": 27, "favorites": null }
  }
}
```

Создание оценки:

```http
PUT /api/v1/media/work_123e4567-e89b-42d3-a456-426614174000/rating
Content-Type: application/json
X-yaneMedia-CSRF: 1

{ "value": 9 }
```

```json
{
  "data": {
    "media": {
      "mediaRef": "work_123e4567-e89b-42d3-a456-426614174000",
      "slug": "dune-part-two-2024",
      "type": "movie",
      "title": "Дюна: Часть вторая",
      "year": 2024,
      "poster": { "url": "/api/v1/media/assets/poster/example.webp" },
      "genres": ["Фантастика", "Драма"]
    },
    "value": 9,
    "createdAt": "2026-10-11T12:10:00.000Z",
    "updatedAt": "2026-10-11T12:10:00.000Z"
  }
}
```

Создание рецензии:

```http
POST /api/v1/media/work_123e4567-e89b-42d3-a456-426614174000/reviews
Content-Type: application/json
X-yaneMedia-CSRF: 1

{ "title": "Масштабное продолжение", "body": "Текст рецензии длиной не менее двадцати символов.", "isSpoiler": true }
```

```json
{
  "data": {
    "reviewId": "review_9e8f40fd-1b6f-4da5-bb6d-948b34d03e85",
    "media": {
      "mediaRef": "work_123e4567-e89b-42d3-a456-426614174000",
      "slug": "dune-part-two-2024",
      "type": "movie",
      "title": "Дюна: Часть вторая",
      "year": 2024,
      "poster": { "url": "/api/v1/media/assets/poster/example.webp" },
      "genres": ["Фантастика", "Драма"]
    },
    "author": {
      "state": "active",
      "user": {
        "handle": "yaneart",
        "displayName": "Артём",
        "avatarUrl": "/api/v1/profile-assets/avatar_a1b2.webp"
      }
    },
    "title": "Масштабное продолжение",
    "body": null,
    "bodyState": "spoiler-hidden",
    "isSpoiler": true,
    "rating": 9,
    "commentCount": 0,
    "createdAt": "2026-10-11T12:15:00.000Z",
    "updatedAt": "2026-10-11T12:15:00.000Z",
    "viewerActions": {
      "canEdit": true,
      "canDelete": true,
      "canComment": true,
      "canReport": false,
      "canModerate": false
    }
  }
}
```

Страница комментариев:

```json
{
  "data": {
    "items": [
      {
        "commentId": "comment_e7cb1f81-c84b-4e27-a5df-fd476225a32d",
        "author": {
          "state": "active",
          "user": {
            "handle": "reader_1",
            "displayName": "Читатель",
            "avatarUrl": null
          }
        },
        "body": "Согласен с выводом автора.",
        "createdAt": "2026-10-11T12:20:00.000Z",
        "updatedAt": "2026-10-11T12:20:00.000Z",
        "viewerActions": {
          "canEdit": false,
          "canDelete": false,
          "canReport": true,
          "canModerate": false
        }
      }
    ],
    "nextCursor": null,
    "newerCursor": "opaque-comment-tail-cursor"
  }
}
```

Ошибка занятого handle:

```json
{
  "error": {
    "code": "HANDLE_TAKEN",
    "message": "Этот адрес профиля уже занят",
    "details": {
      "fields": [
        {
          "path": "handle",
          "code": "not_available",
          "message": "Выберите другой адрес"
        }
      ]
    }
  }
}
```

## Зафиксированные решения контракта

- Личные и публичные DTO не переиспользуют текущий auth DTO. Внутренний `userId` остаётся только в
  backend request context и persistence.
- Публичный URL рецензии зависит только от `reviewId`, поэтому смена handle не ломает ссылку.
- Все public author projections строятся сервером; клиент не соединяет их с личными данными.
- Социальные записи ссылаются только на существующий канонический `mediaWorks.mediaRef` внешним
  ключом. Orphan и non-canonical refs запрещены.
- Rating и review независимы; удаление одного не изменяет другое.
- Скрытые коллекции отвечают неразличимым `404` и не попадают в shared cache.
- Spoiler body не входит в обычный ответ и загружается отдельным явным запросом.
- Удалённый аккаунт анонимизируется в публичном DTO без утечки прежней идентичности.
- Admin модерирует состоянием и аудитом, но не редактирует чужой текст и не действует от имени
  автора.
