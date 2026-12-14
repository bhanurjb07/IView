import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';

describe('loadConfig', () => {
  it('throws a clear message naming missing variables without echoing values', () => {
    expect(() => loadConfig({ REDIS_URL: 'redis://secret-host' })).toThrow(
      /DATABASE_URL: is missing/,
    );
    expect(() => loadConfig({ REDIS_URL: 'redis://secret-host' })).not.toThrow(/secret-host/);
  });

  it('applies defaults', () => {
    const c = loadConfig({ DATABASE_URL: 'x', REDIS_URL: 'y' });
    expect(c.PORT).toBe(3000);
  });
});
