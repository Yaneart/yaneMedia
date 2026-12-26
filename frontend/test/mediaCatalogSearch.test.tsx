import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register();
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { MemoryRouter, useNavigate } = await import('react-router');
const { cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react');
const api = await import('../src/shared/api');
const apiRequest = mock(async (path: string, _options: RequestInit) =>
  path.startsWith('/media/search?')
    ? []
    : { items: [], collections: [], offset: 0, limit: 2, total: 0 },
);
mock.module('../src/shared/api', () => ({ ...api, apiRequest }));
mock.module('../src/features/favorite', () => ({
  useFavorites: () => ({}),
}));
const { MediaCatalog, mediaCatalogQueryOptions } = await import('../src/widgets/media-catalog');

const client = new QueryClient({
  defaultOptions: { queries: { staleTime: 300_000, retry: false } },
});
afterEach(() => {
  cleanup();
  client.clear();
  apiRequest.mockClear();
});
afterAll(() => GlobalRegistrator.unregister());

function Back() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>Назад</button>;
}

function openCatalog(url: string) {
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Back />
        <MediaCatalog title="Фильмы" type="movie" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function requests() {
  return apiRequest.mock.calls.map(([path]) => path.split('?')[0]);
}

test.each(['q=film', 'rating=8'])('loads collections only after clearing %s', async (params) => {
  openCatalog('/?' + params);
  await screen.findByText('Ничего не найдено');
  expect(requests()).toEqual(['/media/search']);

  fireEvent.click(screen.getByText('Сбросить'));
  await screen.findByText('Каталог пока пуст');
  fireEvent.click(screen.getByText('Назад'));
  await screen.findByText('Ничего не найдено');
  expect(requests()).toEqual(['/media/search', '/media/catalog']);
});

test('clearing search reuses the catalog prefetched by navigation', async () => {
  await client.prefetchInfiniteQuery(mediaCatalogQueryOptions('movie'));
  openCatalog('/?q=film');
  await screen.findByText('Ничего не найдено');
  fireEvent.click(screen.getByText('Сбросить'));
  await screen.findByText('Каталог пока пуст');
  expect(requests()).toEqual(['/media/catalog', '/media/search']);
});

test('a draft keeps the catalog request active until the URL changes', async () => {
  openCatalog('/');
  const input = screen.getByLabelText('Поиск: Фильмы');
  fireEvent.change(input, { target: { value: 'film' } });
  const query = client
    .getQueryCache()
    .find({ queryKey: mediaCatalogQueryOptions('movie').queryKey });
  expect(query?.isActive()).toBe(true);
  expect(apiRequest.mock.calls[0][1].signal?.aborted).toBe(false);
  fireEvent.change(input, { target: { value: '' } });
  await screen.findByText('Каталог пока пуст');
  expect(requests()).toEqual(['/media/catalog']);
});

test('hides an earlier empty result during typing and while the next search is pending', async () => {
  window.happyDOM.setURL('https://localhost/');
  openCatalog('/?q=xyz');
  await screen.findByText('Ничего не найдено');
  const pending = Promise.withResolvers<never[]>();
  apiRequest.mockImplementationOnce(() => pending.promise);
  fireEvent.change(screen.getByLabelText('Поиск: Фильмы'), { target: { value: 'Начало' } });
  expect(Boolean(screen.queryByText('Ничего не найдено'))).toBe(false);
  await waitFor(() => expect(requests()).toHaveLength(2));
  expect(Boolean(screen.queryByText('Ничего не найдено'))).toBe(false);
  pending.reject(new Error('503'));
  await screen.findByText('Не удалось выполнить поиск');
  expect(Boolean(screen.queryByText('Ничего не найдено'))).toBe(false);
});
