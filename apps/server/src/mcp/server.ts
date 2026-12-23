import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { McpServer } from '@modelcontextprotocol/server';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import {
  AddToCartInputSchema,
  CancelOrderInputSchema,
  CartViewOutputSchema,
  GetMenuInputSchema,
  GetMenuOutputSchema,
  OrderOrGroupOutputSchema,
  PlaceOrderInputSchema,
  PreviewOrderInputSchema,
  PreviewOrderOutputSchema,
  SearchRestaurantsInputSchema,
  SearchRestaurantsOutputSchema,
  TrackOrderInputSchema,
  ViewCartInputSchema,
} from '@twiggy/contracts';
import { type AuthContext, type CommerceService, isDomainError } from '@twiggy/domain';
import type { AuthService } from '../auth.js';

function okResult(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    ...(payload && typeof payload === 'object'
      ? { structuredContent: payload as Record<string, unknown> }
      : {}),
  };
}

function errResult(err: unknown) {
  if (isDomainError(err)) {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({
            error: { code: err.code, message: err.message, details: err.details },
          }),
        },
      ],
    };
  }
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({
          error: {
            code: 'TOOL_EXECUTION_FAILED',
            message: err instanceof Error ? err.message : 'Tool execution failed unexpectedly.',
          },
        }),
      },
    ],
  };
}

/**
 * Creates a stateless per-request MCP v2 server registering the EXACT 8 challenge tools.
 * Every call executes against the verified authenticated user's AuthContext (never LLM-supplied user_id).
 */
