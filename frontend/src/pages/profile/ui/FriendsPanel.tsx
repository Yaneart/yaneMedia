import { SettingsPopover, SettingsSwitch } from '@/shared/ui/SettingsPopover';
import { SERVER_TORRENT_ENABLED } from '@/shared/config/serverTorrent';
import type { PrivateProfile } from '@/entities/profile';
import { SharedWatchlist } from './SharedWatchlist';
import { useState } from 'react';
import { Link, useSearchParams, useParams, Navigate } from 'react-router';
import { routePaths, createWatchlistPath } from '@/shared/routing/routes';
import { PeopleCards } from '@/features/friends/PeopleCards';
import { useFriends, useFriendInbox, useFriendSettings } from '@/features/friends/useFriends';
import {
  ShieldIcon,
  SearchIcon,
  ProfileIcon,
  actionLink,
  ErrorState,
  Feedback,
  LoadingState,
  SearchInput,
} from '@/shared';

export function FriendsPanel({ profile }: { profile: PrivateProfile }) {
  const { peerHandle } = useParams();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const query = useFriends();
  const inbox = useFriendInbox();
  const visibility = useFriendSettings();
  if (query.isError && !query.data)
    return (
      <ErrorState
        variant="section"
        title="Не удалось загрузить друзей"
        onRetry={() => void query.refetch()}
      />
    );
  if (!query.data) return <LoadingState label="Загружаем друзей…" />;

  const people = query.data;
  const friends = people.filter((p) => p.status === 'friends');
  const peer = friends.find((p) =>
    peerHandle ? p.handle === peerHandle : p.userId === params.get('with'),
  );
  if (!peerHandle && params.get('tab') === 'friends') {
    const list = params.get('list');
    return (
      <Navigate
        replace
        to={
          peer
            ? createWatchlistPath(peer.handle)
            : routePaths.friends + (list ? '?list=' + encodeURIComponent(list) : '')
        }
      />
    );
  }
  if (peerHandle && !peer) return <Navigate replace to={routePaths.friends} />;
  if (!SERVER_TORRENT_ENABLED && peer)
    return <SharedWatchlist key={peer.userId} peer={peer} profile={profile} />;
  const incoming = people.filter((p) => p.status === 'incoming');
  const outgoing = people.filter((p) => p.status === 'outgoing');
  const blocked = people.filter((p) => p.status === 'blocked');
  const sections = [
    {
      id: 'all',
      label: 'Все друзья',
      rows: friends,
      empty: 'Пока нет друзей. Найдите знакомых по имени или @адресу.',
    },
    {
      id: 'online',
      label: 'В сети',
      rows: friends.filter((p) => p.online),
      empty: 'Сейчас никого из друзей нет в сети.',
    },
    {
      id: 'requests',
      label: 'Заявки',
      rows: [...incoming, ...outgoing],
      empty: 'Заявок пока нет.',
    },
    {
      id: 'blocked',
      label: 'Блокировки',
      rows: blocked,
      empty: 'Заблокированных пользователей нет.',
    },
  ];
  const active = sections.find((s) => s.id === params.get('list')) ?? sections[0];
  const term = search.trim().toLowerCase();
  const matches = active.rows.filter(
    (p) => p.displayName.toLowerCase().includes(term) || ('@' + p.handle).includes(term),
  );
  const groups =
    active.id === 'requests'
      ? [
          { label: 'Входящие', rows: matches.filter((p) => p.status === 'incoming') },
          { label: 'Исходящие', rows: matches.filter((p) => p.status === 'outgoing') },
        ]
      : [{ label: '', rows: matches }];

  return (
    <section className="social-enter space-y-4 rounded-card border border-border bg-surface/40 p-3 sm:p-5">
      <title>Друзья — yaneMedia</title>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="mr-auto text-xl font-semibold sm:text-heading text-text-primary">Друзья</h2>
        <SettingsPopover
          trigger={<ShieldIcon className="size-5" />}
          triggerLabel="Приватность"
          triggerVariant="subtle"
          focusPanelOnOpen
          triggerClassName="aria-expanded:text-accent-text"
        >
          <h3 className="text-base font-bold">Приватность</h3>
          <div className="mt-3 border-t border-context-border pt-3">
            <p className="mb-1.5 text-caption text-text-secondary">Показывать друзьям</p>
            {inbox.data &&
              [false, true].map((watching) => {
                const current = watching ? inbox.data.shareWatching : inbox.data.visible;
                const checked =
                  visibility.isPending &&
                  'visible' in visibility.variables &&
                  Boolean(visibility.variables.watching) === watching
                    ? visibility.variables.visible
                    : current;
                return (
                  <SettingsSwitch
                    key={String(watching)}
                    checked={checked}
                    pending={visibility.isPending}
                    onToggle={() => visibility.mutate({ watching, visible: !checked })}
                  >
                    {watching ? 'Что я смотрю' : 'Когда я в сети'}
                  </SettingsSwitch>
                );
              })}
          </div>
        </SettingsPopover>
        <Link
          to={routePaths.search + '?tab=people'}
          className={actionLink.primary + ' max-sm:px-2'}
        >
          <SearchIcon aria-hidden className="hidden size-4 sm:block" />
          Найти людей
        </Link>
      </div>
      {(inbox.isError || visibility.isError) && (
        <Feedback tone="error">Не удалось обновить видимость статуса.</Feedback>
      )}
      <div
        role="group"
        aria-label="Списки друзей"
        className="grid grid-cols-2 gap-1 sm:flex sm:flex-wrap border-b border-context-border pb-3"
      >
        {sections.map(({ id, label, rows }) => (
          <button
            key={id}
            type="button"
            aria-pressed={active.id === id}
            className="inline-flex min-h-11 items-center justify-between gap-1 rounded-control px-2 sm:px-3 sm:gap-2 transition-colors text-sm font-semibold text-text-secondary hover:bg-watermark/10 focus-visible:outline-2 focus-visible:outline-action aria-pressed:bg-watermark/20 aria-pressed:text-text-primary"
            onClick={() => {
              setSearch('');
              setParams(id === 'all' ? {} : { list: id }, {
                replace: true,
                preventScrollReset: true,
              });
            }}
          >
            {label}
            <span className="rounded-full bg-surface/60 px-1.5 py-0.5 text-xs tabular-nums">
              {rows.length}
            </span>
          </button>
        ))}
      </div>
      {query.isError && (
        <Feedback tone="error">Не удалось обновить список. Показаны сохранённые данные.</Feedback>
      )}
      <SearchInput
        aria-label="Поиск в списке"
        placeholder="Имя или @адрес"
        value={search}
        onQueryChange={setSearch}
      />
      {!matches.length && (
        <p
          role="status"
          className="social-enter grid justify-items-center gap-4 rounded-card bg-surface/40 px-4 py-12 text-center text-text-secondary"
        >
          <ProfileIcon
            aria-hidden
            className="size-14 rounded-full bg-watermark/15 p-3 text-accent-text"
          />
          {active.rows.length ? 'Никого не нашли. Попробуйте другое имя.' : active.empty}
        </p>
      )}
      {groups.map(
        ({ label, rows }) =>
          rows.length > 0 && (
            <div key={active.id + label} className="social-enter space-y-3">
              {label && (
                <h2 className="font-semibold text-text-primary">
                  {label} · {rows.length}
                </h2>
              )}
              <PeopleCards profiles={rows} actions={rows} />
            </div>
          ),
      )}
    </section>
  );
}
