import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { hashToken } from '../src/services/tokens.js';
import { fakeDb, fakeRedis } from './fakeDb.js';
import { testConfig } from './helpers.js';

const PASSWORD = 'correct horse battery';
const EMAIL = 'erin@example.com';

let app: FastifyInstance;
let db: ReturnType<typeof fakeDb>;

beforeEach(async () => {
  db = fakeDb();
  app = await buildApp(testConfig(), { db: db as never, redis: fakeRedis() as never });
});
afterEach(async () => {
  await app.close();
});

let ipCounter = 0;
const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, payload, headers, remoteAddress: `10.1.0.${++ipCounter}` });

async function loginSession() {
  await post('/auth/signup', { email: EMAIL, password: PASSWORD });
  const res = await post('/auth/login', { email: EMAIL, password: PASSWORD });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    accessToken: string;
    refreshToken: string;
    refreshExpiresIn: number;
  };
}

describe('login', () => {
  it('returns a refresh token valid for 30 days and starts a new family each time', async () => {
    const first = await loginSession();
    expect(first.refreshExpiresIn).toBe(30 * 24 * 60 * 60);
    expect(Buffer.from(first.refreshToken, 'base64url').length).toBeGreaterThanOrEqual(32);
    const second = (await post('/auth/login', { email: EMAIL, password: PASSWORD })).json();
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(new Set(db.tokens.map((t) => t.family_id)).size).toBe(2);
  });

  it('never stores the raw token, only its SHA-256 hash', async () => {
    const { refreshToken } = await loginSession();
    const stored = JSON.stringify(db.tokens);
    expect(stored).not.toContain(refreshToken);
    expect(db.tokens[0]?.token_hash).toBe(hashToken(refreshToken));
    expect(db.tokens[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('POST /auth/refresh', () => {
  it('rotates: returns new access and refresh tokens and revokes the old one', async () => {
    const session = await loginSession();
    const res = await post('/auth/refresh', { refreshToken: session.refreshToken });
    expect(res.statusCode).toBe(200);
    const next = res.json();
    expect(next.refreshToken).not.toBe(session.refreshToken);
    expect(next.refreshExpiresIn).toBe(30 * 24 * 60 * 60);
    expect(next.expiresIn).toBe(900);

    const me = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${next.accessToken}` },
    });
    expect(me.statusCode).toBe(200);

    const [old, fresh] = db.tokens;
    expect(old?.revoked_at).not.toBeNull();
    expect(old?.replaced_by).toBe(fresh?.id);
    expect(fresh?.family_id).toBe(old?.family_id);
    expect(fresh?.revoked_at).toBeNull();
    expect(JSON.stringify(db.tokens)).not.toContain(next.refreshToken);
  });

  it('reuse of an already rotated token revokes the whole family', async () => {
    const session = await loginSession();
    const next = (await post('/auth/refresh', { refreshToken: session.refreshToken })).json();

    const reuse = await post('/auth/refresh', { refreshToken: session.refreshToken });
    expect(reuse.statusCode).toBe(401);
    expect(db.tokens.every((t) => t.revoked_at)).toBe(true);

    // The newest token from the same family no longer works either.
    const newest = await post('/auth/refresh', { refreshToken: next.refreshToken });
    expect(newest.statusCode).toBe(401);
  });

  it('does not touch other families when one is revoked', async () => {
    const a = await loginSession();
    const b = (await post('/auth/login', { email: EMAIL, password: PASSWORD })).json();
    await post('/auth/refresh', { refreshToken: a.refreshToken });
    await post('/auth/refresh', { refreshToken: a.refreshToken }); // reuse kills family A
    expect((await post('/auth/refresh', { refreshToken: b.refreshToken })).statusCode).toBe(200);
  });

  it('returns the same 401 for unknown, expired and revoked tokens', async () => {
    const session = await loginSession();
    const unknown = await post('/auth/refresh', { refreshToken: 'x'.repeat(43) });

    const expiring = (await post('/auth/login', { email: EMAIL, password: PASSWORD })).json();
    const row = db.tokens.find((t) => t.token_hash === hashToken(expiring.refreshToken));
    row!.expires_at = new Date(Date.now() - 1000);
    const expired = await post('/auth/refresh', { refreshToken: expiring.refreshToken });

    await post('/auth/logout', { refreshToken: session.refreshToken });
    const revoked = await post('/auth/refresh', { refreshToken: session.refreshToken });

    for (const res of [unknown, expired, revoked]) expect(res.statusCode).toBe(401);
    expect(expired.body).toBe(unknown.body);
    expect(revoked.body).toBe(unknown.body);
  });

  it('returns 400 for a malformed body', async () => {
    expect((await post('/auth/refresh', {})).statusCode).toBe(400);
  });

  it('lets exactly one of two parallel refreshes with the same token succeed', async () => {
    const session = await loginSession();
    const results = await Promise.all([
      post('/auth/refresh', { refreshToken: session.refreshToken }),
      post('/auth/refresh', { refreshToken: session.refreshToken }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 401]);
  });

  it('is rate limited like login (10 per minute per IP)', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/refresh',
        payload: { refreshToken: 'nope' },
        remoteAddress: '10.9.9.9',
      });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
  });
});

describe('POST /auth/logout', () => {
  it('revokes the whole family and returns 204', async () => {
    const session = await loginSession();
    const next = (await post('/auth/refresh', { refreshToken: session.refreshToken })).json();
    const res = await post('/auth/logout', { refreshToken: next.refreshToken });
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe('');
    expect(db.tokens.every((t) => t.revoked_at)).toBe(true);
    expect((await post('/auth/refresh', { refreshToken: next.refreshToken })).statusCode).toBe(401);
  });

  it('returns 204 for an unknown token', async () => {
    const res = await post('/auth/logout', { refreshToken: 'does-not-exist' });
    expect(res.statusCode).toBe(204);
  });
});

describe('POST /auth/logout-all', () => {
  it('requires an access token', async () => {
    expect((await post('/auth/logout-all', {})).statusCode).toBe(401);
  });

  it('revokes every refresh token of the user and leaves other users alone', async () => {
    const one = await loginSession();
    const two = (await post('/auth/login', { email: EMAIL, password: PASSWORD })).json();
    await post('/auth/signup', { email: 'other@example.com', password: PASSWORD });
    const other = (
      await post('/auth/login', { email: 'other@example.com', password: PASSWORD })
    ).json();

    const res = await post('/auth/logout-all', {}, { authorization: `Bearer ${one.accessToken}` });
    expect(res.statusCode).toBe(204);

    expect((await post('/auth/refresh', { refreshToken: one.refreshToken })).statusCode).toBe(401);
    expect((await post('/auth/refresh', { refreshToken: two.refreshToken })).statusCode).toBe(401);
    expect((await post('/auth/refresh', { refreshToken: other.refreshToken })).statusCode).toBe(
      200,
    );
  });
});

describe('TRUST_PROXY', () => {
  const hammer = async (trustProxy: string) => {
    const proxied = await buildApp(testConfig({ TRUST_PROXY: trustProxy }), {
      db: fakeDb() as never,
      redis: fakeRedis() as never,
    });
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await proxied.inject({
        method: 'POST',
        url: '/auth/refresh',
        payload: { refreshToken: 'nope' },
        remoteAddress: '10.8.8.8', // the proxy
        headers: { 'x-forwarded-for': `203.0.113.${i + 1}` }, // a different client each time
      });
      codes.push(res.statusCode);
    }
    await proxied.close();
    return codes;
  };

  it('ignores X-Forwarded-For by default, so one proxy IP is limited', async () => {
    expect((await hammer('false')).at(-1)).toBe(429);
  });

  it('uses X-Forwarded-For when enabled, so each client has its own limit', async () => {
    expect((await hammer('true')).every((c) => c === 401)).toBe(true);
  });
});
