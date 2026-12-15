import fp from 'fastify-plugin';
import pg from 'pg';

export type Db = Pick<pg.Pool, 'query' | 'end' | 'connect'>;

/** What a transaction callback can use: queries on the one checked-out connection. */
export type TxClient = Pick<pg.PoolClient, 'query'>;

/**
 * Runs `fn` between BEGIN and COMMIT on a single connection. Any error rolls back and is
 * rethrown, and the connection is always returned to the pool.
 */
export async function withTransaction<T>(db: Db, fn: (client: TxClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true; 
    }
    throw err;
  } finally {
    client.release(discard);
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
  }
}

export interface DbPluginOptions {
  connectionString: string;
  client?: Db;
}

export default fp<DbPluginOptions>(
  async (app, opts) => {
    const db: Db =
      opts.client ??
      new pg.Pool({ connectionString: opts.connectionString, connectionTimeoutMillis: 5000 });
    if (db instanceof pg.Pool) {
      db.on('error', (err) =>
        app.log.error({ code: (err as { code?: string }).code }, 'postgres idle client error'),
      );
    }
    app.decorate('db', db);
    app.addHook('onClose', async () => {
      await db.end();
    });
  },
  { name: 'db' },
);
