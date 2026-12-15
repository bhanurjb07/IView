import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config/env.js';
import dbPlugin, { type Db } from './plugins/db.js';
import redisPlugin, { type RedisClient } from './plugins/redis.js';
import jwtPlugin from './plugins/jwt.js';
import rateLimitPlugin from './plugins/rate-limit.js';
import authRoutes from './routes/auth.js';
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
    trustProxy: config.TRUST_PROXY,
  });

  app.setErrorHandler((error, request, reply) => {
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (statusCode && statusCode >= 400 && statusCode < 500) {
      request.log.warn({ err: { name: (error as Error).name } }, 'request failed');
      return reply.code(statusCode).send({ error: (error as Error).message });
    }
    // The stack goes to the server log only; the client never sees it.
    request.log.error({ err: error }, 'request failed');
    return reply.code(500).send({ error: 'Internal Server Error' });
  });

  await app.register(dbPlugin, { connectionString: config.DATABASE_URL, client: overrides.db });
  await app.register(redisPlugin, { url: config.REDIS_URL, client: overrides.redis });
  await app.register(rateLimitPlugin);
  await app.register(jwtPlugin, { secret: config.JWT_SECRET });
  await app.register(healthRoutes);
  await app.register(authRoutes, { prefix: '/auth' });

  return app;
}
