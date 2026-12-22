import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { GetMenuInputSchema, SearchRestaurantsInputSchema } from '@twiggy/contracts';
import type { CommerceService } from '@twiggy/domain';
import type { AuthService } from '../auth.js';

const SearchQuerySchema = z.object({
  city: z.string().optional(),
  cuisine: z.string().optional(),
  query: z.string().optional(),
  max_price: z.coerce.number().positive().optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  max_delivery_eta_minutes: z.coerce.number().int().positive().optional(),
  min_spice_level: z.coerce.number().int().min(0).max(5).optional(),
  max_spice_level: z.coerce.number().int().min(0).max(5).optional(),
  include_closed: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? true : v === 'true' || v === '1')),
  limit: z.coerce.number().int().min(1).max(30).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export function registerCatalogRoutes(
  app: FastifyInstance,
  commerce: CommerceService,
  authService: AuthService
): void {
  app.get('/api/restaurants', async (req) => {
    const auth = await authService.verifyRequest(req);
    const q = SearchQuerySchema.parse(req.query);
    const input = SearchRestaurantsInputSchema.parse(q);
    return commerce.searchRestaurants(auth, input);
  });

  app.get('/api/restaurants/:id', async (req) => {
    const auth = await authService.verifyRequest(req);
    const { id } = req.params as { id: string };
    return commerce.getRestaurantDetail(auth, id);
  });

  app.get('/api/restaurants/:id/menu', async (req) => {
    const auth = await authService.verifyRequest(req);
    const { id } = req.params as { id: string };
    const q = (req.query ?? {}) as Record<string, unknown>;
    const input = GetMenuInputSchema.parse({
      restaurant_id: id,
      query: typeof q.query === 'string' ? q.query : undefined,
      include_ineligible: q.include_ineligible === 'true' || q.include_ineligible === '1',
      limit: q.limit ? Number(q.limit) : undefined,
      offset: q.offset ? Number(q.offset) : undefined,
    });
    return commerce.getMenu(auth, input);
  });
}
