import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  AuthorizeCheckoutBudgetInputSchema,
  CancelOrderInputSchema,
  PlaceOrderInputSchema,
  PreviewOrderInputSchema,
} from '@twiggy/contracts';
import type { CommerceService } from '@twiggy/domain';
import type { AuthService } from '../auth.js';
import type { OrderEventBus } from '../events/orderEvents.js';
import { buildSseCorsHeaders } from '../lib/sseCors.js';

const TERMINAL_STATUSES = new Set(['DELIVERED', 'CANCELLED']);

export function registerOrderRoutes(
  app: FastifyInstance,
  commerce: CommerceService,
  authService: AuthService,
  eventBus?: OrderEventBus,
  corsConfig?: { allowedOrigins: string[]; nodeEnv: 'development' | 'test' | 'production' }
): void {
  app.post('/api/orders/preview', async (req) => {
    const auth = await authService.verifyRequest(req);
    const input = PreviewOrderInputSchema.parse(req.body ?? {});
    return commerce.previewOrder(auth, input);
  });

  // Trusted authenticated one-time checkout budget authorization (never exposed as an MCP tool)
  app.post('/api/checkout/budget-authorizations', async (req, reply) => {
    const auth = await authService.verifyRequest(req);
    const input = AuthorizeCheckoutBudgetInputSchema.parse(req.body);
    const authorization = await commerce.authorizeCheckoutBudget(auth, input, 'rest_ui');
    return reply.code(201).send(authorization);
  });

  app.delete('/api/checkout/budget-authorizations', async (req) => {
    const auth = await authService.verifyRequest(req);
    await commerce.revokePendingBudgetAuthorizations(auth);
    return { revoked: true };
  });

  // Single unified authorization path for normal, multi-restaurant, AND >₹2,000 high-value checkouts
  app.post('/api/orders', async (req, reply) => {
    const auth = await authService.verifyRequest(req);
    const input = PlaceOrderInputSchema.parse(req.body);
    const result = await commerce.placeOrder(auth, input);
    if ('is_group' in result) {
      for (const child of result.orders) {
        eventBus?.publishStatusUpdate({
          eventId: randomUUID(),
          orderId: child.id,
          status: child.status,
          updatedAt: child.updated_at,
          reason: 'Order placed under combined multi-restaurant checkout.',
        });
      }
    } else {
      eventBus?.publishStatusUpdate({
        eventId: randomUUID(),
        orderId: result.id,
        status: result.status,
        updatedAt: result.updated_at,
        reason: 'Order placed after explicit user confirmation.',
      });
    }
    return reply.code(201).send(result);
  });

  app.get('/api/orders', async (req) => {
    const auth = await authService.verifyRequest(req);
    return commerce.listOrders(auth);
  });

  app.get('/api/order-groups', async (req) => {
    const auth = await authService.verifyRequest(req);
    return commerce.listOrderGroups(auth);
  });

  app.get('/api/order-groups/:id', async (req) => {
    const auth = await authService.verifyRequest(req);
    const { id } = req.params as { id: string };
    return commerce.trackOrderGroup(auth, id);
  });

  app.post('/api/order-groups/:id/cancel', async (req) => {
    const auth = await authService.verifyRequest(req);
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Record<string, unknown>;
    const reason = typeof body.reason === 'string' ? body.reason : 'Cancelled by user.';
    const cancelled = await commerce.cancelOrderGroup(auth, id, reason);
    for (const child of cancelled.orders) {
      eventBus?.publishStatusUpdate({
        eventId: randomUUID(),
        orderId: child.id,
        status: child.status,
        updatedAt: child.updated_at,
        reason: child.cancellation_reason ?? 'Cancelled by user.',
      });
    }
    return cancelled;
  });

  app.get('/api/orders/:id', async (req) => {
    const auth = await authService.verifyRequest(req);
    const { id } = req.params as { id: string };
    return commerce.trackOrderOrGroup(auth, { order_id: id });
  });

  // Authenticated SSE real-time order tracking stream (Feature 2)
  app.get('/api/orders/:id/events', async (req, reply) => {
    const auth = await authService.verifyRequest(req);
    const { id } = req.params as { id: string };
    // Authoritative ownership & existence check via GuardrailPolicyEngine
    const current = await commerce.trackOrder(auth, { order_id: id });

    reply.hijack();
    const corsHeaders = corsConfig
      ? buildSseCorsHeaders(req, corsConfig.allowedOrigins, corsConfig.nodeEnv)
      : {};
    reply.raw.writeHead(200, {
      ...corsHeaders,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const writeEvent = (eventName: string, data: unknown, eventId?: string) => {
      if (reply.raw.writableEnded) return;
      if (eventId) reply.raw.write(`id: ${eventId}\n`);
      reply.raw.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Send initial authoritative snapshot
    writeEvent(
      'order.status.updated',
      {
        orderId: current.id,
        status: current.status,
        updatedAt: current.updated_at,
        etaMinutes: current.eta_minutes,
        etaIsApproximate: current.eta_is_approximate,
        cancellable: current.cancellable,
      },
      `snapshot-${current.updated_at}`
    );

    if (TERMINAL_STATUSES.has(current.status)) {
      reply.raw.end();
      return;
    }

    const unsubscribe = eventBus?.subscribe(current.id, (payload) => {
      writeEvent(
        'order.status.updated',
        {
          orderId: payload.orderId,
          status: payload.status,
          updatedAt: payload.updatedAt,
          reason: payload.reason,
        },
        payload.eventId
      );
      if (TERMINAL_STATUSES.has(payload.status)) {
        cleanup();
        reply.raw.end();
      }
    });

    // Heartbeat every 15s + clean timeout after 10 min to prevent resource leaks
    const heartbeat = setInterval(() => {
      if (!reply.raw.writableEnded) {
        reply.raw.write(': heartbeat\n\n');
      }
    }, 15_000);
    heartbeat.unref();

    const maxLifetime = setTimeout(() => {
      cleanup();
      if (!reply.raw.writableEnded) reply.raw.end();
    }, 10 * 60_000);
    maxLifetime.unref();

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      clearTimeout(maxLifetime);
      unsubscribe?.();
    };

    req.raw.on('close', cleanup);
    reply.raw.on('close', cleanup);
  });

  app.post('/api/orders/:id/cancel', async (req) => {
    const auth = await authService.verifyRequest(req);
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Record<string, unknown>;
    const input = CancelOrderInputSchema.parse({
      order_id: id,
      reason: typeof body.reason === 'string' ? body.reason : undefined,
    });
    const cancelled = await commerce.cancelOrderOrGroup(auth, input);
    if ('is_group' in cancelled) {
      for (const child of cancelled.orders) {
        eventBus?.publishStatusUpdate({
          eventId: randomUUID(),
          orderId: child.id,
          status: child.status,
          updatedAt: child.updated_at,
          reason: child.cancellation_reason ?? 'Cancelled by user.',
        });
      }
    } else {
      eventBus?.publishStatusUpdate({
        eventId: randomUUID(),
        orderId: cancelled.id,
        status: cancelled.status,
        updatedAt: cancelled.updated_at,
        reason: cancelled.cancellation_reason ?? 'Cancelled by user.',
      });
    }
    return cancelled;
  });
}
