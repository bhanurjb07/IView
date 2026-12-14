import fp from 'fastify-plugin';
import { Redis } from 'ioredis';

export type RedisClient = Pick<Redis, 'ping' | 'quit' | 'disconnect'>;

declare module 'fastify' {
  interface FastifyInstance {
    redis: RedisClient;
  }
}

export interface RedisPluginOptions {
  url: string;
  /** Inject a client instead of creating one (used by tests). */
  client?: RedisClient;
}

export default fp<RedisPluginOptions>(
  async (app, opts) => {
    const redis: RedisClient =
      opts.client ??
      new Redis(opts.url, {
        maxRetriesPerRequest: 1,
        retryStrategy: (times) => Math.min(times * 200, 2000),
      });
    if (redis instanceof Redis) {
      redis.on('error', (err) =>
        app.log.error({ code: (err as { code?: string }).code }, 'redis error'),
      );
    }
    app.decorate('redis', redis);
    app.addHook('onClose', async () => {
      try {
        await redis.quit();
      } catch {
        redis.disconnect();
      }
    });
  },
  { name: 'redis' },
);
