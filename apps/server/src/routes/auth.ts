import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CITIES, SUPPORTED_DIETS } from '@twiggy/contracts';
import { DomainError } from '@twiggy/domain';
import type { AuthService } from '../auth.js';

const SignupBodySchema = z.object({
  email: z.string().email('Please enter a valid email address.'),
  password: z.string().min(6, 'Password must be at least 6 characters.'),
  full_name: z.string().trim().min(1).max(100).default('Guest User'),
  city: z.enum(CITIES).default('Bengaluru'),
  diet: z.enum(SUPPORTED_DIETS).default('veg'),
  allergens: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  budget: z.number().positive().max(100_000).optional(),
});

export function registerAuthRoutes(app: FastifyInstance, authService: AuthService): void {
  app.post(
    '/api/auth/signup',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
          errorResponseBuilder: () =>
            new DomainError(
              'RATE_LIMITED',
              'Too many signup attempts. Please wait a minute and try again.',
              429
            ),
        },
      },
    },
    async (req, reply) => {
      const input = SignupBodySchema.parse(req.body);
      const result = await authService.createAccountAndToken(input);
      if (result.emailConfirmationRequired) {
        return reply.code(202).send({
          email_confirmation_required: true,
          message: 'Account created. Please check your email to confirm before signing in.',
          profile: result.profile,
        });
      }
      return reply.code(201).send({
        token: result.token,
        profile: result.profile,
      });
    }
  );
}
