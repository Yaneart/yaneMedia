import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { createPublicProfilePath } from '@/app/router/routes';
import {
  getAdminUser,
  removeAdminProfileField,
  searchAdminUsers,
  setAdminAccountBan,
  setAdminPostingRestriction,
} from '@/entities/moderation/api/moderationWorkspaceApi';
import type { AdminUser, ProfileModerationField } from '@/entities/moderation/model/moderation';
import {
  formatModerationDate,
  profileFieldLabels,
} from '@/entities/moderation/model/moderationPresentation';
import {
  ProfileSearchFeedback,
  ProfileSearchField,
  useProfileSearchDraft,
} from '@/entities/profile';
import { ArrowRightIcon, Button, Feedback, ProfileIcon, Select } from '@/shared';
import {
  adminLinkFocusClass,
  adminQueryKey,
  panelClass,
  sectionHeadingClass,
} from '../model/adminWorkspace';
import { API_BASE_URL } from '@/shared/api/apiConfig';
import { AdminDecision, type AdminDecisionRequest } from './AdminDecision';
import { AdminHistory } from './AdminHistory';
import { AdminProfileIdentity } from './AdminProfileIdentity';
import { AdminSponsorship } from './AdminSponsorship';
import { AdminUserSkeleton } from './AdminSkeletons';

