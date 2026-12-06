import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { createPublicProfilePath } from '@/app/router/routes';
import {
  getAdminUser,
  removeAdminProfileField,
  searchAdminUsers,
  setAdminPostingRestriction,
} from '@/entities/moderation/api/moderationWorkspaceApi';
import type { AdminUser, ProfileModerationField } from '@/entities/moderation/model/moderation';
import {
  formatModerationDate,
  profileFieldLabels,
} from '@/entities/moderation/model/moderationPresentation';
import { ArrowRightIcon, Button, Feedback, LoadingState, ProfileIcon, SearchInput } from '@/shared';
import {
  adminLinkFocusClass,
  adminQueryKey,
  panelClass,
  sectionHeadingClass,
} from '../model/adminWorkspace';
import { API_BASE_URL } from '@/shared/api/apiConfig';
import { AdminDecision, type AdminDecisionRequest } from './AdminDecision';
import { AdminHistory } from './AdminHistory';

function UserActions({
  user,
  initialField,
  decide,
}: {
  user: AdminUser;
  initialField: ProfileModerationField;
  decide: (decision: AdminDecisionRequest) => void;
}) {
  const [days, setDays] = useState(7);
  const [field, setField] = useState(initialField);
  const until = user.postingRestrictedUntil;
  const restricted = !!until && Date.parse(until) > Date.now();
  const fieldMissing =
    (field === 'avatar' && !user.avatarUrl) ||
    (field === 'bio' && !user.bio) ||
    (field === 'displayName' && user.displayName === 'Пользователь');
  const resetDescription = {
    avatar: 'В профиле будет показан стандартный аватар.',
    bio: 'Описание будет удалено из профиля.',
    displayName: 'Имя в профиле изменится на «Пользователь».',
    handle: 'Профиль получит новый @адрес. Старая ссылка перестанет открываться.',
  }[field];
  const selectClass =
    'min-h-11 rounded-control border border-border bg-control px-2 text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action';

  if (user.role === 'admin')
    return <Feedback>Действия модерации недоступны для администраторов.</Feedback>;
  return (
    <div className="grid gap-3 xl:grid-cols-2">
      {restricted && (
        <Feedback tone="info" className="xl:col-span-full">
          Публикации ограничены до {formatModerationDate(until)}.
        </Feedback>
      )}
      <div className="space-y-3 rounded-control border border-context-border/80 bg-surface-elevated/55 p-3">
        <h3 className="font-semibold text-text-primary">Публикации</h3>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-sm text-text-secondary">
            Срок ограничения
            <select
              value={days}
              onChange={(event) => setDays(Number(event.target.value))}
              className={selectClass}
            >
              {[1, 3, 7, 14, 30, 90].map((value) => (
                <option key={value} value={value}>
                  {value} дн.
                </option>
              ))}
            </select>
          </label>
          <Button
            size="small"
            variant="secondary"
            onClick={() =>
              decide({
                title: 'Ограничить публикации?',
                label: restricted ? 'Изменить срок' : 'Ограничить',
                success: restricted ? 'Срок ограничения изменён.' : 'Публикации ограничены.',
                authorCanSee: true,
                description: `Пользователь не сможет публиковать и редактировать комментарии и рецензии в течение ${days} дн.`,
                run: (reason) => setAdminPostingRestriction(user.id, days, reason),
              })
            }
          >
            {restricted ? 'Изменить срок' : 'Ограничить публикации'}
          </Button>
          {restricted && (
            <Button
              size="small"
              variant="ghost"
              onClick={() =>
                decide({
                  title: 'Снять ограничение?',
                  label: 'Снять ограничение',
                  description: `@${user.handle} снова сможет публиковать и редактировать комментарии и рецензии.`,
                  success: 'Ограничение снято.',
                  authorCanSee: true,
                  run: (reason) => setAdminPostingRestriction(user.id, 0, reason),
                })
              }
            >
              Снять ограничение
            </Button>
          )}
        </div>
      </div>
      <div className="space-y-3 rounded-control border border-context-border/80 bg-surface-elevated/55 p-3">
        <h3 className="font-semibold text-text-primary">Данные профиля</h3>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-sm text-text-secondary">
            Поле профиля
            <select
              value={field}
              onChange={(event) => setField(event.target.value as ProfileModerationField)}
              className={selectClass}
            >
              {Object.entries(profileFieldLabels).map(([name, label]) => (
                <option key={name} value={name}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <Button
            size="small"
            variant="secondary"
            disabled={fieldMissing}
            onClick={() =>
              decide({
                title: `Сбросить поле «${profileFieldLabels[field]}»?`,
                label: 'Сбросить',
                authorCanSee: true,
                description: resetDescription,
                success: `Поле «${profileFieldLabels[field]}» сброшено.`,
                run: (reason) => removeAdminProfileField(user.id, field, reason),
              })
            }
          >
            Сбросить поле
          </Button>
        </div>
        {fieldMissing && (
          <p className="text-sm text-text-secondary">У поля уже стандартное значение.</p>
        )}
      </div>
    </div>
  );
}

function UserSearch({ query, onSearch }: { query: string; onSearch: (query: string) => void }) {
  const [draft, setDraft] = useState({ query, value: query ? `@${query}` : '' });
  const [submitted, setSubmitted] = useState(false);
  if (draft.query !== query) {
    setDraft({ query, value: query ? `@${query}` : '' });
    setSubmitted(false);
  }
  const { value } = draft;
  const prefix = value.trim().replace(/^@/, '').toLowerCase();
  const invalid = submitted && !/^[a-z0-9_]{3,30}$/.test(prefix);

  return (
    <form
      className="max-w-2xl space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        setSubmitted(true);
        if (/^[a-z0-9_]{3,30}$/.test(prefix)) onSearch(prefix);
      }}
    >
      <label htmlFor="admin-user-search" className="block text-sm font-semibold text-text-primary">
        Поиск по адресу профиля
      </label>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <SearchInput
            id="admin-user-search"
            value={value}
            maxLength={31}
            aria-label="Адрес профиля"
            aria-describedby="admin-user-search-hint"
            aria-invalid={invalid || undefined}
            autoCapitalize="none"
            spellCheck={false}
            placeholder="@адрес"
            onQueryChange={(nextValue) => {
              setDraft({ query, value: nextValue });
              setSubmitted(false);
              if (!nextValue) onSearch('');
            }}
          />
        </div>
        <Button type="submit">Найти</Button>
      </div>
      <p
        id="admin-user-search-hint"
        role={invalid ? 'alert' : undefined}
        className={`text-sm ${invalid ? 'text-error' : 'text-text-secondary'}`}
      >
        {invalid
          ? 'Введите 3–30 символов. Подходят латинские буквы, цифры и подчёркивание.'
          : 'Введите первые три символа адреса или больше. Символ @ необязателен.'}
      </p>
    </form>
  );
}

function UserAvatar({ user, large = false }: { user: AdminUser; large?: boolean }) {
  const size = large ? 'size-14' : 'size-9';
  return user.avatarUrl ? (
    <img
      src={new URL(user.avatarUrl, API_BASE_URL).href}
      alt=""
      className={`${size} shrink-0 rounded-full object-cover`}
    />
  ) : (
    <span
      className={`${size} grid shrink-0 place-items-center rounded-full bg-watermark/15 text-accent-text`}
    >
      <ProfileIcon aria-hidden="true" className={large ? 'size-6' : 'size-4'} />
    </span>
  );
}

export function AdminUsers({ accountKey }: { accountKey: string }) {
  const [params, setParams] = useSearchParams();
  const [decision, setDecision] = useState<AdminDecisionRequest | null>(null);
  const [notice, setNotice] = useState<{ userId: string; text: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusUser = useRef('');
  const q = (params.get('q') ?? '').trim().replace(/^@/, '').toLowerCase();
  const userId = params.get('user') ?? '';
  const field = params.get('field');
  const initialField =
    field && Object.hasOwn(profileFieldLabels, field)
      ? (field as ProfileModerationField)
      : 'avatar';
  const key = adminQueryKey(accountKey);
  const valid = /^[a-z0-9_]{3,30}$/.test(q);
  const results = useQuery({
    queryKey: [...key, 'user-search', q],
    queryFn: ({ signal }) => searchAdminUsers(q, signal),
    enabled: valid,
  });
  const selected = useQuery({
    queryKey: [...key, 'user', userId],
    queryFn: ({ signal }) => getAdminUser(userId, signal),
    enabled: !!userId,
  });
  const user = selected.data;

  useEffect(() => {
    if (user && focusUser.current === user.id && heading.current) {
      focusUser.current = '';
      heading.current.focus({ preventScroll: true });
      heading.current.scrollIntoView({ block: 'nearest' });
    }
  }, [user]);

  return (
    <section className={panelClass}>
      <h2 className={sectionHeadingClass}>Пользователи</h2>
      <UserSearch
        query={q}
        onSearch={(query) => {
          setNotice(null);
          setParams({ tab: 'users', ...(query ? { q: query } : {}) });
        }}
      />
      <div
        className={`grid gap-4 ${valid && userId ? 'lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]' : ''}`}
      >
        {valid && (
          <div className="min-w-0 space-y-2">
            {results.isPending && <LoadingState label="Ищем пользователей…" />}
            {results.isError && (
              <Feedback
                tone="error"
                actions={
                  <Button variant="ghost" onClick={() => void results.refetch()}>
                    Повторить
                  </Button>
                }
              >
                Не удалось найти пользователей.
              </Feedback>
            )}
            {results.data?.length === 0 && (
              <Feedback>По этому адресу пользователи не найдены.</Feedback>
            )}
            {!!results.data?.length && (
              <>
                <h3 className="text-sm font-semibold text-text-secondary">Результаты поиска</h3>
                <ul className={`grid gap-2 ${userId ? '' : 'sm:grid-cols-2 xl:grid-cols-3'}`}>
                  {results.data.map((item) => (
                    <li key={item.id} className="min-w-0">
                      <Link
                        to={`?tab=users&${new URLSearchParams({ q, user: item.id })}`}
                        aria-current={userId === item.id ? 'true' : undefined}
                        onClick={(event) => {
                          if (
                            !event.ctrlKey &&
                            !event.metaKey &&
                            !event.shiftKey &&
                            !event.altKey
                          ) {
                            if (user?.id === item.id) {
                              heading.current?.focus({ preventScroll: true });
                              heading.current?.scrollIntoView({ block: 'nearest' });
                            } else {
                              focusUser.current = item.id;
                            }
                          }
                        }}
                        className={`group flex min-h-14 min-w-0 items-center gap-2.5 rounded-control border border-context-border bg-surface-elevated/55 px-3 py-2 hover:bg-interactive-hover aria-[current=true]:border-action/45 aria-[current=true]:bg-watermark/15 ${adminLinkFocusClass}`}
                      >
                        <UserAvatar user={item} />
                        <span className="min-w-0 flex-1">
                          <span className="block wrap-anywhere font-bold text-text-primary">
                            @{item.handle}
                          </span>
                          <span className="block wrap-anywhere text-sm text-text-secondary">
                            {item.displayName}
                          </span>
                        </span>
                        <ArrowRightIcon
                          aria-hidden="true"
                          className="size-4 shrink-0 text-accent-text"
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
                {results.data.length === 20 && (
                  <p className="text-sm text-text-secondary">
                    Показано 20 результатов. Уточните адрес, чтобы сузить поиск.
                  </p>
                )}
              </>
            )}
          </div>
        )}
        {userId && (
          <div className="min-w-0 space-y-4">
            {selected.isPending && <LoadingState label="Загружаем пользователя…" />}
            {selected.isError && (
              <Feedback
                tone="error"
                actions={
                  <Button variant="ghost" onClick={() => void selected.refetch()}>
                    Повторить
                  </Button>
                }
              >
                Не удалось загрузить пользователя.
              </Feedback>
            )}
            {user && (
              <>
                <section className={`${panelClass} bg-surface-elevated/25`}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <UserAvatar user={user} large />
                      <div className="min-w-0">
                        <h3
                          ref={heading}
                          tabIndex={-1}
                          className={`${sectionHeadingClass} scroll-mt-[calc(env(safe-area-inset-top)+5rem)] wrap-anywhere lg:scroll-mt-4`}
                        >
                          @{user.handle}
                        </h3>
                        <p className="wrap-anywhere text-sm text-text-secondary">
                          {user.displayName}
                        </p>
                      </div>
                    </div>
                    <Link
                      to={createPublicProfilePath(user.handle)}
                      className={`inline-flex min-h-11 items-center gap-2 rounded-control border border-context-border px-3 text-sm font-semibold text-accent-text hover:bg-interactive-hover ${adminLinkFocusClass}`}
                    >
                      Открыть профиль
                      <ArrowRightIcon aria-hidden="true" className="size-4" />
                    </Link>
                  </div>
                  {user.bio && (
                    <p className="max-w-prose whitespace-pre-wrap wrap-anywhere text-sm text-text-secondary">
                      {user.bio}
                    </p>
                  )}
                  {notice?.userId === user.id && <Feedback tone="success">{notice.text}</Feedback>}
                  <UserActions
                    key={`${user.id}:${initialField}`}
                    initialField={initialField}
                    user={user}
                    decide={(request) => {
                      setNotice(null);
                      setDecision(request);
                    }}
                  />
                </section>
                <AdminHistory accountKey={accountKey} userId={user.id} />
              </>
            )}
          </div>
        )}
      </div>
      {decision && (
        <AdminDecision
          request={decision}
          accountKey={accountKey}
          onClose={() => setDecision(null)}
          onSuccess={(text) => {
            setDecision(null);
            setNotice({ userId, text });
          }}
        />
      )}
    </section>
  );
}