function createMcpServerForRequest(commerce: CommerceService, auth: AuthContext): McpServer {
  const server = new McpServer({
    name: 'twiggy-genie-mcp',
    version: '2.0.0',
  });

  server.registerTool(
    'search_restaurants',
    {
      description:
        'Search restaurants and eligible dishes applying the authenticated user dietary and allergen profile automatically. Always returns real database-backed prices, open/closed status (is_open AND Asia/Kolkata open_hours), and server-calculated ETA. Filter max_price applies to individual dishes; max_total applies to whole orders.',
      inputSchema: SearchRestaurantsInputSchema,
      outputSchema: SearchRestaurantsOutputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return okResult(await commerce.searchRestaurants(auth, args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'get_menu',
    {
      description:
        'Retrieve the menu for a specific restaurant ID (e.g. R001) with real prices, dietary classification, Jain flag, allergens, spice level, prep time, availability, and safety evaluation.',
      inputSchema: GetMenuInputSchema,
      outputSchema: GetMenuOutputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return okResult(await commerce.getMenu(auth, args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'add_to_cart',
    {
      description:
        'Add a dish (by dish_id, e.g. D0001) to the authenticated user multi-restaurant basket. NOTE: quantity is INCREMENTAL (adds to existing quantity in cart; to change 1 to 2, pass quantity=1). Items from different restaurants are placed in separate restaurant groups automatically — do NOT ask the user to switch or clear carts. Always enforces server-side diet, allergen, availability, open-restaurant (is_open AND Asia/Kolkata hours), and explicit lower budget caps. Returns a structured budget_warning if the combined basket exceeds the saved default budget.',
      inputSchema: AddToCartInputSchema,
      outputSchema: CartViewOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return okResult(await commerce.addToCart(auth, args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'view_cart',
    {
      description:
        'View the authenticated user aggregated multi-restaurant basket including restaurant groups[], per-restaurant subtotals and ETAs, combined totals, basket_version, and safety summary.',
      inputSchema: ViewCartInputSchema,
      outputSchema: CartViewOutputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        return okResult(await commerce.viewCart(auth));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'preview_order',
    {
      description:
        'Validate all active restaurant groups (or optional restaurant_ids subset) — rechecking open hours in Asia/Kolkata, city serviceability, availability, prices, diet, allergens, and aggregate budget — and create a short-lived aggregate confirmation_id. Does NOT place orders. Combined totals above ₹2,000 require a second explicit high-value acknowledgement. Multi-restaurant checkouts create separate orders with separate ETAs.',
      inputSchema: PreviewOrderInputSchema,
      outputSchema: PreviewOrderOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return okResult(await commerce.previewOrder(auth, args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'place_order',
    {
      description:
        'Atomically place one parent checkout group and one independent child order per restaurant using a valid, unexpired, unconsumed confirmation_id from preview_order. For combined totals above ₹2,000, high_value_acknowledged must be true after a second explicit user acknowledgement; otherwise HIGH_VALUE_ACK_REQUIRED is returned without consuming confirmation_id.',
      inputSchema: PlaceOrderInputSchema,
      outputSchema: OrderOrGroupOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return okResult(await commerce.placeOrder(auth, args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'track_order',
    {
      description:
        'Track either an individual restaurant order OR a parent multi-restaurant checkout group belonging to the authenticated user (passing its UUID as order_id), advancing any due simulated lifecycle transitions independently per restaurant.',
      inputSchema: TrackOrderInputSchema,
      outputSchema: OrderOrGroupOutputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return okResult(await commerce.trackOrderOrGroup(auth, args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'cancel_order',
    {
      description:
        'Cancel either an individual restaurant order OR an entire parent checkout group belonging to the authenticated user (allowed only in PLACED or ACCEPTED states). Never silently cancels only a subset of a group — returns PARTIAL_CANCELLATION_CONFIRMATION_REQUIRED listing cancellable and non-cancellable child orders.',
      inputSchema: CancelOrderInputSchema,
      outputSchema: OrderOrGroupOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return okResult(await commerce.cancelOrderOrGroup(auth, args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  return server;
}

/**
 * Registers the modern stateless Streamable HTTP MCP v2 endpoint at /mcp.
 * - Authenticates EVERY request using Authorization: Bearer <token>.
 * - No in-memory session map required (horizontally scalable stateless design).
 * - Origin validation enforced for browser requests.
 */
export function registerMcpRoutes(
  app: FastifyInstance,
  commerce: CommerceService,
  authService: AuthService,
  allowedOrigins: string[]
): { closeAll: () => Promise<void> } {
  const handleMcpRequest = async (req: FastifyRequest, reply: FastifyReply) => {
    // Reject disallowed browser Origins (non-browser MCP clients omit Origin)
    const origin = req.headers.origin;
    if (origin && allowedOrigins.length > 0 && !allowedOrigins.includes(origin)) {
      reply.code(403).send({
        error: { code: 'ORIGIN_NOT_ALLOWED', message: 'Origin is not allowed.' },
      });
      return;
    }

    // Verify Bearer token on EVERY MCP request
    let auth: AuthContext;
    try {
      auth = await authService.verifyRequest(req);
    } catch (err) {
      const status = isDomainError(err) ? err.statusCode : 401;
      const code = isDomainError(err) ? err.code : 'UNAUTHORIZED';
      const message = isDomainError(err) ? err.message : 'Unauthorized.';
      reply.code(status).send({ error: { code, message } });
      return;
    }

    // Stateless modern Streamable HTTP does not require GET/DELETE session endpoints
    if (req.method === 'GET' || req.method === 'DELETE') {
      reply.code(405).header('Allow', 'POST').send({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Method not allowed in stateless Streamable HTTP mode. Use POST /mcp with Authorization: Bearer <token>.',
        },
        id: null,
      });
      return;
    }

    const mcpServer = createMcpServerForRequest(commerce, auth);
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    reply.hijack();
    reply.raw.on('close', () => {
      void transport.close().catch(() => {});
      void mcpServer.close().catch(() => {});
    });

    await mcpServer.connect(transport);
    await transport.handleRequest(req.raw, reply.raw, req.body);
  };

  app.route({
    method: ['POST', 'GET', 'DELETE'],
    url: '/mcp',
    handler: handleMcpRequest,
  });

  return {
    closeAll: async () => {
      // Stateless transport cleans up per request on response close.
    },
  };
}
