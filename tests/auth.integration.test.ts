import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';
import { TEST_JWT_SECRET } from './helpers.js';

// Needs real Postgres (migrated) and Redis. CI provides both; locally set DATABASE_URL and REDIS_URL.
const { DATABASE_URL, REDIS_URL } = process.env;
const run = DATABASE_URL && REDIS_URL ? describe : describe.skip;

run('auth against real Postgres and Redis', () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const email = `Integration-${suffix}@Example.com`;
  const password = 'integration test password';
  // Rate limit keys are per IP and live in Redis, so use an address unique to this run.
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  let app: FastifyInstance;
  let pool: pg.Pool;

  beforeAll(async () => {
    const config = loadConfig({ ...process.env, LOG_LEVEL: 'silent', JWT_SECRET: TEST_JWT_SECRET });
    app = await buildApp(config);
    pool = new pg.Pool({ connectionString: DATABASE_URL });
  });

  afterAll(async () => {
    await pool.query('DELETE FROM users WHERE email LIKE $1', [`integration-${suffix}@%`]);
    await pool.end();
    await app.close();
  });

  const post = (url: string, payload: object) =>
    app.inject({ method: 'POST', url, payload, remoteAddress: ip });

  it('signs up, rejects a case-variant duplicate, logs in and reads /auth/me', async () => {
    const created = await post('/auth/signup', { email, password });
    expect(created.statusCode).toBe(201);
    expect(created.json().email).toBe(email.toLowerCase());

    const dup = await post('/auth/signup', { email: email.toUpperCase(), password });
    expect(dup.statusCode).toBe(409);

    const stored = await pool.query('SELECT password_hash FROM users WHERE id = $1', [
      created.json().id,
    ]);
    expect(stored.rows[0].password_hash).toMatch(/^\$argon2id\$/);

    const wrong = await post('/auth/login', { email, password: 'wrong password' });
    expect(wrong.statusCode).toBe(401);

    const ok = await post('/auth/login', { email, password });
    expect(ok.statusCode).toBe(200);
    const me = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${ok.json().accessToken}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toEqual({ id: created.json().id, email: email.toLowerCase() });
  });

  it('enforces the login rate limit through Redis', async () => {
    // Already used 2 login attempts above; the limit is 10 per minute.
    const statuses: number[] = [];
    for (let i = 0; i < 9; i++) {
      statuses.push((await post('/auth/login', { email, password: 'wrong password' })).statusCode);
    }
    expect(statuses).toContain(429);
    const keys = await (app.redis as unknown as { keys: (p: string) => Promise<string[]> }).keys(
      'iview:rate-limit:*',
    );
    expect(keys.length).toBeGreaterThan(0);
  });
});
