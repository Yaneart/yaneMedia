import { SERVER_TORRENT_ENABLED } from '@/shared/config/serverTorrent';
import { SharedWatchlist } from './SharedWatchlist';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { routePaths } from '@/app/router/routes';
import { PeopleCards } from '@/features/friends/PeopleCards';
import { useFriends, useFriendInbox, useFriendSettings } from '@/features/friends/useFriends';
import { actionLink, ErrorState, Feedback, LoadingState, SearchInput } from '@/shared';

export function FriendsPanel() {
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
  const peer = friends.find((p) => p.userId === params.get('with'));
  if (!SERVER_TORRENT_ENABLED && peer) return <SharedWatchlist key={peer.userId} peer={peer} />;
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
      label: 'Заблокированные',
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
    <section className="space-y-4 rounded-card border border-border bg-surface/40 p-3 sm:p-5">
      <title>Друзья — yaneMedia</title>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-heading text-text-primary">Друзья</h1>
        <Link to={routePaths.search + '?tab=people'} className={actionLink.primary}>
          Найти людей
        </Link>
      </div>
      {inbox.data && (
        <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-text-secondary">
          <input
            type="checkbox"
            className="size-4 shrink-0 accent-action"
            checked={
              visibility.isPending &&
              'visible' in visibility.variables &&
              !visibility.variables.watching
                ? visibility.variables.visible
                : inbox.data.visible
            }
            disabled={visibility.isPending}
            onChange={(e) => visibility.mutate({ visible: e.target.checked })}
          />
          Показывать друзьям, когда я в сети
        </label>
      )}
      {inbox.data && (
        <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-text-secondary">
          <input
            type="checkbox"
            className="size-4 shrink-0 accent-action"
            checked={
              visibility.isPending &&
              'visible' in visibility.variables &&
              visibility.variables.watching
                ? visibility.variables.visible
                : inbox.data.shareWatching
            }
            disabled={visibility.isPending}
            onChange={(e) => visibility.mutate({ visible: e.target.checked, watching: true })}
          />
          Показывать друзьям, что я смотрю
        </label>
      )}
      {(inbox.isError || visibility.isError) && (
        <Feedback tone="error">Не удалось обновить видимость статуса.</Feedback>
      )}
      <div role="group" aria-label="Списки друзей" className="flex flex-wrap gap-1">
        {sections.map(({ id, label, rows }) => (
          <button
            key={id}
            type="button"
            aria-pressed={active.id === id}
            className="inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-sm font-semibold text-text-secondary hover:bg-watermark/10 focus-visible:outline-2 focus-visible:outline-action aria-pressed:bg-action aria-pressed:text-action-text"
            onClick={() => {
              setSearch('');
              setParams({ tab: 'friends', list: id }, { replace: true, preventScrollReset: true });
            }}
          >
            {label}
            <span className="tabular-nums">{rows.length}</span>
          </button>
        ))}
      </div>
      {query.isError && (
        <Feedback tone="error">Не удалось обновить список. Показаны сохранённые данные.</Feedback>
      )}
      {active.rows.length > 0 && (
        <SearchInput
          aria-label="Поиск в списке"
          placeholder="Имя или @адрес"
          value={search}
          onQueryChange={setSearch}
        />
      )}
      {!matches.length && (
        <p role="status" className="py-8 text-center text-sm text-text-secondary">
          {active.rows.length ? 'Никого не нашли. Попробуйте другое имя.' : active.empty}
        </p>
      )}
      {groups.map(
        ({ label, rows }) =>
          rows.length > 0 && (
            <div key={label} className="space-y-2">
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
