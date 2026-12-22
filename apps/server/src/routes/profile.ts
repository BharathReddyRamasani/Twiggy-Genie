import type { FastifyInstance } from 'fastify';
import { UpdateProfileInputSchema } from '@twiggy/contracts';
import type { CommerceService } from '@twiggy/domain';
import type { AuthService } from '../auth.js';

export function registerProfileRoutes(
  app: FastifyInstance,
  commerce: CommerceService,
  authService: AuthService
): void {
  app.get('/api/profile', async (req) => {
    const auth = await authService.verifyRequest(req);
    return commerce.getProfile(auth);
  });

  app.put('/api/profile', async (req) => {
    const auth = await authService.verifyRequest(req);
    const input = UpdateProfileInputSchema.parse(req.body);
    return commerce.updateProfile(auth, input);
  });
}
