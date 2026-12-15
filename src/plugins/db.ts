import fp from 'fastify-plugin';
import pg from 'pg';

export type Db = Pick<pg.Pool, 'query' | 'end'>;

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
