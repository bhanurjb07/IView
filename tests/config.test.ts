import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';

describe('loadConfig', () => {
  it('throws a clear message naming missing variables without echoing values', () => {
    expect(() => loadConfig({ REDIS_URL: 'redis://secret-host' })).toThrow(
      /DATABASE_URL: is missing/,
    );
    expect(() => loadConfig({ REDIS_URL: 'redis://secret-host' })).not.toThrow(/secret-host/);
  });

  it('rejects a JWT_SECRET shorter than 32 characters without echoing it', () => {
    const env = { DATABASE_URL: 'x', REDIS_URL: 'y', JWT_SECRET: 'too-short-secret' };
    expect(() => loadConfig(env)).toThrow(/JWT_SECRET: is invalid/);
    expect(() => loadConfig(env)).not.toThrow(/too-short-secret/);
  });

  it('parses TRUST_PROXY as a real boolean, defaulting to false', () => {
    const base = { DATABASE_URL: 'x', REDIS_URL: 'y', JWT_SECRET: 'z'.repeat(32) };
    expect(loadConfig(base).TRUST_PROXY).toBe(false);
    expect(loadConfig({ ...base, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(loadConfig({ ...base, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
    expect(() => loadConfig({ ...base, TRUST_PROXY: 'yes' })).toThrow(/TRUST_PROXY: is invalid/);
  });

  it('applies defaults', () => {
    const c = loadConfig({ DATABASE_URL: 'x', REDIS_URL: 'y', JWT_SECRET: 'z'.repeat(32) });
    expect(c.PORT).toBe(3000);
  });
});
