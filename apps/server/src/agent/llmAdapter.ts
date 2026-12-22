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

export class GeminiLlmAdapter implements LlmAdapter {
  public readonly provider = 'gemini';
  public readonly model: string;
  private readonly apiKey: string | undefined;

  constructor(apiKey: string | undefined, model = 'gemini-3.8-flash') {
    this.apiKey = apiKey?.trim() || undefined;
    this.model = model;
  }

  public isConfigured(): boolean {
    return Boolean(this.apiKey && this.apiKey !== 'your-gemini-api-key');
  }

  public async runTurn(input: {
    systemInstruction: string;
    messages: LlmTurnMessage[];
    tools: DiscoveredMcpTool[];
    timeoutMs: number;
  }): Promise<LlmTurnResult> {
    if (!this.isConfigured() || !this.apiKey) {
      throw new DomainError(
        'LLM_NOT_CONFIGURED',
        'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in .env to enable Genie AI conversations. Commerce REST API and MCP server remain fully operational.',
        503
      );
    }

    const ai = new GoogleGenAI({ apiKey: this.apiKey });
    const functionDeclarations: FunctionDeclaration[] = input.tools.map((t) => ({
      name: t.name,
      description: t.description,
      parametersJsonSchema: sanitizeSchemaForGemini(t.inputSchema as Record<string, unknown>),
    }));

    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      const abortController = new AbortController();
      const timer = setTimeout(() => abortController.abort(), input.timeoutMs);
      try {
        const response = await ai.models.generateContent({
          model: this.model,
          contents: toGeminiContents(input.messages),
          config: {
            systemInstruction: input.systemInstruction,
            tools: functionDeclarations.length > 0 ? [{ functionDeclarations }] : undefined,
            temperature: 0.2,
            abortSignal: abortController.signal,
          },
        });

        const rawModelContent = response.candidates?.[0]?.content;
        const rawParts = rawModelContent?.parts ?? [];
        const textParts = rawParts
          .filter((p): p is { text: string } => typeof (p as { text?: unknown }).text === 'string')
          .map((p) => p.text)
          .join('');
        const calls = (response.functionCalls ?? []).map((fc) => ({
          name: String(fc.name ?? ''),
          args: (fc.args ?? {}) as Record<string, unknown>,
        }));

        const usageMeta = response.usageMetadata;
        return {
          text: textParts,
          rawModelContent,
          functionCalls: calls.filter((c) => Boolean(c.name)),
          usage: {
            inputTokens: usageMeta?.promptTokenCount,
            outputTokens: usageMeta?.candidatesTokenCount,
          },
        };
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isTransient = /\b(503|429|UNAVAILABLE|overloaded|high demand)\b/i.test(msg);
        if (isTransient && attempt === 0) {
          await new Promise((r) => setTimeout(r, 800 + Math.floor(Math.random() * 400)));
          continue;
        }
        break;
      } finally {
        clearTimeout(timer);
      }
    }

    if (lastErr instanceof DomainError) throw lastErr;
    throw new DomainError(
      'LLM_PROVIDER_ERROR',
      lastErr instanceof Error ? `LLM provider request failed: ${lastErr.message}` : 'LLM provider request failed.',
      502
    );
  }
}
