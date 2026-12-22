import { randomUUID } from 'node:crypto';
import type { AgentState, DishSummary, OrderPreviewResult, ToolTraceEvent } from '@twiggy/contracts';
import {
  DomainError,
  SYSTEM_CLOCK,
  extractExplicitPreferences,
  formatCompactPreferenceContext,
  resolveResponseLanguage,
  sanitizeTraceInput,
  type AuthContext,
  type Clock,
  type CommerceRepository,
} from '@twiggy/domain';
import type { SupportedLanguage, UserPreference } from '@twiggy/contracts';
import type { LlmAdapter, LlmTurnMessage, LlmUsage } from './llmAdapter.js';
import { GenieMcpClient } from './mcpClient.js';
import { buildGenieSystemPrompt } from './prompts.js';

export interface RecommendedDishCard {
  restaurant_name: string;
  dish: DishSummary;
  accepts_orders: boolean;
}

export interface AgentStreamCallbacks {
  onState?: (state: AgentState) => void;
  onToolTrace?: (event: ToolTraceEvent) => void;
  onToken?: (delta: string) => void;
  onPreview?: (preview: OrderPreviewResult) => void;
  onCards?: (cards: RecommendedDishCard[]) => void;
}

export interface AgentTurnOutput {
  conversationId: string;
  agentState: AgentState;
  reply: string;
  toolTraces: ToolTraceEvent[];
  preview: OrderPreviewResult | null;
  cards: RecommendedDishCard[];
  usage: LlmUsage;
  provider: string;
  model: string;
}