const restrictionOptions = [1, 3, 7, 14, 30, 90].map((days) => ({
  value: String(days),
  label: `${days} дн.`,
}));
const banOptions = [...restrictionOptions, { value: 'permanent', label: 'Навсегда' }];
const profileFieldOptions = Object.entries(profileFieldLabels).map(([value, label]) => ({
  value,
  label,
}));
const actionPanelClass =
  'min-w-0 space-y-3 rounded-control border border-context-border bg-surface-elevated/55 p-4';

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
  const [banDuration, setBanDuration] = useState('7');
  const [field, setField] = useState(initialField);
  const until = user.postingRestrictedUntil;
  const restricted = !!until && Date.parse(until) > Date.now();
  const banned = Boolean(
    user.bannedAt && (!user.bannedUntil || Date.parse(user.bannedUntil) > Date.now()),
  );
  const banDays = banDuration === 'permanent' ? undefined : Number(banDuration);
  const banLabel = banned ? 'Изменить срок бана' : 'Заблокировать аккаунт';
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
  if (user.role === 'admin')
    return <Feedback>Действия модерации недоступны для администраторов.</Feedback>;
  return (
    <div className="grid gap-3 @min-[36rem]:grid-cols-2 @min-[54rem]:grid-cols-3">
      {restricted && (
        <Feedback tone="info" className="col-span-full">
          Публикации ограничены до {formatModerationDate(until)}.
        </Feedback>
      )}
      <div className={actionPanelClass}>
        <h3 className="font-semibold text-text-primary">Публикации</h3>
        <div className="grid gap-1.5">
          <span className="text-sm text-text-secondary">Срок ограничения</span>
          <Select
            aria-label="Срок ограничения"
            value={String(days)}
            options={restrictionOptions}
            placeholder="Выберите срок"
            allowEmpty={false}
            matchMenuWidth
            onChange={(value) => {
              if (value) setDays(Number(value));
            }}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="medium"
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
              size="medium"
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
      <div className={actionPanelClass}>
        <h3 className="font-semibold text-text-primary">Данные профиля</h3>
        <div className="grid gap-1.5">
          <span className="text-sm text-text-secondary">Поле профиля</span>
          <Select
            aria-label="Поле профиля"
            value={field}
            options={profileFieldOptions}
            placeholder="Выберите поле"
            allowEmpty={false}
            matchMenuWidth
            onChange={(value) => {
              if (value) setField(value as ProfileModerationField);
            }}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="medium"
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
      <div className={`${actionPanelClass} @min-[36rem]:col-span-2 @min-[54rem]:col-span-1`}>
        <h3 className="font-semibold text-text-primary">Аккаунт</h3>
        {banned && (
          <p className="text-sm text-error">
            {user.bannedUntil
              ? `Заблокирован до ${formatModerationDate(user.bannedUntil)}.`
              : 'Заблокирован навсегда.'}
          </p>
        )}
        <div className="grid gap-1.5">
          <span className="text-sm text-text-secondary">Срок бана</span>
          <Select
            aria-label="Срок бана"
            value={banDuration}
            options={banOptions}
            placeholder="Выберите срок"
            allowEmpty={false}
            matchMenuWidth
            onChange={(value) => {
              if (value) setBanDuration(value);
            }}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            onClick={() =>
              decide({
                title: `${banLabel}?`,
                label: banLabel,
                success: banned ? 'Срок бана изменён.' : 'Аккаунт заблокирован.',
                description: `Все сеансы @${user.handle} завершатся. ${banDays ? `Вход будет закрыт на ${banDays} дн.` : 'Вход будет закрыт до ручной разблокировки.'}`,
                authorCanSee: true,
                run: (reason) => setAdminAccountBan(user.id, true, reason, banDays),
              })
            }
          >
            {banLabel}
          </Button>
          {banned && (
            <Button
              variant="ghost"
              onClick={() =>
                decide({
                  title: 'Разблокировать аккаунт?',
                  label: 'Разблокировать аккаунт',
                  success: 'Аккаунт разблокирован.',
                  description: `@${user.handle} снова сможет войти в аккаунт.`,
                  authorCanSee: true,
                  run: (reason) => setAdminAccountBan(user.id, false, reason),
                })
              }
            >
              Разблокировать аккаунт
            </Button>
          )}
        </div>
      </div>
    </div>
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
  const search = useProfileSearchDraft(params.get('q'), (query) => {
    setNotice(null);
    setParams({ tab: 'users', ...(query ? { q: query } : {}) }, { replace: true });
  });
  const { term: q, valid, isSearchDraftPending } = search;
  const userId = params.get('user') ?? '';
  const requestId = params.get('request');
  const field = params.get('field');
  const initialField =
    field && Object.hasOwn(profileFieldLabels, field)
      ? (field as ProfileModerationField)
      : 'avatar';
  const key = adminQueryKey(accountKey);
  const results = useQuery({
    queryKey: [...key, 'user-search', q],
    queryFn: ({ signal }) => searchAdminUsers(q, signal),
    enabled: valid,
  });
  const selected = useQuery({
    queryKey: [...key, 'user', userId],
    queryFn: ({ signal }) => getAdminUser(userId, signal),
    enabled: !!userId,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
  const user = selected.data;
  const linkedRequest = user?.profileChangeRequests.find((request) => request.id === requestId);
  const showResults =
    isSearchDraftPending ||
    (valid && !(user && results.data?.length === 1 && results.data[0].id === user.id));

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
      <ProfileSearchField {...search} />
      <div
        className={`grid gap-4 ${showResults && userId ? '2xl:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]' : ''}`}
      >
        {showResults && (
          <div className="min-w-0 space-y-2">
            <ProfileSearchFeedback
              valid={valid}
              isSearchDraftPending={isSearchDraftPending}
              query={results}
            />
            {valid && !isSearchDraftPending && !!results.data?.length && (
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
                        className={`group flex min-h-16 min-w-0 items-center gap-3 rounded-control border border-context-border bg-surface-elevated/55 px-3 py-2 hover:bg-interactive-hover aria-[current=true]:border-action/45 aria-[current=true]:bg-watermark/15 ${adminLinkFocusClass}`}
                      >
                        <UserAvatar user={item} />
                        <span className="min-w-0 flex-1">
                          <span className="block wrap-anywhere font-bold text-text-primary">
                            {item.displayName}
                          </span>
                          <span className="block wrap-anywhere text-sm text-text-secondary">
                            @{item.handle}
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
                    Показано 20 результатов. Уточните имя или адрес, чтобы сузить поиск.
                  </p>
                )}
              </>
            )}
          </div>
        )}
        {userId && (
          <div className="min-w-0 space-y-4">
            {selected.isPending && <AdminUserSkeleton />}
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
                <section className={`@container ${panelClass}`}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <UserAvatar user={user} large />
                      <div className="min-w-0">
                        <h3
                          ref={heading}
                          tabIndex={-1}
                          className={`${sectionHeadingClass} scroll-mt-[calc(env(safe-area-inset-top)+5rem)] wrap-anywhere 2xl:scroll-mt-4`}
                        >
                          {user.displayName}
                        </h3>
                        <p className="wrap-anywhere text-sm text-text-secondary">@{user.handle}</p>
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
                    <p className="max-w-prose whitespace-pre-wrap wrap-anywhere text-base text-text-secondary">
                      {user.bio}
                    </p>
                  )}
                  {notice?.userId === user.id && <Feedback tone="success">{notice.text}</Feedback>}
                  <AdminSponsorship
                    key={user.id}
                    user={user}
                    accountKey={accountKey}
                    decide={(request) => {
                      setNotice(null);
                      setDecision(request);
                    }}
                  />
                  <UserActions
                    key={`${user.id}:${initialField}`}
                    initialField={initialField}
                    user={user}
                    decide={(request) => {
                      setNotice(null);
                      setDecision(request);
                    }}
                  />
                  {user.role !== 'admin' && (
                    <AdminProfileIdentity
                      key={`${user.id}:${linkedRequest?.id ?? ''}`}
                      user={user}
                      linkedRequest={linkedRequest}
                      decide={(request) => {
                        setNotice(null);
                        setDecision(request);
                      }}
                    />
                  )}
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
