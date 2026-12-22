import { ConflictException } from '@nestjs/common';
import { inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { mediaWorks } from '../media/registry/media-registry.schema';

type Transaction = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];

// A merge also conflicts with operations without a single work key (clear, trim).
// Take this before work/user rows. Never upgrade a shared lock within a transaction.
export async function lockUserMedia(tx: Transaction, mode: 'write' | 'merge') {
  await tx.execute(
    mode === 'merge'
      ? sql`select pg_advisory_xact_lock(725134, 7)`
      : sql`select pg_advisory_xact_lock_shared(725134, 7)`,
  );
}

// Read in a separate statement after waiting, with a fresh READ COMMITTED snapshot.
export async function resolveWriteRefs(tx: Transaction, refs: readonly string[]) {
  const redirects = new Map<string, string | null>();
  let pending = [...new Set(refs)];
  while (pending.length) {
    const { rows } = await tx.execute<{ ref: string; target: string | null }>(sql`
      select media_ref as ref, redirect_media_ref as target from ${mediaWorks}
      where ${inArray(mediaWorks.mediaRef, pending)}
    `);
    for (const { ref, target } of rows) redirects.set(ref, target);
    pending = rows.flatMap(({ target }) => (target && !redirects.has(target) ? [target] : []));
  }
  return refs.map((ref) => {
    const seen = new Set<string>();
    let next = redirects.get(ref);
    while (next) {
      if (seen.has(ref)) throw new ConflictException('Cyclic media redirect');
      seen.add(ref);
      ref = next;
      next = redirects.get(ref);
    }
    return ref;
  });
}

export function writeUserMedia<T>(
  db: NodePgDatabase,
  refs: readonly string[],
  write: (tx: Transaction, resolved: string[]) => Promise<T>,
) {
  return db.transaction(async (tx) => {
    await lockUserMedia(tx, 'write');
    return write(tx, await resolveWriteRefs(tx, refs));
  });
}
