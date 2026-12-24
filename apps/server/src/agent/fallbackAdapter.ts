import { DomainError } from '@twiggy/domain';
import type { LlmAdapter, LlmTurnMessage, LlmTurnResult } from './llmAdapter.js';
import type { DiscoveredMcpTool } from './mcpClient.js';

/**
 * Multi-provider LLM adapter with automatic failover (e.g. Gemini -> Groq).
 * Tracks the active provider/model used on the most recent successful call.
 */
export class FallbackLlmAdapter implements LlmAdapter {
  private readonly adapters: LlmAdapter[];
  public provider: string;
  public model: string;

  constructor(adapters: LlmAdapter[]) {
    this.adapters = adapters;
    const firstConfigured = adapters.find((a) => a.isConfigured()) ?? adapters[0];
    this.provider = firstConfigured?.provider ?? 'none';
    this.model = firstConfigured?.model ?? 'none';
  }

  public isConfigured(): boolean {
    return this.adapters.some((a) => a.isConfigured());
  }

  public async runTurn(input: {
    systemInstruction: string;
    messages: LlmTurnMessage[];
    tools: DiscoveredMcpTool[];
    timeoutMs: number;
    abortSignal?: AbortSignal;
    onTextDelta?: (delta: string) => void;
  }): Promise<LlmTurnResult> {
    const active = this.adapters.filter((a) => a.isConfigured());
    if (active.length === 0) {
      throw new DomainError(
        'LLM_NOT_CONFIGURED',
        'No LLM provider API key is configured on the server. Set GEMINI_API_KEY and/or GROQ_API_KEY.',
        503
      );
    }

    let lastErr: unknown;
    for (let i = 0; i < active.length; i++) {
      const adapter = active[i]!;
      let emittedDelta = false;
      const wrappedOnDelta = input.onTextDelta
        ? (delta: string) => {
            emittedDelta = true;
            input.onTextDelta!(delta);
          }
        : undefined;

      try {
        const res = await adapter.runTurn({
          ...input,
          ...(wrappedOnDelta ? { onTextDelta: wrappedOnDelta } : {}),
        });
        this.provider = adapter.provider;
        this.model = adapter.model;
        return res;
      } catch (err) {
        lastErr = err;
        // Do not fail over if the client disconnected OR tokens already streamed
        if (input.abortSignal?.aborted || emittedDelta) throw err;
        if (err instanceof DomainError && err.code === 'REQUEST_ABORTED') throw err;
        // Otherwise seamlessly try the next configured provider (e.g. Groq after Gemini 429/404)
      }
    }

    if (lastErr instanceof DomainError) throw lastErr;
    throw new DomainError(
      'LLM_PROVIDER_ERROR',
      lastErr instanceof Error ? lastErr.message : 'All configured LLM providers failed.',
      502
    );
  }
}
