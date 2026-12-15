import { vi } from 'vitest';

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
}

export interface TokenRow {
  id: string;
  user_id: string;
  family_id: string;
  token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
  replaced_by: string | null;
}

/**
 * In-memory stand-in for the users and refresh_tokens tables, keyed on the exact SQL the
 * services run. BEGIN takes a global lock that COMMIT/ROLLBACK/release give back, which mimics
 * SELECT ... FOR UPDATE serializing two transactions. Writes are applied immediately and are not
 * undone by ROLLBACK, so rollback behaviour is only covered by the real-Postgres tests.
 */
export function fakeDb() {
  const users: UserRow[] = [];
  const tokens: TokenRow[] = [];

  let lockTail: Promise<void> = Promise.resolve();

  const handle = (text: string, params: unknown[]) => {
    if (text.startsWith('INSERT INTO users')) {
      const [email, hash] = params as [string, string];
      if (users.some((r) => r.email.toLowerCase() === email.toLowerCase())) {
        throw Object.assign(new Error('duplicate key value'), { code: '23505' });
      }
      const row = { id: crypto.randomUUID(), email, password_hash: hash };
      users.push(row);
      return { rows: [{ id: row.id, email: row.email }] };
    }
    if (text.includes('FROM users WHERE lower(email)')) {
      return { rows: users.filter((r) => r.email.toLowerCase() === params[0]) };
    }
    if (text.includes('FROM users WHERE id =')) {
      return {
        rows: users.filter((r) => r.id === params[0]).map(({ id, email }) => ({ id, email })),
      };
    }
    if (text.startsWith('INSERT INTO refresh_tokens')) {
      const [user_id, family_id, token_hash, expires_at] = params as [string, string, string, Date];
      const row: TokenRow = {
        id: crypto.randomUUID(),
        user_id,
        family_id,
        token_hash,
        expires_at,
        revoked_at: null,
        replaced_by: null,
      };
      tokens.push(row);
      return { rows: [{ id: row.id }] };
    }
    if (text.includes('FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE')) {
      return {
        rows: tokens
          .filter((t) => t.token_hash === params[0])
          .map((t) => ({ ...t, expired: t.expires_at <= new Date() })),
      };
    }
    if (text.includes('(SELECT family_id FROM refresh_tokens')) {
      const family = tokens.find((t) => t.token_hash === params[0])?.family_id;
      for (const t of tokens)
        if (t.family_id === family && !t.revoked_at) t.revoked_at = new Date();
      return { rows: [] };
    }
    if (text.includes('WHERE family_id = $1 AND revoked_at IS NULL')) {
      for (const t of tokens)
        if (t.family_id === params[0] && !t.revoked_at) t.revoked_at = new Date();
      return { rows: [] };
    }
    if (text.includes('WHERE user_id = $1 AND revoked_at IS NULL')) {
      for (const t of tokens)
        if (t.user_id === params[0] && !t.revoked_at) t.revoked_at = new Date();
      return { rows: [] };
    }
    if (text.includes('SET revoked_at = now(), replaced_by = $2 WHERE id = $1')) {
      const t = tokens.find((x) => x.id === params[0]);
      if (t) {
        t.revoked_at = new Date();
        t.replaced_by = params[1] as string;
      }
      return { rows: [] };
    }
    throw new Error(`unexpected query: ${text}`);
  };

  const query = vi.fn(async (text: string, params: unknown[] = []) => handle(text, params));

  const connect = vi.fn(async () => {
    let unlock: (() => void) | undefined;
    const client = {
      query: vi.fn(async (text: string, params: unknown[] = []) => {
        if (text === 'BEGIN') {
          const previous = lockTail;
          let release!: () => void;
          lockTail = new Promise<void>((resolve) => (release = resolve));
          await previous;
          unlock = release;
          return { rows: [] };
        }
        if (text === 'COMMIT' || text === 'ROLLBACK') {
          unlock?.();
          unlock = undefined;
          return { rows: [] };
        }
        return handle(text, params);
      }),
      release: vi.fn(() => {
        unlock?.();
        unlock = undefined;
      }),
    };
    return client;
  });

  return { users, tokens, query, connect, end: vi.fn() };
}

export const fakeRedis = () => ({
  ping: vi.fn().mockResolvedValue('PONG'),
  quit: vi.fn().mockResolvedValue('OK'),
  disconnect: vi.fn(),
});
