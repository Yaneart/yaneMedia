# Компоненты и проверки интерфейса

Найди действие в таблице, открой реализацию и пример вызова. Сверь [публичные экспорты](../frontend/src/shared/index.ts)
и [границы слоёв](frontend-architecture.md). Состояние запроса, преобразование значения и переход
между страницами оставь у потребителя. Для изменений API и выбора тестов открой
[руководство по разработке](development-guidelines.md). Доступность функции в Home и Public проверь по [описанию продукта](product.md).

## Выбор по задаче

| Задача | Компонент и путь импорта | Пример и ограничения |
| --- | --- | --- |
| Выбрать сезон | [SeasonSelector](../frontend/src/features/season-selection/ui/SeasonSelector.tsx) из `@/features/season-selection` | [MediaView](../frontend/src/pages/media/ui/MediaView.tsx) принимает число. Очистка запрещена. |
| Отсортировать или отфильтровать | [Select](../frontend/src/shared/ui/Select.tsx) из `@/shared` | [TorrentCandidatesPanel](../frontend/src/features/torrent-launch/ui/TorrentCandidatesPanel.tsx) требует сортировку и разрешает сбросить фильтр. |
| Ввести строку | [Input](../frontend/src/shared/ui/Input.tsx) из `@/shared` | [LoginPage](../frontend/src/pages/login/ui/LoginPage.tsx) разделяет ошибки поля и отправки. Для поля поверх обложки есть `variant="hero"`. |
| Искать с очисткой | [SearchInput](../frontend/src/shared/ui/SearchInput.tsx) из `@/shared` | [ProfileSearchField](../frontend/src/entities/profile/ui/ProfileSearchField.tsx) передаёт `aria-label`, `value`, `onQueryChange`. Внешний `ref` не поддерживается. |
| Отправить форму | [Button](../frontend/src/shared/ui/Button.tsx) из `@/shared` | [LoginPage](../frontend/src/pages/login/ui/LoginPage.tsx) задаёт `type="submit"` и `disabled` при отправке. По умолчанию тип `button`. |
| Закрыть панель одной иконкой | [IconButton](../frontend/src/shared/ui/IconButton.tsx) и [CloseIcon](../frontend/src/shared/ui/Icons.tsx) из `@/shared` | [CompanionDialog](../frontend/src/features/companion/ui/CompanionDialog.tsx) задаёт кнопке обязательный `aria-label`. Проверь наличие нужной иконки в индексе. |
| Показать подсказку | Атрибут `data-hint`, [обработчик](../frontend/src/shared/ui/hints.ts) подключён в [main.tsx](../frontend/src/main.tsx) | [ThemeToggle](../frontend/src/features/theme/ui/ThemeToggle.tsx) показывает подпись при наведении и фокусе. Для touch и скринридера смысл действия должен быть доступен отдельно. |
| Раскрыть панель действий | [Popover](../frontend/src/shared/ui/Popover.tsx) из `@/shared` | [UserRating](../frontend/src/features/user-rating/ui/UserRating.tsx) управляет выбором оценки. Фокус панели опционален. При `role="menu"` обеспечь навигацию по пунктам. |
| Подтвердить удаление | [ConfirmDialog](../frontend/src/shared/ui/ConfirmDialog.tsx) из `@/shared` | [MediaComments](../frontend/src/features/media-comments/ui/MediaComments.tsx) передаёт текст, обработчики, `pending` и ошибку. |
| Сообщить о результате рядом с действием | [Feedback](../frontend/src/shared/ui/Feedback.tsx) из `@/shared` | [RoomVoice](../frontend/src/features/rooms/RoomVoice.tsx) позволяет убрать ошибку через `onDismiss`. Тон `error` даёт `alert`, `info` и `success` дают `status`. |
| Показать отправителя уведомления | [NoticeSender](../frontend/src/shared/ui/Notification.tsx) из `@/shared/ui/Notification` | [ReleaseNotificationsPanel](../frontend/src/features/release-notifications/ReleaseNotificationsPanel.tsx) передаёт отправителя и время. Компонент отвечает только за шапку сообщения. |
| Обозначить ожидание | [LoadingState](../frontend/src/shared/ui/LoadingState.tsx) и [Spinner](../frontend/src/shared/ui/Spinner.tsx) из `@/shared` | [Каталог](../frontend/src/widgets/media-catalog/ui/MediaCatalog.tsx) показывает состояние раздела. [TorrentPreparation](../frontend/src/features/torrent-launch/ui/TorrentPreparation.tsx) передаёт `progress` от 0 до 100 для `progressbar`. |
| Зарезервировать место под содержимое | [Skeleton](../frontend/src/shared/ui/Skeleton.tsx) и [SearchPageSkeleton](../frontend/src/shared/ui/SearchPageSkeleton.tsx) из `@/shared` | [Роутер](../frontend/src/app/router/router.tsx) подставляет каркас страницы. Отдельный блок скрыт от скринридера, статус задаёт контейнер. |
| Показать пустую выдачу или сбой | [EmptyState](../frontend/src/shared/ui/EmptyState.tsx) и [ErrorState](../frontend/src/shared/ui/ErrorState.tsx) из `@/shared` | [MediaCatalog](../frontend/src/widgets/media-catalog/ui/MediaCatalog.tsx) предлагает сброс фильтров или повтор запроса. При сбое обновления сохрани данные и предложи повтор через `Feedback actions`. |
| Вывести длинную выдачу | [MediaGrid](../frontend/src/shared/ui/MediaGrid.tsx) и [InfiniteScroll](../frontend/src/shared/ui/InfiniteScroll.tsx) из `@/shared` | [MediaCatalog](../frontend/src/widgets/media-catalog/ui/MediaCatalog.tsx) отдельно ограничивает число карточек в DOM и запрашивает следующую страницу. |

