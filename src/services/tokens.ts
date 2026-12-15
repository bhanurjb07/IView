import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { withTransaction, type Db } from '../plugins/db.js';

export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface IssuedRefreshToken {
  refreshToken: string;
  refreshExpiresIn: number;
}

export interface RotatedRefreshToken extends IssuedRefreshToken {
  userId: string;
}

// 32 random bytes (256 bits), base64url encoded.
function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Only this hash is stored or compared. High-entropy random tokens do not need a slow hash. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

interface Queryable {
  query: Db['query'];
}

async function insertToken(
  q: Queryable,
  userId: string,
  familyId: string,
): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000);
  const result = await q.query<{ id: string }>(
    'INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at) VALUES ($1, $2, $3, $4) RETURNING id',
    [userId, familyId, hashToken(token), expiresAt],
  );
  const row = result.rows[0];
  if (!row) throw new Error('insert returned no row');
  return { id: row.id, token };
}

interface LockedToken {
  id: string;
  user_id: string;
  family_id: string;
  revoked_at: Date | null;
  expired: boolean;
}

export function createTokenService(db: Db) {
  return {
    /** Called on login: starts a new family with its first token. */
    async startFamily(userId: string): Promise<IssuedRefreshToken> {
      const { token } = await insertToken(db, userId, randomUUID());
      return { refreshToken: token, refreshExpiresIn: REFRESH_TOKEN_TTL_SECONDS };
    },

    /**
     * Exchanges a refresh token for a new one in the same family. Returns null for unknown,
     * expired or revoked tokens (callers must not say which). Presenting a token that was already
     * rotated or revoked revokes its whole family.
     *
     * The row is locked with FOR UPDATE, so of two parallel requests with the same token the
     * second waits, then sees the token as revoked.
     */
    async rotate(rawToken: string): Promise<RotatedRefreshToken | null> {
      return withTransaction(db, async (tx) => {
        const found = await tx.query<LockedToken>(
          'SELECT id, user_id, family_id, revoked_at, expires_at <= now() AS expired FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE',
          [hashToken(rawToken)],
        );
        const current = found.rows[0];
        if (!current) return null;

        if (current.revoked_at) {
          // Reuse of a rotated or revoked token: assume theft and kill the whole family.
          await tx.query(
            'UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL',
            [current.family_id],
          );
          return null;
        }
        if (current.expired) return null;

        const next = await insertToken(tx, current.user_id, current.family_id);
        await tx.query(
          'UPDATE refresh_tokens SET revoked_at = now(), replaced_by = $2 WHERE id = $1',
          [current.id, next.id],
        );
        return {
          userId: current.user_id,
          refreshToken: next.token,
          refreshExpiresIn: REFRESH_TOKEN_TTL_SECONDS,
        };
      });
    },

    /** Revokes the whole family of the given token. Does nothing for an unknown token. */
    async revokeFamily(rawToken: string): Promise<void> {
      await db.query(
        'UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = $1) AND revoked_at IS NULL',
        [hashToken(rawToken)],
      );
    },

    async revokeAllForUser(userId: string): Promise<void> {
      await db.query(
        'UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
        [userId],
      );
    },
  };
}

export type TokenService = ReturnType<typeof createTokenService>;
