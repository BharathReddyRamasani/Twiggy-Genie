import type { FastifyInstance } from 'fastify';
import { AddToCartInputSchema, UpdateCartItemInputSchema } from '@twiggy/contracts';
import { DomainError, type CommerceService } from '@twiggy/domain';
import type { AuthService } from '../auth.js';

export function registerCartRoutes(
  app: FastifyInstance,
  commerce: CommerceService,
  authService: AuthService
): void {
  app.get('/api/cart', async (req) => {
    const auth = await authService.verifyRequest(req);
    return commerce.viewCart(auth);
  });

  app.get('/api/cart/saved', async (req) => {
    const auth = await authService.verifyRequest(req);
    return commerce.listSavedCarts(auth);
  });

  app.post('/api/cart/switch', async (req) => {
    const auth = await authService.verifyRequest(req);
    const body = (req.body ?? {}) as { restaurant_id?: string };
    if (!body.restaurant_id || typeof body.restaurant_id !== 'string' || !body.restaurant_id.trim()) {
      throw new DomainError('VALIDATION_ERROR', 'restaurant_id is required.', 400);
    }
    return commerce.switchCartRestaurant(auth, body.restaurant_id.trim());
  });

  app.post('/api/cart/items', async (req) => {
    const auth = await authService.verifyRequest(req);
    const input = AddToCartInputSchema.parse(req.body);
    return commerce.addToCart(auth, input);
  });

  app.patch('/api/cart/items/:itemId', async (req) => {
    const auth = await authService.verifyRequest(req);
    const { itemId } = req.params as { itemId: string };
    const input = UpdateCartItemInputSchema.parse(req.body);
    return commerce.updateCartItem(auth, itemId, input.quantity, input.notes);
  });

  app.delete('/api/cart/items/:itemId', async (req) => {
    const auth = await authService.verifyRequest(req);
    const { itemId } = req.params as { itemId: string };
    return commerce.removeCartItem(auth, itemId);
  });

  app.delete('/api/cart/groups/:restaurantId', async (req) => {
    const auth = await authService.verifyRequest(req);
    const { restaurantId } = req.params as { restaurantId: string };
    if (!restaurantId || !restaurantId.trim()) {
      throw new DomainError('VALIDATION_ERROR', 'restaurantId is required.', 400);
    }
    return commerce.clearRestaurantCart(auth, restaurantId.trim());
  });

  app.delete('/api/cart', async (req) => {
    const auth = await authService.verifyRequest(req);
    return commerce.clearCart(auth);
  });
}
