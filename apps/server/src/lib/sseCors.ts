import type { FastifyRequest } from 'fastify';

/**
 * Fastify's reply.hijack() + reply.raw.writeHead() bypasses @fastify/cors onSend hooks.
 * Apply the exact same origin allowlist explicitly to hijacked SSE responses.
 */
export function buildSseCorsHeaders(
  req: FastifyRequest,
  allowedOrigins: string[],
  nodeEnv: 'development' | 'test' | 'production'
): Record<string, string> {
  const origin = req.headers.origin;
  if (!origin || typeof origin !== 'string') return {};
  if (!allowedOrigins.includes(origin) && nodeEnv === 'production') {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Expose-Headers': 'x-request-id',
    Vary: 'Origin',
  };
}
