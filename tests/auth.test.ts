import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { testConfig } from './helpers.js';

interface Row {
  id: string;
  email: string;
  password_hash: string;
}

/** Tiny in-memory stand-in for the users table, keyed on the exact SQL the service runs. */
function fakeDb() {
  const rows: Row[] = [];
  const query = vi.fn(async (text: string, params: unknown[] = []) => {
    if (text.startsWith('INSERT INTO users')) {
      const [email, hash] = params as [string, string];
      if (rows.some((r) => r.email.toLowerCase() === email.toLowerCase())) {
        throw Object.assign(new Error('duplicate key value'), { code: '23505' });
      }
      const row = { id: crypto.randomUUID(), email, password_hash: hash };
      rows.push(row);
      return { rows: [{ id: row.id, email: row.email }] };
    }
    if (text.includes('WHERE lower(email)')) {
      return { rows: rows.filter((r) => r.email.toLowerCase() === params[0]) };
    }
    if (text.includes('WHERE id =')) {
      return {
        rows: rows.filter((r) => r.id === params[0]).map(({ id, email }) => ({ id, email })),
      };
    }
    throw new Error(`unexpected query: ${text}`);
  });
  return { rows, query, end: vi.fn() };
}

const fakeRedis = () => ({
  ping: vi.fn().mockResolvedValue('PONG'),
  quit: vi.fn().mockResolvedValue('OK'),
  disconnect: vi.fn(),
});

const PASSWORD = 'correct horse battery';

let app: FastifyInstance;
let db: ReturnType<typeof fakeDb>;

beforeEach(async () => {
  db = fakeDb();
  app = await buildApp(testConfig(), { db: db as never, redis: fakeRedis() as never });
});
afterEach(async () => {
  await app.close();
});

const signup = (body: unknown, remoteAddress = '10.0.0.1') =>
  app.inject({ method: 'POST', url: '/auth/signup', payload: body as object, remoteAddress });
const login = (body: unknown, remoteAddress = '10.0.0.1') =>
  app.inject({ method: 'POST', url: '/auth/login', payload: body as object, remoteAddress });

describe('POST /auth/signup', () => {
  it('creates a user, normalizes the email and never returns the password or hash', async () => {
    const res = await signup({ email: '  Alice@Example.COM ', password: PASSWORD });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ id: expect.any(String), email: 'alice@example.com' });
    expect(res.body).not.toMatch(/password|argon2/i);
    // Stored as an argon2id hash, not the plain password.
    expect(db.rows[0]?.password_hash).toMatch(/^\$argon2id\$/);
    expect(db.rows[0]?.password_hash).not.toContain(PASSWORD);
  });

  it('returns 409 for a duplicate email, ignoring case', async () => {
    await signup({ email: 'bob@example.com', password: PASSWORD });
    const res = await signup({ email: 'BOB@example.com', password: PASSWORD });
    expect(res.statusCode).toBe(409);
  });

  it.each([
    ['short password', { email: 'a@example.com', password: 'short' }],
    ['password over 128 chars', { email: 'a@example.com', password: 'x'.repeat(129) }],
    ['bad email', { email: 'not-an-email', password: PASSWORD }],
    ['missing body fields', {}],
  ])('returns 400 for %s', async (_name, body) => {
    const res = await signup(body);
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain(PASSWORD);
  });
});

describe('POST /auth/login', () => {
  beforeEach(async () => {
    await signup({ email: 'carol@example.com', password: PASSWORD });
  });

  it('returns a 15 minute bearer token for valid credentials', async () => {
    const res = await login({ email: ' Carol@Example.com', password: PASSWORD });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
    const claims = app.jwt.decode<{ exp: number; iat: number }>(body.accessToken);
    expect(claims?.exp).toBe((claims?.iat ?? 0) + 900);
  });

  it('gives the same 401 for an unknown email and a wrong password', async () => {
    const wrongPassword = await login({ email: 'carol@example.com', password: 'wrong password' });
    const unknownEmail = await login({ email: 'nobody@example.com', password: PASSWORD });
    expect(wrongPassword.statusCode).toBe(401);
    expect(unknownEmail.statusCode).toBe(401);
    expect(unknownEmail.body).toBe(wrongPassword.body);
  });

  it('returns 429 once the per-IP limit is exceeded', async () => {
    const results = [];
    for (let i = 0; i < 11; i++) {
      results.push(
        (await login({ email: 'x@example.com', password: 'nope' }, '10.0.0.9')).statusCode,
      );
    }
    expect(results.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(results[10]).toBe(429);
    // A different IP is unaffected.
    expect(
      (await login({ email: 'x@example.com', password: 'nope' }, '10.0.0.10')).statusCode,
    ).toBe(401);
  });
});

describe('GET /auth/me', () => {
  const me = (authorization?: string) =>
    app.inject({ method: 'GET', url: '/auth/me', headers: authorization ? { authorization } : {} });

  it('rejects a missing token', async () => {
    expect((await me()).statusCode).toBe(401);
  });

  it('rejects an invalid token', async () => {
    expect((await me('Bearer not.a.token')).statusCode).toBe(401);
  });

  it('rejects a token signed with a different secret', async () => {
    const other = await buildApp(testConfig({ JWT_SECRET: 'z'.repeat(40) }), {
      db: db as never,
      redis: fakeRedis() as never,
    });
    const forged = other.jwt.sign({ sub: crypto.randomUUID() });
    await other.close();
    expect((await me(`Bearer ${forged}`)).statusCode).toBe(401);
  });

  it('returns the current user for a valid token', async () => {
    const created = (await signup({ email: 'dave@example.com', password: PASSWORD })).json();
    const { accessToken } = (await login({ email: 'dave@example.com', password: PASSWORD })).json();
    const res = await me(`Bearer ${accessToken}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ id: created.id, email: 'dave@example.com' });
  });
});
