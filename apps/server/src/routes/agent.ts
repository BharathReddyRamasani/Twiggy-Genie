import type { FastifyInstance } from 'fastify';
import { AgentChatRequestSchema } from '@twiggy/contracts';
import { isDomainError, type CommerceRepository } from '@twiggy/domain';
import type { GenieOrchestrator } from '../agent/orchestrator.js';
import type { AuthService } from '../auth.js';
import { buildSseCorsHeaders } from '../lib/sseCors.js';

export function registerAgentRoutes(
  app: FastifyInstance,
  repo: CommerceRepository,
  orchestrator: GenieOrchestrator,
  authService: AuthService,
  llmConfigured: () => boolean,
  corsConfig?: { allowedOrigins: string[]; nodeEnv: 'development' | 'test' | 'production' }
): void {
  app.get('/api/agent/status', async () => ({
    configured: llmConfigured(),
  }));

  app.get('/api/agent/conversations', async (req) => {
    const auth = await authService.verifyRequest(req);
    return repo.listConversations(auth.userId);
  });

  app.post('/api/agent/conversations', async (req, reply) => {
    const auth = await authService.verifyRequest(req);
    const body = (req.body ?? {}) as { title?: string };
    const conv = await repo.createConversation(auth.userId, body.title?.slice(0, 80) || 'New conversation');
    return reply.code(201).send(conv);
  });

  app.get('/api/agent/conversations/:id', async (req, reply) => {
    const auth = await authService.verifyRequest(req);
    const { id } = req.params as { id: string };
    const conv = await repo.getConversation(auth.userId, id);
    if (!conv) {
      return reply.code(404).send({ error: { code: 'CONVERSATION_NOT_FOUND', message: 'Conversation not found.' } });
    }
    const messages = await repo.listMessages(auth.userId, id);
    const toolEvents = await repo.listToolEvents(auth.userId, id);
    // Strip raw confirmation token before returning to browser
    const { pending_confirmation_id: _omitted, ...safeConv } = conv;
    return { conversation: safeConv, messages, tool_events: toolEvents };
  });

  app.post('/api/agent/chat', async (req, reply) => {
    const auth = await authService.verifyRequest(req);
    const input = AgentChatRequestSchema.parse(req.body);
    const wantsStream =
      typeof req.headers.accept === 'string' && req.headers.accept.includes('text/event-stream');

    if (!wantsStream) {
      const result = await orchestrator.runTurn(auth, {
        conversationId: input.conversation_id,
        message: input.message,
      });
      return result;
    }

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

    const writeEvent = (event: string, data: unknown) => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const result = await orchestrator.runTurn(
        auth,
        { conversationId: input.conversation_id, message: input.message },
        {
          onState: (state) => writeEvent('state', { state }),
          onToolTrace: (trace) => writeEvent('tool_trace', trace),
          onPreview: (preview) => writeEvent('preview', preview),
          onCards: (cards) => writeEvent('cards', { cards }),
          onToken: (delta) => writeEvent('token', { delta }),
        }
      );
      writeEvent('done', {
        conversation_id: result.conversationId,
        agent_state: result.agentState,
        reply: result.reply,
        tool_traces: result.toolTraces,
        preview: result.preview,
        cards: result.cards,
        usage: result.usage,
      });
    } catch (err) {
      const code = isDomainError(err) ? err.code : 'AGENT_ERROR';
      const message = isDomainError(err) ? err.message : 'Genie encountered an unexpected error.';
      writeEvent('error', { code, message });
    } finally {
      reply.raw.end();
    }
  });
}
