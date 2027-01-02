import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register();
const { act, cleanup, fireEvent, render, waitFor } = await import('@testing-library/react');
const { ReleasePosterOverlay } = await import('../src/pages/releases/ReleasePosterOverlay');
const { formatReleaseDate, groupScheduleByDay } =
  await import('../src/pages/releases/releasePresentation');
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

describe('release cards', () => {
  test('puts a precise premiere date over a darkened upcoming poster', () => {
    const { container, getByText } = render(<ReleasePosterOverlay date="2027-02" />);
    expect(getByText('Скоро на экране')).toBeTruthy();
    expect(container.querySelector('time')?.dateTime).toBe('2027-02');
    expect(container.textContent).toContain('февраль');
    expect(container.firstElementChild?.className).toContain('absolute inset-0');
  });
  test('labels a calendar premiere without repeating its schedule heading date', () => {
    const { container, getByText } = render(<ReleasePosterOverlay kind="premiere" />);
    expect(getByText('Премьера')).toBeTruthy();
    expect(container.querySelector('time')).toBeNull();
  });
  test('does not invent a precise release date', () => {
    expect(formatReleaseDate('2027')).toBe('2027 год');
    expect(formatReleaseDate(undefined)).toBe('Дата уточняется');
    expect(formatReleaseDate('bad-date')).toBe('Дата уточняется');
  });
});

describe('schedule days', () => {
  test('groups date-only premieres and episodes by Moscow day across page boundaries', () => {
    const firstPage = [
      { releaseDate: '2027-02-08' },
      { releaseDate: '2026-12-09', nextEpisodeAt: '2027-02-08T21:30:00Z' },
    ];
    const secondPage = [{ releaseDate: '2027-02-09' }, { nextEpisodeAt: '2027-02-10' }];

    expect(groupScheduleByDay([...firstPage, ...secondPage])).toEqual([
      { day: '2027-02-08', items: [firstPage[0]] },
      { day: '2027-02-09', items: [firstPage[1], secondPage[0]] },
      { day: '2027-02-10', items: [secondPage[1]] },
    ]);
  });

  test('orders exact days and keeps undated entries together at the end', () => {
    const undated = [{ releaseDate: '2027-02' }, { nextEpisodeAt: 'bad-date' }, {}];
    const first = { releaseDate: '2027-02-08' };
    const second = { releaseDate: '2027-02-09' };

    expect(groupScheduleByDay([second, ...undated, first])).toEqual([
      { day: '2027-02-08', items: [first] },
      { day: '2027-02-09', items: [second] },
      { day: '', items: undated },
    ]);
  });
});

const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { MemoryRouter } = await import('react-router');
const { TelegramBotSettings } =
  await import('../src/features/release-notifications/TelegramBotSettings');
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('links a bot from profile, saves digest preference and disconnects the chat', async () => {
  const botUrl = 'https://t.me/yane_test_bot';
  const linkUrl = botUrl + '?start=fixture';
  let settings = { available: true, connected: false, mode: 'off', botUrl };
  const mutations: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (init?.method) {
        expect(new Headers(init.headers).get('X-YaneMedia-CSRF')).toBe('1');
        mutations.push(init.method);
      }
      if (url.endsWith('/settings/link')) return Response.json({ data: { url: linkUrl } });
      if (init?.method === 'PATCH') {
        expect(JSON.parse(String(init.body))).toEqual({ mode: 'daily' });
        settings = { ...settings, mode: JSON.parse(String(init.body)).mode };
      }
      if (init?.method === 'DELETE') {
        settings = { ...settings, connected: false, mode: 'off' };
        return new Response(null, { status: 204 });
      }
      return Response.json({ data: settings });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <TelegramBotSettings accountKey="fixture" releaseEnabled={false} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await view.findByRole('button', { name: 'Подключить Telegram' }));
  const link = await view.findByRole('link', { name: /Открыть Telegram/ });
  expect(link.getAttribute('href')).toBe(linkUrl);
  settings = { ...settings, connected: true };
  await client.refetchQueries();
  const mode = await view.findByRole('button', { name: 'Уведомления в Telegram' });
  fireEvent.click(mode);
  expect(await view.findAllByRole('option')).toHaveLength(3);
  fireEvent.click(await view.findByRole('option', { name: 'Релизы в сводке после 20:00 МСК' }));
  await waitFor(() => expect(mode.textContent).toContain('Релизы в сводке после 20:00 МСК'), {
    container: view.container,
  });
  expect(await view.findByText(/Релизы из избранного отключены/)).toBeTruthy();
  fireEvent.click(await view.findByRole('button', { name: 'Отключить чат' }));
  expect(await view.findByRole('button', { name: 'Подключить Telegram' })).toBeTruthy();
  expect(mutations).toEqual(['POST', 'PATCH', 'DELETE']);
  await act(async () => {
    view.unmount();
    client.clear();
  });
});
