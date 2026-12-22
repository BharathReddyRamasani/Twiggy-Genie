import type { FastifyInstance } from 'fastify';
import { EvalTokenRequestSchema } from '@twiggy/contracts';
import { DomainError } from '@twiggy/domain';
import type { AuthService } from '../auth.js';
import type { AppConfig } from '../config.js';

/**
 * Exact challenge contract: POST /api/eval/token
 * Uses Supabase Auth exclusively; no EVAL_TOKEN_SECRET required.
 * Protected by configurable per-client rate limiting (EVAL_TOKEN_RATE_LIMIT_PER_MIN, default 120).
 */
export function registerEvalRoutes(
  app: FastifyInstance,
  authService: AuthService,
  config: AppConfig
): void {
  app.post(
    '/api/eval/token',
    {
      config: {
        rateLimit: {
          max: config.env.EVAL_TOKEN_RATE_LIMIT_PER_MIN,
          timeWindow: '1 minute',
          keyGenerator: (req) => {
            const xff = req.headers['x-forwarded-for'];
            if (typeof xff === 'string' && xff.trim()) {
              return xff.split(',')[0]!.trim();
            }
            return req.ip;
          },
          errorResponseBuilder: (_req, context) =>
            new DomainError(
              'RATE_LIMITED',
              `Too many requests to /api/eval/token. Limit is ${context.max} per minute. Retry in ${Math.ceil(context.ttl / 1000)}s.`,
              429
            ),
        },
      },
    },
    async (req, reply) => {
      const parsed = EvalTokenRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid eval token request payload.',
            details: { issues: parsed.error.issues },
          },
        });
      }

      const { token } = await authService.createEvalUserAndToken(parsed.data);
      // Exact challenge response format: { "token": "SUPABASE_ACCESS_TOKEN" }
      return reply.code(200).send({ token });
    }
  );
}
