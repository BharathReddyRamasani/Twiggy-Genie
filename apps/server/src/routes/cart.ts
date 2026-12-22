import type { FastifyInstance } from 'fastify';
import { AddToCartInputSchema, UpdateCartItemInputSchema } from '@twiggy/contracts';
import type { CommerceService } from '@twiggy/domain';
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

  app.delete('/api/cart', async (req) => {
    const auth = await authService.verifyRequest(req);
    return commerce.clearCart(auth);
  });
}
