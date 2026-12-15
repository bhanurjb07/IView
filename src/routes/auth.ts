import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { ACCESS_TOKEN_TTL_SECONDS } from '../plugins/jwt.js';
import { createAuthService, EmailTakenError } from '../services/auth.js';
import { createTokenService, type IssuedRefreshToken } from '../services/tokens.js';

const email = z.string().trim().toLowerCase().max(254);

const signupSchema = z.object({
  email: email.pipe(z.email()),
  password: z.string().min(8).max(128),
});

// Login does not check the email format or password length rules: bad credentials are always 401.
const loginSchema = z.object({
  email: email.min(1),
  password: z.string().min(1).max(128),
});

const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1).max(512),
});

const rateLimit = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute' } });

const authRoutes: FastifyPluginAsync = async (app) => {
  const auth = createAuthService(app.db);
  const tokens = createTokenService(app.db);

  const tokenResponse = (userId: string, refresh: IssuedRefreshToken) => ({
    accessToken: app.jwt.sign({ sub: userId }),
    tokenType: 'Bearer',
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    ...refresh,
  });

  app.post('/signup', { config: rateLimit(5) }, async (request, reply) => {
    const body = signupSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send(invalidRequest(body.error));
    try {
      const user = await auth.signup(body.data.email, body.data.password);
      return reply.code(201).send(user);
    } catch (err) {
      if (err instanceof EmailTakenError) {
        return reply.code(409).send({ error: 'Email already registered' });
      }
      throw err;
    }
  });

  app.post('/login', { config: rateLimit(10) }, async (request, reply) => {
    const body = loginSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send(invalidRequest(body.error));
    const user = await auth.authenticate(body.data.email, body.data.password);
    if (!user) return reply.code(401).send({ error: 'Invalid email or password' });
    return tokenResponse(user.id, await tokens.startFamily(user.id));
  });

  app.post('/refresh', { config: rateLimit(10) }, async (request, reply) => {
    const body = refreshTokenSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send(invalidRequest(body.error));
    const rotated = await tokens.rotate(body.data.refreshToken);
    // Unknown, expired and revoked tokens all get this same response.
    if (!rotated) return reply.code(401).send({ error: 'Invalid refresh token' });
    return tokenResponse(rotated.userId, rotated);
  });

  // Always 204, so the response never reveals whether the token existed.
  app.post('/logout', async (request, reply) => {
    const body = refreshTokenSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send(invalidRequest(body.error));
    await tokens.revokeFamily(body.data.refreshToken);
    return reply.code(204).send();
  });

  app.post('/logout-all', { preHandler: app.authenticate }, async (request, reply) => {
    await tokens.revokeAllForUser(request.user.sub);
    return reply.code(204).send();
  });

  app.get('/me', { preHandler: app.authenticate }, async (request, reply) => {
    const user = await auth.getUser(request.user.sub);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    return user;
  });
};

// Only field names and rule messages are returned, never the submitted values.
function invalidRequest(error: z.ZodError) {
  return {
    error: 'Invalid request',
    details: error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
  };
}

export default authRoutes;
