import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
const { act, cleanup, fireEvent, render, screen, waitFor, within } =
  await import('@testing-library/react');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { PlaybackAdsSettings } = await import('../src/pages/admin/ui/PlaybackAdsSettings');
const { MemoryRouter } = await import('react-router');
const { AuthContext } = await import('../src/entities/auth/model/authContext');
const { AdminPage } = await import('../src/pages/admin/ui/AdminPage');
const originalFetch = globalThis.fetch;
const client = new QueryClient();

afterAll(async () => {
  await act(async () => {
    cleanup();
    client.clear();
  });
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

test('an administrator can order the MP4 clips, switch modes, and save timing', async () => {
  let reports = 0;
  let deleted = false;
  const fetchSettings = mock(async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      deleted = true;
      return new Response(null, { status: 204 });
    }
    return Response.json({
      data: url.endsWith('/statistics')
        ? [
            {
              clipId: 'fixture',
              videoUrl: 'https://cdn.example/advert.mp4',
              placement: 'preroll',
              starts: 8,
              skips: 1,
              completions: 7,
              errors: 0,
            },
            ...(!deleted
              ? [
                  {
                    clipId: 'fixture',
                    videoUrl: 'https://cdn.example/advert.mp4',
                    placement: 'midroll',
                    starts: ++reports,
                    skips: 3,
                    completions: 2,
                    errors: 1,
                  },
                ]
              : []),
          ]
        : init?.method === 'PUT'
          ? JSON.parse(String(init.body))
          : {
              enabled: false,
              videoUrls: ['https://cdn.example/advert.mp4'],
              prerollEnabled: true,
              midrollEnabled: false,
              skipAfterSeconds: 8,
              midrollIntervalMinutes: 30,
            },
    });
  });
  globalThis.fetch = fetchSettings as unknown as typeof fetch;

  const page = (state: import('../src/entities/auth/model/authContext').AuthState) => (
    <MemoryRouter initialEntries={['/admin?tab=ads']}>
      <QueryClientProvider client={client}>
        <AuthContext
          value={{ state, setAuthenticated: mock(), setGuest: mock(), refresh: async () => {} }}
        >
          <AdminPage />
        </AuthContext>
      </QueryClientProvider>
    </MemoryRouter>
  );
  const user = { email: 'admin@example.com', displayName: 'Admin', createdAt: '2026-01-01' };
  const view = render(page({ status: 'loading', user: null }));
  expect(screen.getByLabelText('Загружаем настройки рекламы')).toBeTruthy();
  view.rerender(page({ status: 'guest', user: null }));
  expect(screen.getByText('Войдите, чтобы открыть админку.')).toBeTruthy();
  view.rerender(page({ status: 'authenticated', user }));
  expect(screen.getByText('Доступ к админке есть только у администраторов.')).toBeTruthy();
  expect(fetchSettings).not.toHaveBeenCalled();
  view.rerender(page({ status: 'authenticated', user: { ...user, canManagePlaybackAds: true } }));
  expect(screen.getByLabelText('Загружаем настройки рекламы')).toBeTruthy();
  await screen.findByLabelText('Ролик 1 · MP4');
  const report = within(await screen.findByRole('table', { name: 'Статистика роликов' }));
  const midroll = within(report.getByRole('cell', { name: 'Мидролл' }).closest('tr')!);
  expect(
    midroll
      .getAllByRole('cell')
      .slice(1, -1)
      .map((cell) => within(cell).getByText(/^\d+$/).textContent),
  ).toEqual(['1', '3', '2', '1']);
  fireEvent.click(screen.getByRole('button', { name: 'Обновить статистику' }));
  await waitFor(() => expect(midroll.getAllByRole('cell', { name: '2' })).toHaveLength(2));
  fireEvent.click(screen.getByRole('button', { name: 'Добавить ссылку' }));
  fireEvent.change(screen.getByLabelText('Ролик 2 · MP4'), {
    target: { value: 'https://cdn.example/second.mp4' },
  });
  fireEvent.change(screen.getAllByLabelText('Ссылка рекламодателя')[1]!, {
    target: { value: 'https://advertiser.example/campaign' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Поднять ролик 2' }));
  fireEvent.click(screen.getByRole('button', { name: 'Добавить ссылку' }));
  fireEvent.click(screen.getByRole('button', { name: 'Удалить ролик 3' }));
  expect(screen.queryByLabelText('Ролик 3 · MP4')).toBeNull();
  expect(screen.getAllByRole('switch')).toHaveLength(1);
  fireEvent.click(screen.getByLabelText('Показывать рекламу'));
  expect(screen.getAllByRole('switch')).toHaveLength(3);
  fireEvent.click(screen.getByLabelText('Перед фильмом или серией'));
  fireEvent.click(screen.getByLabelText('Во время просмотра'));
  fireEvent.click(screen.getByLabelText('Показывать рекламу'));
  expect(screen.getAllByRole('switch')).toHaveLength(1);
  fireEvent.click(screen.getByLabelText('Показывать рекламу'));
  fireEvent.change(screen.getByLabelText('До пропуска, с'), { target: { value: '10' } });
  fireEvent.change(screen.getByLabelText('Интервал, мин'), {
    target: { value: '25' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));

  expect(await screen.findByText('Настройки сохранены.')).toBeTruthy();
  const [requestUrl, request] = fetchSettings.mock.calls.find(
    ([, init]) => init?.method === 'PUT',
  )!;
  expect(requestUrl.endsWith('/admin/playback-ads')).toBe(true);
  expect(request).toMatchObject({
    method: 'PUT',
    credentials: 'include',
    headers: { 'X-YaneMedia-CSRF': '1' },
  });
  expect(JSON.parse(String(request?.body))).toEqual({
    enabled: true,
    videoUrls: ['https://cdn.example/second.mp4', 'https://cdn.example/advert.mp4'],
    clickUrls: ['https://advertiser.example/campaign', null],
    prerollEnabled: false,
    midrollEnabled: true,
    skipAfterSeconds: 10,
    midrollIntervalMinutes: 25,
  });

  const remove = report.getByRole('button', { name: 'Удалить статистику: advert.mp4, Мидролл' });
  fireEvent.click(remove);
  const confirmation = within(
    screen.getByRole('alertdialog', { name: 'Удалить статистику ролика?' }),
  );
  fireEvent.click(confirmation.getByRole('button', { name: 'Отмена' }));
  expect(deleted).toBe(false);
  fireEvent.click(remove);
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Удалить' }));
  expect(await screen.findByText('Статистика удалена.')).toBeTruthy();
  expect(report.queryByRole('cell', { name: 'Мидролл' })).toBeNull();
  expect(report.getByRole('cell', { name: 'Преролл' })).toBeTruthy();
  expect(fetchSettings.mock.calls.find(([, init]) => init?.method === 'DELETE')).toEqual([
    expect.stringMatching(/\/admin\/playback-ads\/statistics\/fixture\/midroll$/),
    { method: 'DELETE', credentials: 'include', headers: { 'X-YaneMedia-CSRF': '1' } },
  ]);
  expect(screen.getByLabelText('Ролик 2 · MP4')).toHaveProperty(
    'value',
    'https://cdn.example/advert.mp4',
  );
});

test('chooses a local MP4 and uploads it on save without losing the advertiser URL', async () => {
  const videoUrl = `/playback/ads/videos/${'a'.repeat(64)}/my%20clip.mp4`;
  const fetchSettings = mock(async (url: string, init?: RequestInit) =>
    Response.json({
      data: url.endsWith('/statistics')
        ? []
        : init?.method === 'POST'
          ? { videoUrl }
          : init?.method === 'PUT'
            ? JSON.parse(String(init.body))
            : {
                enabled: false,
                videoUrls: [],
                prerollEnabled: true,
                midrollEnabled: false,
                skipAfterSeconds: 8,
                midrollIntervalMinutes: 30,
              },
    }),
  );
  globalThis.fetch = fetchSettings as unknown as typeof fetch;

  const account = render(
    <QueryClientProvider client={client}>
      <PlaybackAdsSettings accountKey="upload-admin" />
    </QueryClientProvider>,
  );
  const form = within(account.container);
  const picker = await form.findByLabelText('Выбрать MP4 с компьютера');
  const file = new File(['mp4 fixture'], 'my clip.mp4', { type: 'video/mp4' });
  fireEvent.change(picker, { target: { files: [file] } });
  expect(form.getByLabelText('Ролик 1 · MP4')).toHaveProperty('value', file.name);
  expect(fetchSettings.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  fireEvent.change(form.getByLabelText('Ссылка рекламодателя'), {
    target: { value: 'https://advertiser.example/campaign' },
  });
  fireEvent.click(form.getByRole('button', { name: 'Сохранить настройки' }));

  expect(await form.findByText('Настройки сохранены.')).toBeTruthy();
  const [upload, save] = fetchSettings.mock.calls.filter(([, init]) =>
    ['POST', 'PUT'].includes(init?.method ?? ''),
  );
  expect(upload?.[0]).toEndWith('/admin/playback-ads/videos');
  const uploadBody = upload?.[1]?.body;
  expect(uploadBody).toBeInstanceOf(FormData);
  expect(uploadBody instanceof FormData && uploadBody.get('name')).toBe(file.name);
  expect(JSON.parse(String(save?.[1]?.body))).toMatchObject({
    videoUrls: [videoUrl],
    clickUrls: ['https://advertiser.example/campaign'],
  });
  expect(form.getByLabelText('Ролик 1 · MP4')).toHaveProperty('value', file.name);
});
