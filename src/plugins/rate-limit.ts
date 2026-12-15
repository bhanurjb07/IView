import fp from 'fastify-plugin';
import rateLimit from '@fastify/rate-limit';
import { Redis } from 'ioredis';

/**
 * Registers @fastify/rate-limit in opt-in mode (routes set `config.rateLimit`), keyed by IP.
 * Counters live in Redis when the Redis plugin holds a real ioredis client. An injected fake
 * client (tests) cannot run Lua scripts, so the plugin's in-memory store is used instead.
 */
export default fp(
  async (app) => {
    await app.register(rateLimit, {
      global: false,
      nameSpace: 'iview:rate-limit:',
      ...(app.redis instanceof Redis ? { redis: app.redis } : {}),
    });
  },
  { name: 'rate-limit', dependencies: ['redis'] },
);
