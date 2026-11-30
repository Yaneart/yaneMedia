import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
const { cleanup, fireEvent, render, screen, waitFor, within } =
  await import('@testing-library/react');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { PlaybackAdsSettings } = await import('../src/pages/profile/ui/PlaybackAdsSettings');
const originalFetch = globalThis.fetch;
const client = new QueryClient();

afterAll(() => {
  cleanup();
  client.clear();
  globalThis.fetch = originalFetch;
  void GlobalRegistrator.unregister();
});

test('an administrator can order the MP4 clips, switch modes, and save timing', async () => {
  let reports = 0;
  const fetchSettings = mock(async (url: string, init?: RequestInit) =>
    Response.json({
      data: url.endsWith('/statistics')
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
    }),
  );
  globalThis.fetch = fetchSettings as unknown as typeof fetch;

  render(
    <QueryClientProvider client={client}>
      <PlaybackAdsSettings accountKey="admin@example.com" />
    </QueryClientProvider>,
  );

  await screen.findByLabelText('Ролик 1 · HTTPS-ссылка на MP4');
  const report = within(await screen.findByRole('table', { name: 'Статистика роликов' }));
  expect(report.getAllByRole('cell').map(({ textContent }) => textContent)).toEqual([
    'Мидролл',
    '1',
    '3',
    '2',
    '1',
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Обновить статистику' }));
  await waitFor(() => expect(report.getAllByRole('cell', { name: '2' })).toHaveLength(2));
  fireEvent.click(screen.getByRole('button', { name: 'Добавить ролик' }));
  fireEvent.change(screen.getByLabelText('Ролик 2 · HTTPS-ссылка на MP4'), {
    target: { value: 'https://cdn.example/second.mp4' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Поднять ролик 2' }));
  fireEvent.click(screen.getByRole('button', { name: 'Добавить ролик' }));
  fireEvent.click(screen.getByRole('button', { name: 'Удалить ролик 3' }));
  expect(screen.queryByLabelText('Ролик 3 · HTTPS-ссылка на MP4')).toBeNull();
  expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  fireEvent.click(screen.getByLabelText('Показывать рекламу'));
  expect(screen.getAllByRole('checkbox')).toHaveLength(3);
  fireEvent.click(screen.getByLabelText('Перед фильмом или серией'));
  fireEvent.click(screen.getByLabelText('Во время просмотра'));
  fireEvent.click(screen.getByLabelText('Показывать рекламу'));
  expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  fireEvent.click(screen.getByLabelText('Показывать рекламу'));
  fireEvent.change(screen.getByLabelText('До пропуска, секунд'), { target: { value: '10' } });
  fireEvent.change(screen.getByLabelText('Интервал во время просмотра, минут'), {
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
    prerollEnabled: false,
    midrollEnabled: true,
    skipAfterSeconds: 10,
    midrollIntervalMinutes: 25,
  });
});
