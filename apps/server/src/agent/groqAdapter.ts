import { DomainError } from '@twiggy/domain';
import type { LlmAdapter, LlmTurnMessage, LlmTurnResult } from './llmAdapter.js';
import type { DiscoveredMcpTool } from './mcpClient.js';

interface OpenAiToolCall {
  id?: string;
  type?: 'function';
  function?: { name?: string; arguments?: string };
}

interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
  name?: string;
}

function sanitizeSchemaForOpenAi(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === '$schema' || k === 'default') continue;
    if (k === 'properties' && v && typeof v === 'object') {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        if (pv && typeof pv === 'object') {
          props[pk] = sanitizeSchemaForOpenAi(pv as Record<string, unknown>);
        }
      }
      out[k] = props;
    } else if (k === 'items' && v && typeof v === 'object') {
      out[k] = sanitizeSchemaForOpenAi(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Converts provider-agnostic LlmTurnMessage[] (including Gemini rawContent if falling
 * over mid-turn!) into OpenAI/Groq chat completion messages.
 */
function toGroqMessages(systemInstruction: string, messages: LlmTurnMessage[]): OpenAiMessage[] {
  const out: OpenAiMessage[] = [{ role: 'system', content: systemInstruction }];
  const pendingCallIdsByName = new Map<string, string[]>();
  let callCounter = 0;

  const pushCall = (name: string, args: Record<string, unknown>) => {
    const id = `call_${++callCounter}_${name}`;
    const list = pendingCallIdsByName.get(name) ?? [];
    list.push(id);
    pendingCallIdsByName.set(name, list);
    return { id, type: 'function' as const, function: { name, arguments: JSON.stringify(args ?? {}) } };
  };

  for (const m of messages) {
    if (m.rawContent) {
      const parts = m.rawContent.parts ?? [];
      const textParts: string[] = [];
      const toolCalls: OpenAiToolCall[] = [];
      for (const p of parts) {
        const pt = p as { text?: unknown; functionCall?: { name?: string; args?: Record<string, unknown> } };
        if (typeof pt.text === 'string' && pt.text.length > 0) textParts.push(pt.text);
        if (pt.functionCall?.name) {
          toolCalls.push(pushCall(String(pt.functionCall.name), pt.functionCall.args ?? {}));
        }
      }
      if (toolCalls.length > 0) {
        out.push({ role: 'assistant', content: textParts.join('') || null, tool_calls: toolCalls });
      } else if (textParts.length > 0) {
        out.push({ role: 'assistant', content: textParts.join('') });
      }
      continue;
    }

    if (m.role === 'user') {
      out.push({ role: 'user', content: m.text ?? '' });
    } else if (m.role === 'model') {
      if (m.functionCall) {
        const tc = pushCall(m.functionCall.name, m.functionCall.args);
        out.push({ role: 'assistant', content: m.text || null, tool_calls: [tc] });
      } else if (m.text) {
        out.push({ role: 'assistant', content: m.text });
      }
    } else if (m.role === 'tool_response' && m.functionResponse) {
      const name = m.functionResponse.name;
      const queue = pendingCallIdsByName.get(name);
      const id = queue && queue.length > 0 ? queue.shift()! : `call_fallback_${name}`;
      out.push({
        role: 'tool',
        tool_call_id: id,
        name,
        content: JSON.stringify(m.functionResponse.response ?? {}),
      });
    }
  }
  return out;
}

/**
 * Zero-dependency Groq adapter (OpenAI-compatible /openai/v1/chat/completions).
 * Supports native tool calling and streaming deltas.
 */
export class GroqLlmAdapter implements LlmAdapter {
  public readonly provider = 'groq';
  public readonly model: string;
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;

  constructor(
    apiKey: string | undefined,
    model = 'llama-3.3-70b-versatile',
    baseUrl = 'https://api.groq.com/openai/v1/chat/completions'
  ) {
    this.apiKey = apiKey?.trim() || undefined;
    this.model = model.trim() || 'llama-3.3-70b-versatile';
    this.baseUrl = baseUrl;
  }

  public isConfigured(): boolean {
    return Boolean(this.apiKey && this.apiKey !== 'your-groq-api-key');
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
      throw new DomainError('LLM_NOT_CONFIGURED', 'GROQ_API_KEY is not configured.', 503);
    }

    const tools = input.tools.map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: sanitizeSchemaForOpenAi(t.inputSchema as Record<string, unknown>),
      },
    }));

    const controller = new AbortController();
    const onOuterAbort = () => controller.abort(input.abortSignal?.reason);
    input.abortSignal?.addEventListener('abort', onOuterAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), Math.max(500, input.timeoutMs));

    try {
      const res = await fetch(this.baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: toGroqMessages(input.systemInstruction, input.messages),
          ...(tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
          temperature: 0.2,
          stream: false,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new DomainError(
          'LLM_PROVIDER_ERROR',
          `Groq API error (${res.status}): ${errBody.slice(0, 500)}`,
          502
        );
      }

      const data = (await res.json()) as {
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: OpenAiToolCall[];
          };
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };

      const msg = data.choices?.[0]?.message;
      const text = typeof msg?.content === 'string' ? msg.content : '';
      const functionCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
      for (const tc of msg?.tool_calls ?? []) {
        const name = tc.function?.name;
        if (!name) continue;
        let args: Record<string, unknown> = {};
        if (tc.function?.arguments) {
          try {
            const parsed = JSON.parse(tc.function.arguments);
            if (parsed && typeof parsed === 'object') args = parsed as Record<string, unknown>;
          } catch {
            args = {};
          }
        }
        functionCalls.push({ name, args });
      }

      if (text && functionCalls.length === 0 && input.onTextDelta) {
        input.onTextDelta(text);
      }

      return {
        text,
        functionCalls,
        usage: {
          inputTokens: data.usage?.prompt_tokens,
          outputTokens: data.usage?.completion_tokens,
        },
      };
    } catch (err) {
      if (input.abortSignal?.aborted) {
        throw new DomainError('REQUEST_ABORTED', 'Request was cancelled by the client.', 499);
      }
      if (err instanceof DomainError) throw err;
      throw new DomainError(
        'LLM_PROVIDER_ERROR',
        `Groq provider request failed: ${err instanceof Error ? err.message : String(err)}`,
        502
      );
    } finally {
      clearTimeout(timer);
      input.abortSignal?.removeEventListener('abort', onOuterAbort);
    }
  }
}
