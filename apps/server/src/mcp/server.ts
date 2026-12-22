import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { McpServer } from '@modelcontextprotocol/server';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import {
  AddToCartInputSchema,
  CancelOrderInputSchema,
  GetMenuInputSchema,
  PlaceOrderInputSchema,
  PreviewOrderInputSchema,
  SearchRestaurantsInputSchema,
  TrackOrderInputSchema,
  ViewCartInputSchema,
} from '@twiggy/contracts';
import { type AuthContext, type CommerceService, isDomainError } from '@twiggy/domain';
import type { AuthService } from '../auth.js';

function okResult(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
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
        'Add a dish (by dish_id, e.g. D0001) to the authenticated user cart after server-side diet, allergen, availability, open-restaurant (is_open AND Asia/Kolkata hours), single-restaurant, and optional budget validation.',
      inputSchema: AddToCartInputSchema,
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
        'View the authenticated user active cart including cart version, restaurant, items, server-calculated totals, ETA, and safety summary.',
      inputSchema: ViewCartInputSchema,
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
        'Validate the active cart (rechecking open hours in Asia/Kolkata, availability, prices, diet, and allergens) and create a short-lived persisted order preview returning confirmation_id. Does NOT place the order. Totals above ₹2,000 require a second explicit high-value acknowledgement.',
      inputSchema: PreviewOrderInputSchema,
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
        'Place an order atomically using a valid, unexpired, unconsumed confirmation_id from preview_order. For orders above ₹2,000, high_value_acknowledged must be true after a second explicit user acknowledgement; otherwise HIGH_VALUE_ACK_REQUIRED is returned without consuming confirmation_id.',
      inputSchema: PlaceOrderInputSchema,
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
        'Track an order belonging to the authenticated user, advancing any due simulated lifecycle transition (PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED).',
      inputSchema: TrackOrderInputSchema,
    },
    async (args) => {
      try {
        return okResult(await commerce.trackOrder(auth, args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'cancel_order',
    {
      description:
        'Cancel an eligible order belonging to the authenticated user (allowed only in PLACED or ACCEPTED states before preparation starts).',
      inputSchema: CancelOrderInputSchema,
    },
    async (args) => {
      try {
        return okResult(await commerce.cancelOrder(auth, args));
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
