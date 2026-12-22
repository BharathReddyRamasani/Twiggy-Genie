import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import { PgCommerceRepository, SupabaseCommerceRepository } from '@twiggy/database';
import { CommerceService, isDomainError, type Clock, type CommerceRepository } from '@twiggy/domain';
import { GeminiLlmAdapter, type LlmAdapter } from './agent/llmAdapter.js';
import { GenieOrchestrator } from './agent/orchestrator.js';
import { AuthService } from './auth.js';
import type { AppConfig } from './config.js';
import { OrderEventBus } from './events/orderEvents.js';
import { registerMcpRoutes } from './mcp/server.js';
import { registerAgentRoutes } from './routes/agent.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCartRoutes } from './routes/cart.js';
import { registerCatalogRoutes } from './routes/catalog.js';
import { registerEvalRoutes } from './routes/eval.js';
import { registerOrderRoutes } from './routes/orders.js';
import { registerPreferenceRoutes } from './routes/preferences.js';
import { registerProfileRoutes } from './routes/profile.js';
import { OrderSimulator } from './simulator.js';

export interface BuiltServer {
  app: FastifyInstance;
  repo: CommerceRepository;
  commerce: CommerceService;
  authService: AuthService;
  simulator: OrderSimulator;
  close: () => Promise<void>;
}

export async function buildServer(
  config: AppConfig,
  overrides?: { repo?: CommerceRepository; llm?: LlmAdapter; clock?: Clock; authService?: AuthService }
): Promise<BuiltServer> {
  const app = Fastify({
    logger: {
      level: config.env.LOG_LEVEL,
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          '*.password',
          '*.token',
          '*.confirmation_id',
        ],
        censor: '[REDACTED]',
      },
    },
    genReqId: (req) => {
      const existing = req.headers['x-request-id'];
      return typeof existing === 'string' && existing.trim() ? existing.trim() : randomUUID();
    },
    trustProxy: true,
  });

  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (config.allowedOrigins.includes(origin) || config.env.NODE_ENV !== 'production') {
        return cb(null, true);
      }
      cb(new Error('Origin not allowed by CORS'), false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Mcp-Session-Id',
      'Accept',
      'x-request-id',
    ],
    exposedHeaders: ['Mcp-Session-Id', 'x-request-id'],
    credentials: true,
  });

  await app.register(rateLimit, {
    global: true,
    max: 180,
    timeWindow: '1 minute',
  });

  // Accept empty JSON bodies gracefully (e.g. external DELETE requests sending Content-Type: application/json)
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const raw = typeof body === 'string' ? body.trim() : '';
    if (!raw) return done(null, undefined);
    try {
      done(null, JSON.parse(raw));
    } catch (err) {
      const parseErr = err as Error & { statusCode?: number };
      parseErr.statusCode = 400;
      done(parseErr, undefined);
    }
  });

  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });

  app.setErrorHandler((err, req, reply) => {
    if (isDomainError(err)) {
      return reply.code(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
          details: err.details,
          request_id: req.id,
        },
      });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed.',
          details: { issues: err.issues },
          request_id: req.id,
        },
      });
    }
    const fastifyErr = err as { statusCode?: number; code?: string; message?: string };
    if (typeof fastifyErr.statusCode === 'number' && fastifyErr.statusCode >= 400 && fastifyErr.statusCode < 500) {
      return reply.code(fastifyErr.statusCode).send({
        error: {
          code: fastifyErr.code ?? `HTTP_${fastifyErr.statusCode}`,
          message: fastifyErr.message ?? 'Invalid request.',
          request_id: req.id,
        },
      });
    }
    req.log.error({ err, reqId: req.id }, 'Unhandled server error');
    return reply.code(500).send({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred.',
        request_id: req.id,
      },
    });
  });

  const repo: CommerceRepository =
    overrides?.repo ??
    (config.dbMode === 'postgres'
      ? new PgCommerceRepository(config.env.DATABASE_URL!)
      : new SupabaseCommerceRepository(
          config.env.SUPABASE_URL!,
          config.env.SUPABASE_SERVICE_ROLE_KEY!
        ));

  const activeClock = overrides?.clock ?? config.commerceConfig.clock;
  const commerce = new CommerceService(repo, {
    ...config.commerceConfig,
    clock: activeClock,
  });
  const authService = overrides?.authService ?? new AuthService(config, repo);
  const llm: LlmAdapter =
    overrides?.llm ?? new GeminiLlmAdapter(config.env.GEMINI_API_KEY, config.env.GEMINI_MODEL);
  const orchestrator = new GenieOrchestrator(
    repo,
    llm,
    config.env.PUBLIC_MCP_URL,
    config.env.AGENT_MAX_TOOL_STEPS,
    config.env.AGENT_TIMEOUT_MS,
    activeClock
  );

  // Health endpoint
  app.get('/health', async () => ({
    status: 'ok',
    service: 'twiggy-genie-server',
    auth_mode: 'supabase',
    db_mode: config.dbMode,
    llm_configured: llm.isConfigured(),
    mcp_endpoint: '/mcp',
    timestamp: new Date().toISOString(),
  }));

  const eventBus = new OrderEventBus();

  const corsConfig = {
    allowedOrigins: config.allowedOrigins,
    nodeEnv: config.env.NODE_ENV,
  };

  // REST routes
  registerAuthRoutes(app, authService);
  registerEvalRoutes(app, authService, config);
  registerProfileRoutes(app, commerce, authService);
  registerPreferenceRoutes(app, repo, authService);
  registerCatalogRoutes(app, commerce, authService);
  registerCartRoutes(app, commerce, authService);
  registerOrderRoutes(app, commerce, authService, eventBus, corsConfig);
  registerAgentRoutes(app, repo, orchestrator, authService, () => llm.isConfigured(), corsConfig);

  // Genuine Remote Streamable HTTP MCP Server at /mcp
  const mcp = registerMcpRoutes(app, commerce, authService, config.allowedOrigins);

  // Durable DB-persisted order lifecycle simulator publishing SSE events post-commit
  const simulator = new OrderSimulator(repo, config.commerceConfig.simulatorIntervalSeconds, app.log, eventBus);
  if (config.env.ORDER_SIMULATOR_ENABLED && config.env.NODE_ENV !== 'test') {
    simulator.start();
  }

  return {
    app,
    repo,
    commerce,
    authService,
    simulator,
    close: async () => {
      simulator.stop();
      await mcp.closeAll();
      await app.close();
      if (repo instanceof PgCommerceRepository) {
        await repo.close();
      }
    },
  };
}
