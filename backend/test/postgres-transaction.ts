import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';

// Pass db to repositories so their transactions use savepoints on the same connection.
export function itWithRollback(
  name: string,
  run: (db: NodePgDatabase, client: Client) => Promise<void>,
) {
  it(name, async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    const rollback = new Error('Rollback successful test');
    try {
      await client.connect();
      await drizzle(client).transaction(async (tx) => {
        await run(tx, client);
        throw rollback;
      });
    } catch (error) {
      if (error !== rollback) throw error;
    } finally {
      await client.end();
    }
  });
}
