import type { FastifyPluginAsync } from 'fastify';

const CHECK_TIMEOUT_MS = 2000;

type CheckResult = 'up' | 'down';

async function check(
  name: string,
  run: () => Promise<unknown>,
  log: (msg: string) => void,
): Promise<CheckResult> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      run(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS);
      }),
    ]);
    return 'up';
  } catch {
    log(`health check failed: ${name}`);
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}

const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/health', async (request, reply) => {
    const warn = (msg: string) => request.log.warn(msg);
    const [postgres, redis] = await Promise.all([
      check('postgres', () => app.db.query('SELECT 1'), warn),
      check('redis', () => app.redis.ping(), warn),
    ]);
    const ok = postgres === 'up' && redis === 'up';
    return reply.code(ok ? 200 : 503).send({
      status: ok ? 'ok' : 'unavailable',
      checks: { postgres, redis },
    });
  });
};

export default healthRoutes;