## Выбор сезона и фильтры

1. Определи, что означает отсутствие выбора. У `Select` опции имеют строковый `value`,
   обработчик получает `string | null`. По умолчанию очистка разрешена. В панели раздач
   «Все» преобразуется из `null` в пустую строку фильтра. Для обязательной сортировки
   задай `allowEmpty={false}`. Сам по себе этот флаг не выбирает начальное значение.
2. Для сезона передай в `SeasonSelector` массив `seasons`, `selectedSeasonNumber` и
   `onSeasonChange`. Компонент преобразует числа в строки и возвращает только число.
   В [навигации аниме](../frontend/src/pages/media/model/animeSeasonNavigation.ts) это
   `releaseIndex + 1`. У двух частей одного сезона номера на экране могут совпадать.
   Проверь переход к нужному произведению, включая 0, 1 и 2 записи в цепочке.
   В [плеере сериала](../frontend/src/pages/media/model/playerEpisodeNavigation.ts)
   выбор уже встроен в `PlayerNavigation`. В списке сезонов сохрани сезон 0
   («Спецвыпуски»), если он есть в данных. Проверь пару `seasonId` и `episodeId`
   по [тесту навигации](../frontend/test/playerEpisodeNavigation.test.ts).
3. Если повторный выбор во время запроса недопустим, см. [VoiceSettings](../frontend/src/features/rooms/VoiceSettings.tsx).
   Там `fieldset disabled={busy}` блокирует кнопки, а `menuPlacement="inline"` оставляет
   список в потоке. У `Select` нет собственного `disabled` или внешнего `ref` на кнопку.
   Проверь фактическое значение в URL или теле запроса, включая сброс и повтор после ошибки.
4. Открой список клавиатурой, пройди стрелками, Home и End. Проверь выбор, Escape,
   клик снаружи и длинные подписи у края окна. При выборе и Escape фокус возвращается
   на кнопку без сдвига страницы. Поверх видео проверь видимость фокуса на светлом
   и тёмном кадрах и убедись, что клавиши списка не управляют плеером.

Для длинного списка опций `Select virtualized` включает виртуализацию при количестве
опций больше 40. Для вертикальной сетки `MediaGrid virtualized` порог составляет
больше 12 дочерних элементов. Проверь Tab за пределы видимых карточек, сохранение
фокуса и прокрутки при изменении ширины. При подгрузке проверь последнюю страницу,
повтор после ошибки и отсутствие параллельных запросов одной страницы.

## Формы, диалоги и исключения

- У `Input` проверь, что `ref` указывает на поле и фокус попадает на него после ошибки.
  `error` заменяет `hint`, устанавливает `aria-invalid` и связывает сообщение через
  `aria-describedby`. Для стабильной высоты есть `reserveMessageSpace`. У `SearchInput`
  очистка возвращает фокус в поле и скрыта при `disabled` или `readOnly`.
- Для удаления укажи объект в заголовке или описании и назови действие на кнопке.
  В `ConfirmDialog` начальный фокус на отмене. Проверь Escape до запроса и при `pending`,
  когда обе кнопки и отмена через Escape заблокированы. Смоделируй ошибку и повтор.
  После закрытия проверь возврат фокуса, в том числе когда удалённая строка исчезла.
