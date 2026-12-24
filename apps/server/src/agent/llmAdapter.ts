import { GoogleGenAI, type Content, type FunctionDeclaration } from '@google/genai';
import { DomainError } from '@twiggy/domain';
import type { DiscoveredMcpTool } from './mcpClient.js';

export interface LlmTurnMessage {
  role: 'user' | 'model' | 'tool_response';
  text?: string;
  /** Raw Gemini Content echoed verbatim on subsequent turns (preserves thoughtSignature for Gemini 3.x tool calls!) */
  rawContent?: Content;
  functionCall?: { name: string; args: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface LlmTurnResult {
  text: string;
  rawModelContent?: Content;
  functionCalls: Array<{ name: string; args: Record<string, unknown> }>;
  usage: LlmUsage;
}

export interface LlmAdapter {
  readonly provider: string;
  readonly model: string;
  isConfigured(): boolean;
  runTurn(input: {
    systemInstruction: string;
    messages: LlmTurnMessage[];
    tools: DiscoveredMcpTool[];
    timeoutMs: number;
    abortSignal?: AbortSignal;
    onTextDelta?: (delta: string) => void;
  }): Promise<LlmTurnResult>;
}

function toGeminiContents(messages: LlmTurnMessage[]): Content[] {
  const out: Content[] = [];
  for (const m of messages) {
    if (m.rawContent) {
      out.push(m.rawContent);
      continue;
    }
    if (m.role === 'user') {
      out.push({ role: 'user', parts: [{ text: m.text ?? '' }] });
    } else if (m.role === 'model') {
      const parts: NonNullable<Content['parts']> = [];
      if (m.text) parts.push({ text: m.text });
      if (m.functionCall) {
        parts.push({ functionCall: { name: m.functionCall.name, args: m.functionCall.args } });
      }
      if (parts.length > 0) out.push({ role: 'model', parts });
    } else if (m.role === 'tool_response' && m.functionResponse) {
      out.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: m.functionResponse.name,
              response: m.functionResponse.response,
            },
          },
        ],
      });
    }
  }
  return out;
}

