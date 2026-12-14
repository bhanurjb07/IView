import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config/env.js';
import dbPlugin, { type Db } from './plugins/db.js';
import redisPlugin, { type RedisClient } from './plugins/redis.js';
import healthRoutes from './routes/health.js';

export interface AppOverrides {
  db?: Db;
  redis?: RedisClient;
}

export async function buildApp(
  config: Config,
  overrides: AppOverrides = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: config.LOG_LEVEL },
  });

  app.setErrorHandler((error, request, reply) => {
    request.log.error({ err: { name: (error as Error).name } }, 'request failed');
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (statusCode && statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({ error: (error as Error).message });
    }
    return reply.code(500).send({ error: 'Internal Server Error' });
  });

  await app.register(dbPlugin, { connectionString: config.DATABASE_URL, client: overrides.db });
  await app.register(redisPlugin, { url: config.REDIS_URL, client: overrides.redis });
  await app.register(healthRoutes);

  return app;
}