- Для самостоятельной модальной формы со своим порядком фокуса см. [KidsLockDialog](../frontend/src/pages/kids/KidsLockDialog.tsx).
  Проверь `showModal()`, закрытие и очистку. Если окно закрывается по фону, как
  [SupportDialog](../frontend/src/app/layout/support/SupportDialog.tsx), проверь
  [начало и конец нажатия](../frontend/src/shared/ui/isBackdropClick.ts) за пределами окна.
  Перетаскивание из окна на фон не должно его закрывать. Для короткого подтверждения с дополнительным
  полем у `ConfirmDialog` есть `fields`.
- Сохраняй нативные checkbox, radio, file и range для соответствующих типов ввода.
  Для многострочного текста используй `textarea` с подписью, лимитом и связью ошибки
  с полем. Сверь отправку с клавиатуры и фокус с [MediaComments](../frontend/src/features/media-comments/ui/MediaComments.tsx).
  Для другого собственного элемента или нативного `<select>` укажи в описании изменения
  файл, конкретное ограничение общего компонента и проверку исключения.
  Из `frontend` запусти `bun test ./test/uiConventions.test.ts`. Проверка различает
  парный и самозакрывающийся JSX-тег `<select>`, пропускает `Select`, строки
  и комментарии. Вызовы `createElement` она не проверяет.
  Если нужен системный выбор, добавь в `exceptions` первого
  [теста](../frontend/test/uiConventions.test.ts) пару из точного адреса
  открывающего `<` (`src/путь/Файл.tsx:строка:столбец`, нумерация с единицы)
  и причины. Пустая причина, второй элемент или устаревший адрес сломают тест.
- В слоте управления плеером следуй [RoomVoice](../frontend/src/features/rooms/RoomVoice.tsx)
  с `data-yp-control` и `data-tooltip`. Не добавляй вторую подсказку через `data-hint`.
  Декоративные иконки и индикатор внутри уже озвученного статуса скрой через `aria-hidden`.

## Внешний вид и доступность

- Возьми токены из [index.css](../frontend/src/index.css). Для страницы, карточки и приподнятого
  блока используй `bg-background`, `bg-surface`, `bg-surface-elevated`, для поля и меню
  — `bg-control` и `bg-popover`. Для действия сочетай `bg-action` с `text-action-text`.
  `bg-elevated` не определён. Локальные цвета [детского режима](../frontend/src/pages/kids/kids.css)
  и [админки](../frontend/src/pages/admin/ui/admin.css) проверяй внутри этих страниц.
- Проверь светлую и тёмную темы и смену системной темы в [режиме system](../frontend/src/features/theme/model/ThemeProvider.tsx).
  Измерь контраст текста, вторичных подписей, ошибок и фокуса на фактическом фоне.
  Убедись, что кольцо фокуса видно при Tab и Shift+Tab и его не обрезает контейнер.
- Сверь отступы `p-page`, прокрутку и безопасную область с [AppShell](../frontend/src/app/layout/AppShell.tsx).
  Проверь узкий и низкий экран, переход навигации на `lg` и масштабирование на `wide`
  от 128rem. Для каркаса повтори геометрию готового экрана. [SearchHeader](../frontend/src/pages/search/ui/SearchHeader.tsx)
  и [SearchPageSkeleton](../frontend/src/shared/ui/SearchPageSkeleton.tsx) делят
  `search-page-header-layout` с переходом на две колонки при ширине контейнера 54rem.
  У `Skeleton` выбирай `tone` и `radius` вместо конкурирующих классов фона и скругления.
- Сравни обычное движение и `prefers-reduced-motion: reduce`. Для масштаба при нажатии
  используй `motion-safe:`, проверь удержание кнопки и пульсацию каркаса. Для анимации
  из JavaScript проверь предпочтение до запуска, как в [MediaPlayer](../frontend/src/widgets/media-player/ui/MediaPlayer.tsx).

## Точечные проверки

Из `frontend` запусти подходящую строку для изменённого сценария.

```sh
bun run test ./test/animeSeasonNavigation.test.ts ./test/virtualization.test.tsx
bun run test ./test/commentForm.test.tsx ./test/mediaCommentApi.test.ts
bun run test ./test/mediaCatalogPagination.test.ts ./test/virtualization.test.tsx
```

Тесты навигации проверяют выбор произведения, виртуализации — клавиатуру и состав DOM,
пагинации — объединение страниц. Тест API удаления проверяет запрос. Сам диалог,
видимый фокус, контраст и смену раскладки проверь отдельно в браузере.
