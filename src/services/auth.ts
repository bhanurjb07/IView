import argon2 from 'argon2';
import type { Db } from '../plugins/db.js';

export interface PublicUser {
  id: string;
  email: string;
}

export class EmailTakenError extends Error {
  constructor() {
    super('Email already registered');
  }
}

const UNIQUE_VIOLATION = '23505';

// Verified against when the email is unknown, so unknown-email and wrong-password logins
// do the same amount of hashing work. Computed once, on first use.
let dummyHash: Promise<string> | undefined;
function getDummyHash(): Promise<string> {
  dummyHash ??= argon2.hash('iview-timing-equalizer', { type: argon2.argon2id });
  return dummyHash;
}

/** Emails must already be trimmed and lowercased by the caller (see the route schemas). */
export function createAuthService(db: Db) {
  return {
    async signup(email: string, password: string): Promise<PublicUser> {
      const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
      try {
        const result = await db.query<PublicUser>(
          'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email',
          [email, passwordHash],
        );
        const user = result.rows[0];
        if (!user) throw new Error('insert returned no row');
        return user;
      } catch (err) {
        if ((err as { code?: string }).code === UNIQUE_VIOLATION) throw new EmailTakenError();
        throw err;
      }
    },

    /** Returns the user when the credentials are valid, otherwise null (never says which part was wrong). */
    async authenticate(email: string, password: string): Promise<PublicUser | null> {
      const result = await db.query<PublicUser & { password_hash: string }>(
        'SELECT id, email, password_hash FROM users WHERE lower(email) = $1',
        [email],
      );
      const row = result.rows[0];
      const valid = await argon2.verify(row?.password_hash ?? (await getDummyHash()), password);
      if (!row || !valid) return null;
      return { id: row.id, email: row.email };
    },

    async getUser(id: string): Promise<PublicUser | null> {
      const result = await db.query<PublicUser>('SELECT id, email FROM users WHERE id = $1', [id]);
      return result.rows[0] ?? null;
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
