import type { ReleaseItem, ReleasePage } from './releases.service';

export const RELEASE_PAGE_SIZE = 24;

type FetchPage<Item extends ReleaseItem> = (page: number) => Promise<ReleasePage<Item>>;
type ReleaseCollection<Item extends ReleaseItem> = Pick<ReleasePage<Item>, 'items' | 'partial'>;

export async function collectReleases<Item extends ReleaseItem>(
  source: FetchPage<Item> | FetchPage<Item>[],
  end = Infinity,
): Promise<ReleaseCollection<Item>> {
  const items = new Map<string, Item>();
  let partial = false;
  for (const fetchPage of Array.isArray(source) ? source : [source]) {
    for (let sourcePage = 1; sourcePage <= 50; sourcePage++) {
      const result = await fetchPage(sourcePage);
      partial ||= result.partial;
      for (const item of result.items) {
        if (!items.has(item.mediaRef)) items.set(item.mediaRef, item);
      }
      if (items.size > end || !result.hasMore) break;
    }
    if (items.size > end) break;
  }
  return { items: [...items.values()], partial };
}

export function getReleasePage<Item extends ReleaseItem>(
  { items, partial }: ReleaseCollection<Item>,
  page: number,
): ReleasePage<Item> {
  const end = page * RELEASE_PAGE_SIZE;
  return { items: items.slice(end - RELEASE_PAGE_SIZE, end), hasMore: items.length > end, partial };
}

export async function paginateReleases<Item extends ReleaseItem>(
  page: number,
  source: FetchPage<Item> | FetchPage<Item>[],
  compare?: (first: Item, second: Item) => number,
): Promise<ReleasePage<Item>> {
  const result = await collectReleases(source, compare ? undefined : page * RELEASE_PAGE_SIZE);
  if (compare) result.items.sort(compare);
  return getReleasePage(result, page);
}