function sanitizeSchemaForGemini(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === '$schema' || k === 'additionalProperties' || k === 'default') continue;
    if (k === 'properties' && v && typeof v === 'object') {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        if (pv && typeof pv === 'object') {
          props[pk] = sanitizeSchemaForGemini(pv as Record<string, unknown>);
        }
      }
      out[k] = props;
    } else if (k === 'items' && v && typeof v === 'object') {
      out[k] = sanitizeSchemaForGemini(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export interface GeminiAdapterOptions {
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  /** Optional injected transport for deterministic retry unit tests */
  generateFn?: (params: {
    model: string;
    contents: Content[];
    config: Record<string, unknown>;
  }) => Promise<{
    candidates?: Array<{ content?: Content }>;
    functionCalls?: Array<{ name?: string; args?: unknown }>;
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  }>;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('Aborted'));
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(signal?.reason ?? new Error('Aborted'));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function extractRetryAfterMs(err: unknown): number | null {
  const obj = err as { status?: number; retryAfterMs?: number; headers?: { get?: (k: string) => string | null } };
  if (typeof obj?.retryAfterMs === 'number' && Number.isFinite(obj.retryAfterMs) && obj.retryAfterMs >= 0) {
    return obj.retryAfterMs;
  }
  const headerVal = obj?.headers?.get?.('retry-after');
  if (headerVal) {
    const secs = Number(headerVal);
    if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
  }
  const msg = err instanceof Error ? err.message : String(err);
  const m = msg.match(/retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)s/i);
  if (m && m[1]) return Math.round(Number(m[1]) * 1000);
  return null;
}

function isRetryableProviderError(err: unknown): boolean {
  if (!err) return false;
  const obj = err as { name?: string; status?: number; code?: string | number };
  if (obj.name === 'AbortError') return false;
  const status = typeof obj.status === 'number' ? obj.status : typeof obj.code === 'number' ? obj.code : null;
  if (status !== null) {
    if ([400, 401, 403, 404, 422].includes(status)) return false;
    if ([429, 502, 503, 504].includes(status)) return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/\b(400|401|403|404|INVALID_ARGUMENT|UNAUTHENTICATED|PERMISSION_DENIED|API_KEY_INVALID|aborted)\b/i.test(msg)) {
    return false;
  }
  return /\b(429|502|503|504|UNAVAILABLE|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|overloaded|high demand|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up)\b/i.test(
    msg
  );
}

function isDailyQuotaExhausted(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (/GenerateRequestsPerDay|PerDay|requests per day/i.test(msg)) return true;
  const retryAfter = extractRetryAfterMs(err);
  return retryAfter !== null && retryAfter > 60_000;
}

function shouldFallbackToNextModel(err: unknown): boolean {
  if (!err) return false;
  const obj = err as { name?: string; status?: number; code?: string | number };
  if (obj.name === 'AbortError') return false;
  const msg = err instanceof Error ? err.message : String(err);
  if (/\b(API_KEY_INVALID|UNAUTHENTICATED|PERMISSION_DENIED)\b/i.test(msg)) return false;
  return (
    isDailyQuotaExhausted(err) ||
    isRetryableProviderError(err) ||
    /\b(404|NOT_FOUND|model.*not found|deprecated|no longer available)\b/i.test(msg)
  );
}

export class GeminiLlmAdapter implements LlmAdapter {
  public readonly provider = 'gemini';
  public model: string;
  private readonly apiKey: string | undefined;
  private readonly candidateModels: string[];
  private readonly modelCooldownUntil = new Map<string, number>();
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly generateFn?: GeminiAdapterOptions['generateFn'];
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(
    apiKey: string | undefined,
    model = 'gemini-3.5-flash-lite',
    options: GeminiAdapterOptions & { fallbackModels?: string[] } = {}
  ) {
    this.apiKey = apiKey?.trim() || undefined;
    this.model = model;
    const rawList = [model, ...(options.fallbackModels ?? ['gemini-2.5-flash-lite', 'gemini-2.5-flash'])];
    this.candidateModels = Array.from(new Set(rawList.map((m) => m.trim()).filter(Boolean)));
    this.maxRetries = Math.min(3, Math.max(0, options.maxRetries ?? 2));
    this.baseBackoffMs = Math.max(50, options.baseBackoffMs ?? 600);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options.maxBackoffMs ?? 8000);
    this.generateFn = options.generateFn;
    this.sleepFn = options.sleepFn ?? defaultSleep;
  }

  public isConfigured(): boolean {
    return Boolean(this.generateFn || (this.apiKey && this.apiKey !== 'your-gemini-api-key'));
  }

  public async runTurn(input: {
    systemInstruction: string;
    messages: LlmTurnMessage[];
    tools: DiscoveredMcpTool[];
    timeoutMs: number;
    abortSignal?: AbortSignal;
    onTextDelta?: (delta: string) => void;
  }): Promise<LlmTurnResult> {
    if (!this.isConfigured()) {
      throw new DomainError(
        'LLM_NOT_CONFIGURED',
        'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in .env to enable Genie AI conversations. Commerce REST API and MCP server remain fully operational.',
        503
      );
    }

    const ai = !this.generateFn ? new GoogleGenAI({ apiKey: this.apiKey! }) : null;
    const functionDeclarations: FunctionDeclaration[] = input.tools.map((t) => ({
      name: t.name,
      description: t.description,
      parametersJsonSchema: sanitizeSchemaForGemini(t.inputSchema as Record<string, unknown>),
    }));

    const deadlineAt = Date.now() + Math.max(500, input.timeoutMs);
    let lastErr: unknown;

    // Prefer models not currently in daily-quota cooldown; still try cooled ones as last resort
    const now = Date.now();
    const activeModels = this.candidateModels.filter((m) => (this.modelCooldownUntil.get(m) ?? 0) <= now);
    const orderedModels = activeModels.length > 0 ? activeModels : this.candidateModels;

    for (let mIdx = 0; mIdx < orderedModels.length; mIdx++) {
      const currentModel = orderedModels[mIdx]!;
      const hasFallback = mIdx < orderedModels.length - 1;
      let shouldAdvanceModel = false;

      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        if (input.abortSignal?.aborted) {
          throw new DomainError('REQUEST_ABORTED', 'Request was cancelled by the client.', 499);
        }
        const remainingMs = deadlineAt - Date.now();
        if (remainingMs <= 50) {
          lastErr = lastErr ?? new Error('LLM request deadline exceeded');
          break;
        }

        const abortController = new AbortController();
        const onOuterAbort = () => abortController.abort(input.abortSignal?.reason);
        input.abortSignal?.addEventListener('abort', onOuterAbort, { once: true });
        const timer = setTimeout(() => abortController.abort(), remainingMs);
        let emittedAnyDelta = false;
        try {
          const params = {
            model: currentModel,
            contents: toGeminiContents(input.messages),
            config: {
              systemInstruction: input.systemInstruction,
              tools: functionDeclarations.length > 0 ? [{ functionDeclarations }] : undefined,
              temperature: 0.2,
              abortSignal: abortController.signal,
            },
          };
          let textParts = '';
          let rawModelContent: Content | undefined;
          let calls: Array<{ name: string; args: Record<string, unknown> }> = [];
          let usageMeta: { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;

          if (!this.generateFn && input.onTextDelta) {
            const stream = await ai!.models.generateContentStream(params);
            const mergedParts: NonNullable<Content['parts']> = [];
            for await (const chunk of stream) {
              if (chunk.usageMetadata) usageMeta = chunk.usageMetadata;
              const chunkParts = chunk.candidates?.[0]?.content?.parts ?? [];
              for (const p of chunkParts) {
                mergedParts.push(p);
                const t = (p as { text?: unknown }).text;
                if (typeof t === 'string' && t.length > 0) {
                  textParts += t;
                  if (!chunk.functionCalls || chunk.functionCalls.length === 0) {
                    emittedAnyDelta = true;
                    input.onTextDelta(t);
                  }
                }
              }
              if (chunk.functionCalls && chunk.functionCalls.length > 0) {
                for (const fc of chunk.functionCalls) {
                  if (fc.name) {
                    calls.push({ name: String(fc.name), args: (fc.args ?? {}) as Record<string, unknown> });
                  }
                }
              }
            }
            if (mergedParts.length > 0) {
              rawModelContent = { role: 'model', parts: mergedParts };
            }
          } else {
            const response = this.generateFn
              ? await this.generateFn(params)
              : await ai!.models.generateContent(params);

            rawModelContent = response.candidates?.[0]?.content;
            const rawParts = rawModelContent?.parts ?? [];
            textParts = rawParts
              .filter((p): p is { text: string } => typeof (p as { text?: unknown }).text === 'string')
              .map((p) => p.text)
              .join('');
            calls = (response.functionCalls ?? [])
              .map((fc) => ({
                name: String(fc.name ?? ''),
                args: (fc.args ?? {}) as Record<string, unknown>,
              }))
              .filter((c) => Boolean(c.name));
            usageMeta = response.usageMetadata;
          }

          this.model = currentModel;
          return {
            text: textParts,
            rawModelContent,
            functionCalls: calls,
            usage: {
              inputTokens: usageMeta?.promptTokenCount,
              outputTokens: usageMeta?.candidatesTokenCount,
            },
          };
        } catch (err) {
          lastErr = err;
          if (input.abortSignal?.aborted) {
            throw new DomainError('REQUEST_ABORTED', 'Request was cancelled by the client.', 499);
          }

          // Daily quota exhausted: put model on cooldown & immediately fall back without wasting retries
          if (isDailyQuotaExhausted(err)) {
            const retryAfterMs = extractRetryAfterMs(err);
            this.modelCooldownUntil.set(currentModel, Date.now() + Math.min(retryAfterMs ?? 30 * 60_000, 60 * 60_000));
            if (hasFallback && !emittedAnyDelta) {
              shouldAdvanceModel = true;
              break;
            }
            break;
          }

          const canRetry = attempt < this.maxRetries && isRetryableProviderError(err) && !emittedAnyDelta;
          if (!canRetry) {
            if (hasFallback && !emittedAnyDelta && shouldFallbackToNextModel(err)) {
              shouldAdvanceModel = true;
            }
            break;
          }

          const retryAfter = extractRetryAfterMs(err);
          const expBackoff = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** attempt + Math.floor(Math.random() * 250));
          const waitMs = Math.min(this.maxBackoffMs, Math.max(retryAfter ?? 0, expBackoff));
          const timeLeft = deadlineAt - Date.now();
          if (timeLeft <= waitMs + 50) {
            if (hasFallback && !emittedAnyDelta && shouldFallbackToNextModel(err)) {
              shouldAdvanceModel = true;
            }
            break;
          }

          await this.sleepFn(waitMs, input.abortSignal);
        } finally {
          clearTimeout(timer);
          input.abortSignal?.removeEventListener('abort', onOuterAbort);
        }
      }

      if (!shouldAdvanceModel) break;
    }

    if (lastErr instanceof DomainError) throw lastErr;
    throw new DomainError(
      'LLM_PROVIDER_ERROR',
      lastErr instanceof Error ? `LLM provider request failed: ${lastErr.message}` : 'LLM provider request failed.',
      502
    );
  }
}
