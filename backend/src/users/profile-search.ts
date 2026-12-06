import { sql } from 'drizzle-orm';
import { users } from './entities/user.entity';
import { HANDLE_PATTERN } from './handle';

export function profileSearch(query: string) {
  const term = query.trim().replace(/\s+/gu, ' ');
  const handleOnly = term.startsWith('@');
  const prefix = (handleOnly ? term.slice(1) : term).toLowerCase();
  const validHandle = HANDLE_PATTERN.test(prefix);
  const handleMatch = validHandle ? sql`starts_with(${users.handle}, ${prefix})` : sql`false`;
  if (handleOnly) return validHandle ? { where: handleMatch, orderBy: [users.handle] } : null;

  const length = Array.from(term).length;
  if (length < 2 || length > 50 || term.includes('\0')) return null;

  const name = sql`lower(regexp_replace(trim(${users.displayName}), '[[:space:]]+', ' ', 'g'))`;
  const nameQuery = sql`lower(${term})`;
  return {
    where: sql`${handleMatch} or strpos(${name}, ${nameQuery}) > 0`,
    orderBy: [
      sql`case
        when ${users.handle} = ${prefix} then 0
        when ${name} = ${nameQuery} then 1
        when ${handleMatch} then 2
        when starts_with(${name}, ${nameQuery}) then 3
        else 4
      end`,
      users.handle,
    ],
  };
}