const EXPLICIT_CONFIRM_REGEX = /\b(confirm|yes|approve|go ahead|place (the )?order|proceed)\b/i;
const HIGH_VALUE_CONFIRM_REGEX = /\b(confirm|yes|approve|i acknowledge|over 2000|above 2000|over ₹2,000|above ₹2,000|proceed)\b/i;
const NEGATION_REGEX = /\b(no|cancel|wait|stop|don'?t|do not|change|edit|modify)\b/i;

function isExplicitAffirmation(text: string, highValueStep: boolean): boolean {
  const trimmed = text.trim();
  if (NEGATION_REGEX.test(trimmed)) return false;
  return highValueStep ? HIGH_VALUE_CONFIRM_REGEX.test(trimmed) : EXPLICIT_CONFIRM_REGEX.test(trimmed);
}

function summarizeToolResult(toolName: string, parsed: unknown, isError: boolean): Record<string, unknown> {
  if (isError) {
    const errObj = (parsed as { error?: { code?: string; message?: string } })?.error;
    return { ok: false, code: errObj?.code ?? 'ERROR', message: errObj?.message ?? 'Tool failed' };
  }
  if (!parsed || typeof parsed !== 'object') return { ok: true };
  const obj = parsed as Record<string, unknown>;
  switch (toolName) {
    case 'search_restaurants': {
      const hint = obj.availability_hint as { message?: string } | undefined;
      return {
        ok: true,
        city: obj.city,
        restaurant_count: Array.isArray(obj.restaurants) ? obj.restaurants.length : 0,
        ...(hint?.message ? { note: hint.message } : {}),
      };
    }
    case 'get_menu':
      return {
        ok: true,
        restaurant_id: (obj.restaurant as Record<string, unknown> | undefined)?.id,
        item_count: Array.isArray(obj.items) ? obj.items.length : 0,
        excluded_count: obj.excluded_count,
      };
    case 'add_to_cart':
    case 'view_cart':
      return {
        ok: true,
        item_count: obj.item_count,
        total_formatted: obj.total_formatted,
        cart_version: obj.cart_version,
      };
    case 'preview_order':
      return {
        ok: true,
        total_formatted: obj.total_formatted,
        requires_high_value_ack: obj.requires_high_value_ack,
        expires_at: obj.expires_at,
      };
    case 'place_order':
      return {
        ok: true,
        order_id: obj.id,
        status: obj.status,
        total_formatted: obj.total_formatted,
      };
    case 'track_order':
    case 'cancel_order':
      return { ok: true, order_id: obj.id, status: obj.status };
    default:
      return { ok: true };
  }
}

export class GenieOrchestrator {
  constructor(
    private readonly repo: CommerceRepository,
    private readonly llm: LlmAdapter,
    private readonly mcpUrl: string,
    private readonly maxToolSteps: number,
    private readonly timeoutMs: number,
    private readonly clock: Clock = SYSTEM_CLOCK
  ) {}

  public async runTurn(
    auth: AuthContext,
    input: { conversationId?: string; message: string },
    callbacks: AgentStreamCallbacks = {}
  ): Promise<AgentTurnOutput> {
    if (!this.llm.isConfigured()) {
      throw new DomainError(
        'LLM_NOT_CONFIGURED',
        'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in .env to enable Genie AI conversations. Commerce REST API and MCP server remain fully operational.',
        503
      );
    }

    // Load or create conversation
    let conversation = input.conversationId
      ? await this.repo.getConversation(auth.userId, input.conversationId)
      : null;

    if (!conversation) {
      const title = input.message.slice(0, 60);
      conversation = await this.repo.createConversation(auth.userId, title);
    }

    // Check whether existing preview expired
    let agentState: AgentState = conversation.agent_state;
    let pendingConfirmationId = conversation.pending_confirmation_id;
    let pendingExpiresAt = conversation.pending_confirmation_expires_at;
    let pendingPreview = conversation.pending_preview_snapshot as OrderPreviewResult | null;

    if (
      (agentState === 'AWAITING_USER_CONFIRMATION' || agentState === 'AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT') &&
      pendingExpiresAt &&
      new Date(pendingExpiresAt).getTime() <= this.clock.now().getTime()
    ) {
      agentState = 'PREVIEW_EXPIRED';
      pendingConfirmationId = null;
      pendingExpiresAt = null;
      pendingPreview = null;
      await this.repo.updateConversationState(auth.userId, conversation.id, {
        agent_state: agentState,
        pending_confirmation_id: null,
        pending_confirmation_expires_at: null,
        pending_preview_snapshot: null,
      });
      callbacks.onState?.(agentState);
    }

    // Evaluate explicit user authorization BEFORE invoking LLM
    const userApprovedCurrentStep =
      agentState === 'AWAITING_USER_CONFIRMATION'
        ? isExplicitAffirmation(input.message, false)
        : agentState === 'AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT'
          ? isExplicitAffirmation(input.message, true)
          : false;

    const userExplicitlyHighValueConfirmed =
      agentState === 'AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT' && userApprovedCurrentStep;

    // Persist incoming user message
    await this.repo.appendMessage({
      conversation_id: conversation.id,
      user_id: auth.userId,
      role: 'user',
      content: input.message,
    });

    // Connect real MCP client to /mcp using user's Bearer JWT
    const mcpClient = new GenieMcpClient(this.mcpUrl, auth.accessToken);
    const toolTraces: ToolTraceEvent[] = [];
    const totalUsage: LlmUsage = { inputTokens: 0, outputTokens: 0 };
    let finalReply = '';
    let generatedPreview: OrderPreviewResult | null = null;
    const candidateCardsById = new Map<string, RecommendedDishCard>();

    try {
      await mcpClient.connect();
      const mcpTools = await mcpClient.listTools();

      // Build conversation history
      const storedMsgs = await this.repo.listMessages(auth.userId, conversation.id, 30);
      const llmMessages: LlmTurnMessage[] = storedMsgs
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({
          role: m.role === 'user' ? 'user' : 'model',
          text: m.content,
        }));

      // Build live cart context so multi-turn follow-ups ("make it two", "what's my total?") stay grounded
      const activeCart = await this.repo.getActiveCart(auth.userId);
      const activeCartItems = activeCart ? await this.repo.getCartItems(activeCart.id) : [];
      const cartContextLine = activeCart && activeCartItems.length > 0
        ? `\nLIVE CART CONTEXT: restaurant_id=${activeCart.restaurant_id}, cart_version=${activeCart.cart_version}, items=[${activeCartItems.map((i) => `${i.dish_id} x${i.quantity}`).join(', ')}], total_paise=${activeCart.total_paise}.`
        : '\nLIVE CART CONTEXT: empty.';
      const previewContextLine = pendingPreview
        ? `\nPENDING PREVIEW CONTEXT: restaurant=${pendingPreview.restaurant.name}, total=${pendingPreview.total_formatted}, requires_high_value_ack=${pendingPreview.requires_high_value_ack}, expires_at=${pendingExpiresAt}.`
        : '';

      // Feature 1 & 3: Load active preferences (if personalization enabled), extract ONLY explicit preferences, detect language
      let savedPreferences: UserPreference[] = [];
      let preferenceContext = '';
      if (auth.profile.personalization_enabled !== false) {
        try {
          savedPreferences = await this.repo.listUserPreferences(auth.userId);
          const extracted = extractExplicitPreferences(input.message);
          for (const cand of extracted) {
            await this.repo.upsertUserPreference({
              userId: auth.userId,
              preferenceKey: cand.preference_key,
              preferenceValue: cand.preference_value,
              source: cand.source,
              confidence: cand.confidence,
            });
          }
          if (extracted.length > 0) {
            savedPreferences = await this.repo.listUserPreferences(auth.userId);
          }
          preferenceContext = formatCompactPreferenceContext(savedPreferences);
        } catch {
          // Non-fatal: ordering & safety work cleanly even if preference table unavailable
        }
      }

      const savedLangPref = savedPreferences.find((p) => p.preference_key === 'preferred_language')?.preference_value;
      const savedLang =
        savedLangPref === 'en' || savedLangPref === 'hi' || savedLangPref === 'hinglish'
          ? (savedLangPref as SupportedLanguage)
          : null;
      const { language } = resolveResponseLanguage(input.message, savedLang);

      const systemPrompt =
        buildGenieSystemPrompt(auth.profile, agentState, { language, preferenceContext }) +
        cartContextLine +
        previewContextLine;

      for (let step = 0; step < this.maxToolSteps; step++) {
        const turn = await this.llm.runTurn({
          systemInstruction: systemPrompt,
          messages: llmMessages,
          tools: mcpTools,
          timeoutMs: this.timeoutMs,
        });

        if (typeof turn.usage.inputTokens === 'number') {
          totalUsage.inputTokens = (totalUsage.inputTokens ?? 0) + turn.usage.inputTokens;
        }
        if (typeof turn.usage.outputTokens === 'number') {
          totalUsage.outputTokens = (totalUsage.outputTokens ?? 0) + turn.usage.outputTokens;
        }

        if (turn.functionCalls.length === 0) {
          finalReply = turn.text.trim() || 'How else can I help with your order?';
          break;
        }

        if (turn.rawModelContent) {
          // Echo raw Gemini Content ONCE to preserve thoughtSignature across all parallel/sequential tool calls
          llmMessages.push({ role: 'model', rawContent: turn.rawModelContent });
        }

        for (const fc of turn.functionCalls) {
          if (!turn.rawModelContent) {
            llmMessages.push({ role: 'model', functionCall: fc });
          }
          const traceId = randomUUID();
          const startedAt = Date.now();
          const safeInput = sanitizeTraceInput(fc.args);

          const runningEvent: ToolTraceEvent = {
            trace_id: traceId,
            tool_name: fc.name,
            status: 'running',
            input_summary: safeInput,
            timestamp: new Date().toISOString(),
          };
          callbacks.onToolTrace?.(runningEvent);

          // DETERMINISTIC SERVER-SIDE CONFIRMATION GATE FOR place_order
          if (fc.name === 'place_order') {
            if (agentState === 'AWAITING_USER_CONFIRMATION' && userApprovedCurrentStep && pendingPreview?.requires_high_value_ack) {
              // First confirmation on a > ₹2,000 order: advance to second acknowledgement gate!
              agentState = 'AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT';
              await this.repo.updateConversationState(auth.userId, conversation.id, {
                agent_state: agentState,
              });
              callbacks.onState?.(agentState);

              const blockedPayload = {
                error: {
                  code: 'HIGH_VALUE_ACK_REQUIRED',
                  message: `This order totals ${pendingPreview.total_formatted}, exceeding ₹2,000. Ask the user for a second explicit acknowledgement before placing the order.`,
                },
              };
              const trace: ToolTraceEvent = {
                trace_id: traceId,
                tool_name: fc.name,
                status: 'failed',
                input_summary: safeInput,
                result_summary: { ok: false, code: 'HIGH_VALUE_ACK_REQUIRED' },
                error_code: 'HIGH_VALUE_ACK_REQUIRED',
                duration_ms: Date.now() - startedAt,
                timestamp: new Date().toISOString(),
              };
              toolTraces.push(trace);
              callbacks.onToolTrace?.(trace);
              await this.repo.recordToolEvent(auth.userId, conversation.id, trace);
              llmMessages.push({
                role: 'tool_response',
                functionResponse: { name: fc.name, response: blockedPayload },
              });
              continue;
            }

            if (
              !pendingConfirmationId ||
              !userApprovedCurrentStep ||
              (agentState !== 'AWAITING_USER_CONFIRMATION' &&
                agentState !== 'AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT')
            ) {
              const blockedPayload = {
                error: {
                  code: 'EXPLICIT_CONFIRMATION_REQUIRED',
                  message:
                    'Blocked by server confirmation gate: call preview_order first, display the full backend summary, and wait for explicit user approval on a subsequent turn.',
                },
              };
              const trace: ToolTraceEvent = {
                trace_id: traceId,
                tool_name: fc.name,
                status: 'failed',
                input_summary: safeInput,
                result_summary: { ok: false, code: 'EXPLICIT_CONFIRMATION_REQUIRED' },
                error_code: 'EXPLICIT_CONFIRMATION_REQUIRED',
                duration_ms: Date.now() - startedAt,
                timestamp: new Date().toISOString(),
              };
              toolTraces.push(trace);
              callbacks.onToolTrace?.(trace);
              await this.repo.recordToolEvent(auth.userId, conversation.id, trace);
              llmMessages.push({
                role: 'tool_response',
                functionResponse: { name: fc.name, response: blockedPayload },
              });
              continue;
            }

            // Override with exact server-stored confirmation_id (never trust LLM-fabricated token)
            fc.args = {
              confirmation_id: pendingConfirmationId,
              high_value_acknowledged: userExplicitlyHighValueConfirmed,
            };
          }

          // Execute real MCP tool over Streamable HTTP
          const callResult = await mcpClient.callTool(fc.name, fc.args);
          const durationMs = Date.now() - startedAt;
          const resultSummary = summarizeToolResult(fc.name, callResult.parsed, callResult.isError);
          const errCode = callResult.isError
            ? String((callResult.parsed as { error?: { code?: string } })?.error?.code ?? 'TOOL_ERROR')
            : undefined;

          const doneEvent: ToolTraceEvent = {
            trace_id: traceId,
            tool_name: fc.name,
            status: callResult.isError ? 'failed' : 'completed',
            input_summary: safeInput,
            result_summary: resultSummary,
            error_code: errCode,
            duration_ms: durationMs,
            timestamp: new Date().toISOString(),
          };
          toolTraces.push(doneEvent);
          callbacks.onToolTrace?.(doneEvent);
          await this.repo.recordToolEvent(auth.userId, conversation.id, doneEvent);

          // Update server-side confirmation state machine based on real MCP tool outcomes
          if (!callResult.isError) {
            if (fc.name === 'add_to_cart') {
              // Any cart mutation invalidates pending preview approval
              agentState = 'CART_READY';
              pendingConfirmationId = null;
              pendingExpiresAt = null;
              pendingPreview = null;
              callbacks.onState?.(agentState);
            } else if (fc.name === 'preview_order' && callResult.parsed && typeof callResult.parsed === 'object') {
              const prev = callResult.parsed as OrderPreviewResult;
              generatedPreview = prev;
              pendingConfirmationId = prev.confirmation_id;
              pendingExpiresAt = prev.expires_at;
              pendingPreview = prev;
              agentState = 'AWAITING_USER_CONFIRMATION';
              callbacks.onState?.(agentState);
              // Do not leak raw confirmation_id to UI unnecessarily — UI triggers server-side confirm action
              callbacks.onPreview?.({ ...prev, confirmation_id: '[STORED_SERVER_SIDE]' });
            } else if (fc.name === 'place_order') {
              agentState = 'ORDER_PLACED';
              pendingConfirmationId = null;
              pendingExpiresAt = null;
              pendingPreview = null;
              callbacks.onState?.(agentState);
            } else if (fc.name === 'search_restaurants' || fc.name === 'get_menu') {
              if (agentState === 'IDLE') {
                agentState = 'COLLECTING_ITEMS';
                callbacks.onState?.(agentState);
              }
              if (fc.name === 'search_restaurants' && callResult.parsed && typeof callResult.parsed === 'object') {
                const rests = ((callResult.parsed as { restaurants?: Array<{ name: string; hours?: { accepts_orders: boolean }; matching_dishes?: DishSummary[] }> }).restaurants ?? []);
                for (const r of rests) {
                  for (const d of (r.matching_dishes ?? [])) {
                    if (d.safety.eligible) {
                      candidateCardsById.set(d.id, {
                        restaurant_name: r.name,
                        dish: d,
                        accepts_orders: Boolean(r.hours?.accepts_orders),
                      });
                    }
                  }
                }
              } else if (fc.name === 'get_menu' && callResult.parsed && typeof callResult.parsed === 'object') {
                const m = callResult.parsed as { restaurant?: { name: string; hours?: { accepts_orders: boolean } }; items?: DishSummary[] };
                for (const d of (m.items ?? [])) {
                  if (d.safety.eligible) {
                    candidateCardsById.set(d.id, {
                      restaurant_name: m.restaurant?.name ?? 'Restaurant',
                      dish: d,
                      accepts_orders: Boolean(m.restaurant?.hours?.accepts_orders),
                    });
                  }
                }
              }
            }
          } else if (fc.name === 'place_order' && errCode === 'CONFIRMATION_EXPIRED') {
            agentState = 'PREVIEW_EXPIRED';
            pendingConfirmationId = null;
            pendingExpiresAt = null;
            pendingPreview = null;
            callbacks.onState?.(agentState);
          }

          // Pass untrusted tool response safely back to model (strip raw confirmation token from model context)
          let modelResponsePayload: Record<string, unknown>;
          if (fc.name === 'preview_order' && !callResult.isError && callResult.parsed && typeof callResult.parsed === 'object') {
            const safeCopy = { ...(callResult.parsed as Record<string, unknown>) };
            safeCopy.confirmation_id = '[STORED_SERVER_SIDE_AWAIT_USER_CONFIRMATION]';
            modelResponsePayload = { untrusted_tool_data: safeCopy };
          } else {
            modelResponsePayload = { untrusted_tool_data: callResult.parsed };
          }

          llmMessages.push({
            role: 'tool_response',
            functionResponse: { name: fc.name, response: modelResponsePayload },
          });
        }
      }

      if (!finalReply) {
        finalReply = 'I completed those checks. Let me know how you would like to proceed.';
      }

      // Persist updated conversation state
      await this.repo.updateConversationState(auth.userId, conversation.id, {
        agent_state: agentState,
        pending_confirmation_id: pendingConfirmationId,
        pending_confirmation_expires_at: pendingExpiresAt,
        pending_preview_snapshot: pendingPreview as unknown as Record<string, unknown> | null,
      });

      // Persist assistant reply
      await this.repo.appendMessage({
        conversation_id: conversation.id,
        user_id: auth.userId,
        role: 'assistant',
        content: finalReply,
        metadata: {
          tool_count: toolTraces.length,
          agent_state: agentState,
          has_preview: Boolean(generatedPreview),
        },
      });

      // Select ONLY cards that are actually referenced in Genie's final reply
      // (by exact dish ID first, then exact dish name longest-first) so cards never contradict prose.
      const matchedCards: RecommendedDishCard[] = [];
      const seenCardIds = new Set<string>();
      const replyLower = finalReply.toLowerCase();
      const allCandidates = Array.from(candidateCardsById.values());

      // Pass 1: exact Dish ID mentions (e.g. D0827)
      for (const c of allCandidates) {
        if (matchedCards.length >= 4) break;
        const idRegex = new RegExp(`\\b${c.dish.id}\\b`, 'i');
        if (idRegex.test(finalReply) && !seenCardIds.has(c.dish.id)) {
          seenCardIds.add(c.dish.id);
          matchedCards.push(c);
        }
      }

      // Pass 2: exact dish name mentions (longest-first to prefer "Lemon Rice (Special)" over "Lemon Rice")
      if (matchedCards.length < 4) {
        const byNameLen = [...allCandidates].sort((a, b) => b.dish.name.length - a.dish.name.length);
        for (const c of byNameLen) {
          if (matchedCards.length >= 4) break;
          if (seenCardIds.has(c.dish.id)) continue;
          const dName = c.dish.name.trim().toLowerCase();
          if (dName.length >= 5 && replyLower.includes(dName)) {
            seenCardIds.add(c.dish.id);
            matchedCards.push(c);
          }
        }
      }

      if (matchedCards.length > 0) {
        callbacks.onCards?.(matchedCards);
      }

      callbacks.onToken?.(finalReply);

      return {
        conversationId: conversation.id,
        agentState,
        reply: finalReply,
        toolTraces,
        preview: generatedPreview ? { ...generatedPreview, confirmation_id: '[STORED_SERVER_SIDE]' } : null,
        cards: matchedCards,
        usage: totalUsage,
        provider: this.llm.provider,
        model: this.llm.model,
      };
    } finally {
      await mcpClient.close();
    }
  }
}
