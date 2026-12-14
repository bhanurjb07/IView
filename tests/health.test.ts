import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';

const config = loadConfig({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://user:secret@db.invalid:5432/iview',
  REDIS_URL: 'redis://:secret@redis.invalid:6379',
});

const upDb = () => ({
  query: vi.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }),
  end: vi.fn(),
});
const downDb = () => ({
  query: vi
    .fn()
    .mockRejectedValue(new Error('connect ECONNREFUSED postgres://user:secret@db.invalid')),
  end: vi.fn(),
});
const upRedis = () => ({
  ping: vi.fn().mockResolvedValue('PONG'),
  quit: vi.fn().mockResolvedValue('OK'),
  disconnect: vi.fn(),
});
const downRedis = () => ({
  ping: vi.fn().mockRejectedValue(new Error('redis://:secret@redis.invalid refused')),
  quit: vi.fn().mockResolvedValue('OK'),
  disconnect: vi.fn(),
});

let app: FastifyInstance;
afterEach(async () => {
  await app.close();
});

describe('GET /health', () => {
  it('returns 200 when postgres and redis are up', async () => {
    app = await buildApp(config, { db: upDb() as never, redis: upRedis() as never });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', checks: { postgres: 'up', redis: 'up' } });
  });

  it('returns 503 naming postgres when postgres is down', async () => {
    app = await buildApp(config, { db: downDb() as never, redis: upRedis() as never });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json().checks).toEqual({ postgres: 'down', redis: 'up' });
  });

  it('returns 503 naming redis when redis is down, without leaking details', async () => {
    app = await buildApp(config, { db: upDb() as never, redis: downRedis() as never });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json().checks).toEqual({ postgres: 'up', redis: 'down' });
    expect(res.body).not.toMatch(/secret|invalid|redis:\/\/|postgres:\/\/|at /);
  });

  it('closes both connections on shutdown', async () => {
    const db = upDb();
    const redis = upRedis();
    app = await buildApp(config, { db: db as never, redis: redis as never });
    await app.close();
    expect(db.end).toHaveBeenCalled();
    expect(redis.quit).toHaveBeenCalled();
  });
});
