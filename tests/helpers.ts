import { loadConfig, type Config } from '../src/config/env.js';

// Test-only value, never used outside the test suite.
export const TEST_JWT_SECRET = 'test-only-jwt-secret-0123456789abcdef';

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://user:secret@db.invalid:5432/iview',
    REDIS_URL: 'redis://:secret@redis.invalid:6379',
    JWT_SECRET: TEST_JWT_SECRET,
    ...overrides,
  });
}
