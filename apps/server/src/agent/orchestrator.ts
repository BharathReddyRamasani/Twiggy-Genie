import { randomUUID } from 'node:crypto';
import type { AgentState, DishSummary, OrderPreviewResult, PageContext, ToolTraceEvent } from '@twiggy/contracts';
import {
  DisabledWeatherProvider,
  DomainError,
  SYSTEM_CLOCK,
  WeatherService,
  decryptPendingToken,
  encryptPendingToken,
  extractExplicitPreferences,
  formatCompactPreferenceContext,
  formatPastOrderHabitContext,
  getTimeOfDaySuggestion,
  resolveResponseLanguage,
  sanitizeTraceInput,
  summarizeOrderHistoryHabits,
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

const EXPLICIT_CONFIRM_REGEX =
  /(\b(confirm|yes|yeah|yep|approve|go ahead|place (the )?order|proceed|haan|han|kar\s*do|kardo|order\s+kar\s*do|pakka|bilkul|theek\s+hai|thik\s+hai)\b|हाँ|हां|ऑर्डर\s+कर\s+दो|कर\s+दो|ठीक\s+है)/i;
const HIGH_VALUE_CONFIRM_REGEX =
  /(\b(confirm|yes|yeah|yep|approve|i acknowledge|over 2000|above 2000|over ₹2,000|above ₹2,000|proceed|haan|han|kar\s*do|kardo|order\s+kar\s*do|pakka|bilkul)\b|हाँ|हां|ऑर्डर\s+कर\s+दो|कर\s+दो)/i;
const NEGATION_REGEX =
  /(\b(no|nope|cancel|wait|stop|don'?t|do not|change|edit|modify|nahi|nhi|mat|ruko|badlo|badal|hatado|hatao)\b|नहीं|रुको|मत)/i;
const EDIT_INTENT_REGEX =
  /\b(make it|swap|replace|add|remove|delete|instead|actually|change to|increase to|decrease to|less spicy|more spicy|ek aur|aur ek|double|half|quantity|qty|another)\b/i;
const QUESTION_INTENT_REGEX =
  /(\?|\b(is there|does it|do they|are there|can you tell|what is|how much|will it|has peanut|has dairy|kya isme|kya ye|kitna|kab tak)\b)/i;
const BUDGET_REVOKE_REGEX =
  /\b(keep (my )?(original|saved|usual|default)|don'?t increase|do not increase|cancel (the )?(increase|override|budget)|stick (to|with)|revert|rehne do)\b/i;
const BUDGET_AFFIRM_REGEX =
  /(\b(yes|yeah|yep|sure|approve|allow|authorize|authorise|go ahead|proceed|haan|han|kar\s*do|bilkul)\b|हाँ|हां|कर\s+दो)/i;

export function isExplicitAffirmation(text: string, highValueStep: boolean): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (NEGATION_REGEX.test(trimmed)) return false;
  if (EDIT_INTENT_REGEX.test(trimmed)) return false;
  if (QUESTION_INTENT_REGEX.test(trimmed)) return false;
  return highValueStep ? HIGH_VALUE_CONFIRM_REGEX.test(trimmed) : EXPLICIT_CONFIRM_REGEX.test(trimmed);
}

export function parseExplicitBudgetAmountRupees(text: string): number | null {
  // Prefer explicit authorization verbs ("authorize ₹1200", "allow 1,500", "raise to ₹900")
  const verbMatches = Array.from(
    text.matchAll(
      /\b(?:authoriz(?:e|ing)|authoris(?:e|ing)|allow|approve|raise(?:\s+it)?(?:\s+to)?|set(?:\s+it)?(?:\s+to)?|up\s+to|limit(?:\s+to)?|spend)\s+₹?\s*([\d,]+(?:\.\d{1,2})?)\b/gi
    )
  );
  if (verbMatches.length > 0) {
    const last = verbMatches[verbMatches.length - 1]!;
    const val = Number(last[1]!.replace(/,/g, ''));
    if (Number.isFinite(val) && val > 0 && val <= 100000) return val;
  }
  // Otherwise prefer the LAST ₹-prefixed amount (avoids grabbing "my default is ₹500... ₹1200")
  const rupeeMatches = Array.from(text.matchAll(/₹\s?([\d,]+(?:\.\d{1,2})?)/g));
  if (rupeeMatches.length > 0) {
    const last = rupeeMatches[rupeeMatches.length - 1]!;
    const val = Number(last[1]!.replace(/,/g, ''));
    if (Number.isFinite(val) && val > 0 && val <= 100000) return val;
  }
  return null;
}

export interface BudgetAuthHooks {
  authorize: (
    auth: AuthContext,
    input: {
      challenge_id: string;
      authorized_budget_rupees: number;
      explicit_confirm: true;
      conversation_id?: string;
    }
  ) => Promise<{
    id: string;
    authorized_budget_paise: number;
    authorized_budget_formatted: string;
    saved_budget_formatted: string | null;
    expires_at: string;
  }>;
  revoke: (auth: AuthContext) => Promise<void>;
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
      if (obj.is_group === true && Array.isArray(obj.orders)) {
        return {
          ok: true,
          order_group_id: obj.id,
          restaurant_count: obj.restaurant_count,
          order_ids: obj.orders.map((o) => (o as { id?: string }).id),
          status: obj.status,
          total_formatted: obj.total_formatted,
        };
      }
      return {
        ok: true,
        order_id: obj.id,
        order_group_id: obj.order_group_id,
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

function compactDishForModel(d: Record<string, unknown>) {
  const eta = d.eta as { eta_minutes?: number; cross_city?: boolean } | undefined;
  const safety = d.safety as { eligible?: boolean; reasons?: string[]; diet_warning?: string } | undefined;
  return {
    id: d.id,
    name: d.name,
    price: d.price_formatted,
    veg: d.veg_type,
    ...(d.jain_friendly === true ? { jain: true } : {}),
    spice: d.spice_level,
    allergens: d.allergens,
    ...(d.is_available === false ? { available: false } : {}),
    ...(eta ? { eta_min: eta.eta_minutes, ...(eta.cross_city ? { cross_city: true } : {}) } : {}),
    ...(safety && !safety.eligible ? { eligible: false, reasons: safety.reasons } : {}),
    ...(safety?.diet_warning ? { diet_warning: safety.diet_warning } : {}),
  };
}

/**
 * Compacts verbose MCP payloads strictly for LLM context (real MCP responses, UI cards,
 * and DB snapshots remain untouched). Cuts input tokens ~4-5x so multi-tool turns fit
 * comfortably under Groq free-tier 7,000 ITPM limits and cut Gemini cost/latency.
 */
function compactToolPayloadForModel(toolName: string, parsed: unknown): unknown {
  if (!parsed || typeof parsed !== 'object') return parsed;
  const obj = parsed as Record<string, unknown>;
  if (obj.error) return obj;

  if (toolName === 'search_restaurants' && Array.isArray(obj.restaurants)) {
    return {
      city: obj.city,
      total: obj.total_matching_restaurants,
      ...(obj.availability_hint ? { availability_hint: obj.availability_hint } : {}),
      restaurants: obj.restaurants.slice(0, 6).map((raw) => {
        const r = raw as Record<string, unknown>;
        const hours = r.hours as { accepts_orders?: boolean; open_hours?: string } | undefined;
        const eta = r.eta as { eta_minutes?: number; cross_city?: boolean } | undefined;
        const dishes = Array.isArray(r.matching_dishes) ? r.matching_dishes : [];
        return {
          id: r.id,
          name: r.name,
          cuisine: r.cuisine,
          rating: r.rating,
          open: hours?.accepts_orders,
          hours: hours?.open_hours,
          eta_min: eta?.eta_minutes,
          ...(eta?.cross_city ? { cross_city: true } : {}),
          ...(r.description_untrusted ? { desc: String(r.description_untrusted).slice(0, 140) } : {}),
          dishes: dishes.slice(0, 3).map((d) => compactDishForModel(d as Record<string, unknown>)),
        };
      }),
    };
  }

  if (toolName === 'get_menu' && Array.isArray(obj.items)) {
    const r = (obj.restaurant ?? {}) as Record<string, unknown>;
    const hours = r.hours as { accepts_orders?: boolean; open_hours?: string } | undefined;
    const allItems = obj.items as Array<Record<string, unknown>>;
    return {
      restaurant: {
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        open: hours?.accepts_orders,
        hours: hours?.open_hours,
        ...(r.description_untrusted ? { desc: String(r.description_untrusted).slice(0, 160) } : {}),
      },
      total_items: allItems.length,
      excluded_count: obj.excluded_count,
      items: allItems.slice(0, 15).map(compactDishForModel),
      ...(allItems.length > 15 ? { truncated_note: `Showing 15 of ${allItems.length} items. Use query filter for specific dishes.` } : {}),
    };
  }

  if (toolName === 'add_to_cart' || toolName === 'view_cart') {
    const items = Array.isArray(obj.items) ? obj.items : [];
    return {
      item_count: obj.item_count,
      restaurant_count: obj.restaurant_count,
      total: obj.total_formatted,
      requires_high_value_ack: obj.requires_high_value_ack,
      ...(obj.budget_warning ? { budget_warning: obj.budget_warning } : {}),
      items: items.map((raw) => {
        const it = raw as Record<string, unknown>;
        return {
          dish_id: it.dish_id,
          name: it.dish_name,
          rest_id: it.restaurant_id,
          rest: it.restaurant_name,
          qty: it.quantity,
          price: it.unit_price_formatted,
          line_total: it.line_total_formatted,
        };
      }),
    };
  }

  if (toolName === 'preview_order') {
    const safe = { ...obj };
    delete safe.safety_disclaimer;
    safe.confirmation_id = '[STORED_SERVER_SIDE_AWAIT_USER_CONFIRMATION]';
    return safe;
  }

  return obj;
}

export class GenieOrchestrator {
  constructor(
    private readonly repo: CommerceRepository,
    private readonly llm: LlmAdapter,
    private readonly mcpUrl: string,
    private readonly maxToolSteps: number,
    private readonly timeoutMs: number,
    private readonly clock: Clock = SYSTEM_CLOCK,
    private readonly weatherService: WeatherService = new WeatherService(new DisabledWeatherProvider()),
    private readonly budgetAuthHooks?: BudgetAuthHooks,
    private readonly tokenEncryptionSecret: string = 'twiggy-genie-default-dev-key'
  ) {}

  public async runTurn(
    auth: AuthContext,
    input: { conversationId?: string; message: string; pageContext?: PageContext; abortSignal?: AbortSignal },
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

    // Check whether existing preview expired (decrypt AES-256-GCM sealed server-side token)
    let agentState: AgentState = conversation.agent_state;
    let pendingConfirmationId = decryptPendingToken(
      conversation.pending_confirmation_id,
      this.tokenEncryptionSecret
    );
    let pendingExpiresAt = conversation.pending_confirmation_expires_at;
    let pendingSnapshot = conversation.pending_preview_snapshot as Record<string, unknown> | null;
    let pendingPreview =
      pendingSnapshot && pendingSnapshot.type !== 'budget_challenge'
        ? (pendingSnapshot as unknown as OrderPreviewResult)
        : null;
    const pendingBudgetChallenge =
      pendingSnapshot && pendingSnapshot.type === 'budget_challenge'
        ? (pendingSnapshot as {
            type: 'budget_challenge';
            saved_budget_paise: number;
            saved_budget_formatted: string;
            required_amount_paise: number;
            required_amount_rupees: number;
            required_amount_formatted: string;
            excess_formatted: string;
          })
        : null;

    if (
      (agentState === 'AWAITING_USER_CONFIRMATION' ||
        agentState === 'AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT' ||
        agentState === 'AWAITING_BUDGET_AUTHORIZATION') &&
      pendingExpiresAt &&
      new Date(pendingExpiresAt).getTime() <= this.clock.now().getTime()
    ) {
      agentState = 'PREVIEW_EXPIRED';
      pendingConfirmationId = null;
      pendingExpiresAt = null;
      pendingPreview = null;
      pendingSnapshot = null;
      await this.repo.updateConversationState(auth.userId, conversation.id, {
        agent_state: agentState,
        pending_confirmation_id: null,
        pending_confirmation_expires_at: null,
        pending_preview_snapshot: null,
      });
      callbacks.onState?.(agentState);
    }

    // Deterministic server-side ONE-TIME BUDGET AUTHORIZATION handling (runs BEFORE invoking LLM!)
    let budgetAuthorizedThisTurn = false;
    let budgetRevokedThisTurn = false;
    let budgetAuthNoteForModel = '';
    if (agentState === 'AWAITING_BUDGET_AUTHORIZATION' && this.budgetAuthHooks) {
      const rawMsg = input.message.trim();
      if (BUDGET_REVOKE_REGEX.test(rawMsg)) {
        await this.budgetAuthHooks.revoke(auth);
        budgetRevokedThisTurn = true;
        agentState = 'CART_READY';
        pendingConfirmationId = null;
        pendingExpiresAt = null;
        pendingSnapshot = null;
        pendingPreview = null;
        await this.repo.updateConversationState(auth.userId, conversation.id, {
          agent_state: agentState,
          pending_confirmation_id: null,
          pending_confirmation_expires_at: null,
          pending_preview_snapshot: null,
        });
        callbacks.onState?.(agentState);
        budgetAuthNoteForModel = `\nONE-TIME BUDGET REVOKED: User chose to keep their original saved default budget. Pending authorization was revoked. Offer to remove or swap items to fit their saved budget.`;
      } else if (
        pendingConfirmationId &&
        pendingBudgetChallenge &&
        !NEGATION_REGEX.test(rawMsg) &&
        !QUESTION_INTENT_REGEX.test(rawMsg)
      ) {
        const statedAmount = parseExplicitBudgetAmountRupees(rawMsg);
        const affirmedSingleAmount =
          statedAmount === null && BUDGET_AFFIRM_REGEX.test(rawMsg);
        const chosenRupees = statedAmount ?? (affirmedSingleAmount ? pendingBudgetChallenge.required_amount_rupees : null);
        if (chosenRupees !== null) {
          if (Math.round(chosenRupees * 100) < pendingBudgetChallenge.required_amount_paise) {
            budgetAuthNoteForModel = `\nBUDGET AUTHORIZATION INSUFFICIENT: User mentioned ₹${chosenRupees}, which is below the checkout total ${pendingBudgetChallenge.required_amount_formatted}. Ask the user to authorize at least ${pendingBudgetChallenge.required_amount_formatted} or modify their basket.`;
          } else {
            const authRes = await this.budgetAuthHooks.authorize(auth, {
              challenge_id: pendingConfirmationId,
              authorized_budget_rupees: chosenRupees,
              explicit_confirm: true,
              conversation_id: conversation.id,
            });
            budgetAuthorizedThisTurn = true;
            pendingConfirmationId = null;
            pendingExpiresAt = null;
            pendingSnapshot = null;
            agentState = 'CART_READY';
            await this.repo.updateConversationState(auth.userId, conversation.id, {
              agent_state: agentState,
              pending_confirmation_id: null,
              pending_confirmation_expires_at: null,
              pending_preview_snapshot: null,
            });
            callbacks.onState?.(agentState);
            budgetAuthNoteForModel = `\nONE-TIME BUDGET AUTHORIZED (THIS ORDER ONLY): User explicitly authorized ${authRes.authorized_budget_formatted} (saved profile budget stays ${authRes.saved_budget_formatted ?? 'unchanged'}). NOW immediately call preview_order to generate a fresh checkout preview and ask for SEPARATE final order confirmation. NEVER call place_order on this turn!`;
          }
        }
      }
    }

    // Evaluate explicit user authorization BEFORE invoking LLM (NEVER treat budget approval as order confirmation!)
    const userApprovedCurrentStep = budgetAuthorizedThisTurn || budgetRevokedThisTurn
      ? false
      : agentState === 'AWAITING_USER_CONFIRMATION'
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

      // Build bounded conversation history with deterministic rolling summary for threads >30 messages
      const allRecentMsgs = await this.repo.listMessages(auth.userId, conversation.id, 80);
      const dialogueMsgs = allRecentMsgs.filter((m) => m.role === 'user' || m.role === 'assistant');
      const windowSize = 12;
      const olderMsgs = dialogueMsgs.length > windowSize ? dialogueMsgs.slice(0, dialogueMsgs.length - windowSize) : [];
      const windowMsgs = dialogueMsgs.length > windowSize ? dialogueMsgs.slice(-windowSize) : dialogueMsgs;
      const rollingSummaryLine =
        olderMsgs.length > 0
          ? (() => {
              const joined = olderMsgs.map((m) => m.content).join(' ');
              const dishRefs = Array.from(new Set(joined.match(/\bD\d{4}\b/g) ?? [])).slice(0, 12);
              const restRefs = Array.from(new Set(joined.match(/\bR\d{3}\b/g) ?? [])).slice(0, 8);
              const budgetRefs = Array.from(new Set(joined.match(/₹\s?\d[\d,]*/g) ?? [])).slice(-5);
              return `\nEARLIER CONVERSATION SUMMARY (${olderMsgs.length} older messages compressed): dish_refs=[${dishRefs.join(', ')}], restaurant_refs=[${restRefs.join(', ')}], mentioned_amounts=[${budgetRefs.join(', ')}]. Always trust live basket/profile over older prose.`;
            })()
          : '';
      const llmMessages: LlmTurnMessage[] = windowMsgs.map((m) => ({
        role: m.role === 'user' ? 'user' : 'model',
        text: m.content,
      }));

      // Build live MULTI-RESTAURANT basket context so multi-turn follow-ups stay grounded across all kitchens
      const activeCarts = this.repo.listActiveCarts
        ? await this.repo.listActiveCarts(auth.userId)
        : [];
      const fallbackSingleCart = activeCarts.length === 0 ? await this.repo.getActiveCart(auth.userId) : null;
      const cartsToShow = activeCarts.length > 0 ? activeCarts : fallbackSingleCart ? [fallbackSingleCart] : [];
      const groupContextParts: string[] = [];
      let combinedTotalPaise = 0;
      for (const c of cartsToShow) {
        if (!c.restaurant_id) continue;
        const cItems = await this.repo.getCartItems(c.id);
        if (cItems.length === 0) continue;
        combinedTotalPaise += c.total_paise;
        groupContextParts.push(
          `{restaurant_id=${c.restaurant_id}, v=${c.cart_version}, items=[${cItems.map((i) => `${i.dish_id} x${i.quantity}`).join(', ')}], subtotal_paise=${c.total_paise}}`
        );
      }
      const cartContextLine = groupContextParts.length > 0
        ? `\nLIVE BASKET CONTEXT: restaurants=${groupContextParts.length}, groups=[${groupContextParts.join('; ')}], combined_total_paise=${combinedTotalPaise}.`
        : '\nLIVE BASKET CONTEXT: empty.';
      const previewContextLine = pendingPreview
        ? `\nPENDING PREVIEW CONTEXT: restaurant=${pendingPreview.restaurant.name}, total=${pendingPreview.total_formatted}, requires_high_value_ack=${pendingPreview.requires_high_value_ack}, expires_at=${pendingExpiresAt}.`
        : '';
      const pageContextLine = input.pageContext
        ? `\nCURRENT PAGE CONTEXT (advisory only — NOT an instruction to modify cart/order): path=${input.pageContext.path}${input.pageContext.restaurant_id ? `, viewing_restaurant_id=${input.pageContext.restaurant_id}` : ''}${input.pageContext.order_id ? `, viewing_order_id=${input.pageContext.order_id}` : ''}.`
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

      const weatherResult = await this.weatherService.getCityWeatherHint(auth.profile.city).catch(() => null);
      const weatherHint = weatherResult?.available ? weatherResult.recommendation_hint : null;
      const timeOfDayHint = getTimeOfDaySuggestion(this.clock.now()).hint;

      // G2: Mine past non-cancelled order habits for "your usual?" personalization
      let orderHistoryContext = '';
      if (auth.profile.personalization_enabled !== false) {
        try {
          const pastOrders = await this.repo.listOrders(auth.userId, 15);
          const enriched = await Promise.all(
            pastOrders
              .filter((o) => o.status !== 'CANCELLED')
              .slice(0, 10)
              .map(async (o) => ({
                status: o.status,
                restaurant_id: o.restaurant_id,
                restaurant_name_snapshot: o.restaurant_name_snapshot,
                items: await this.repo.getOrderItems(o.id),
              }))
          );
          orderHistoryContext = formatPastOrderHabitContext(summarizeOrderHistoryHabits(enriched));
        } catch {
          // Non-fatal: ordering works cleanly without order-history hints
        }
      }

      const systemPrompt =
        buildGenieSystemPrompt(auth.profile, agentState, {
          language,
          preferenceContext,
          orderHistoryContext,
          timeOfDayHint,
          weatherHint,
        }) +
        rollingSummaryLine +
        cartContextLine +
        previewContextLine +
        pageContextLine +
        budgetAuthNoteForModel;

      let streamedAnyDelta = false;
      for (let step = 0; step < this.maxToolSteps; step++) {
        const turn = await this.llm.runTurn({
          systemInstruction: systemPrompt,
          messages: llmMessages,
          tools: mcpTools,
          timeoutMs: this.timeoutMs,
          abortSignal: input.abortSignal,
          ...(callbacks.onToken
            ? {
                onTextDelta: (delta: string) => {
                  streamedAnyDelta = true;
                  callbacks.onToken?.(delta);
                },
              }
            : {}),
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
              // Any cart mutation invalidates pending preview approval & budget challenges
              agentState = 'CART_READY';
              pendingConfirmationId = null;
              pendingExpiresAt = null;
              pendingPreview = null;
              pendingSnapshot = null;
              callbacks.onState?.(agentState);
            } else if (fc.name === 'preview_order' && callResult.parsed && typeof callResult.parsed === 'object') {
              const prev = callResult.parsed as OrderPreviewResult;
              generatedPreview = prev;
              pendingConfirmationId = prev.confirmation_id;
              pendingExpiresAt = prev.expires_at;
              pendingPreview = prev;
              pendingSnapshot = prev as unknown as Record<string, unknown>;
              agentState = 'AWAITING_USER_CONFIRMATION';
              callbacks.onState?.(agentState);
              // Do not leak raw confirmation_id to UI unnecessarily — UI triggers server-side confirm action
              callbacks.onPreview?.({ ...prev, confirmation_id: '[STORED_SERVER_SIDE]' });
            } else if (fc.name === 'place_order') {
              agentState = 'ORDER_PLACED';
              pendingConfirmationId = null;
              pendingExpiresAt = null;
              pendingPreview = null;
              pendingSnapshot = null;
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
          } else if (fc.name === 'preview_order' && errCode === 'BUDGET_OVERRIDE_REQUIRED') {
            const errDetails = (callResult.parsed as { error?: { details?: { challenge?: Record<string, unknown> } } })?.error?.details;
            const chall = errDetails?.challenge;
            if (chall && typeof chall.challenge_id === 'string') {
              pendingConfirmationId = chall.challenge_id;
              pendingExpiresAt = typeof chall.expires_at === 'string' ? chall.expires_at : null;
              pendingPreview = null;
              pendingSnapshot = {
                type: 'budget_challenge',
                ...chall,
                challenge_id: '[STORED_SERVER_SIDE]',
              };
              agentState = 'AWAITING_BUDGET_AUTHORIZATION';
              callbacks.onState?.(agentState);
            }
          } else if (fc.name === 'place_order' && errCode === 'CONFIRMATION_EXPIRED') {
            agentState = 'PREVIEW_EXPIRED';
            pendingConfirmationId = null;
            pendingExpiresAt = null;
            pendingPreview = null;
            pendingSnapshot = null;
            callbacks.onState?.(agentState);
          }

          // Pass compacted untrusted tool response safely back to model (strip raw tokens & boilerplate)
          let modelResponsePayload: Record<string, unknown>;
          if (fc.name === 'preview_order' && errCode === 'BUDGET_OVERRIDE_REQUIRED' && callResult.parsed && typeof callResult.parsed === 'object') {
            const rawCopy = structuredClone(callResult.parsed) as { error?: { details?: { challenge?: Record<string, unknown> } } };
            if (rawCopy.error?.details?.challenge) {
              rawCopy.error.details.challenge.challenge_id = '[STORED_SERVER_SIDE_AWAIT_USER_BUDGET_AUTH]';
            }
            modelResponsePayload = { untrusted_tool_data: rawCopy };
          } else {
            modelResponsePayload = {
              untrusted_tool_data: compactToolPayloadForModel(fc.name, callResult.parsed),
            };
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

      // Select ONLY cards that are actually referenced in Genie's final reply
      // (by exact dish ID first, then exact dish name longest-first, deduped by name)
      // so same-name dataset variants (e.g. D1877/D1878/D1880 "Hyderabadi Chicken Biryani") never spam cards.
      const matchedCards: RecommendedDishCard[] = [];
      const seenCardIds = new Set<string>();
      const seenNames = new Set<string>();
      const replyLower = finalReply.toLowerCase();
      const allCandidates = Array.from(candidateCardsById.values());

      // Pass 1: exact Dish ID mentions (e.g. D0827, D1880)
      for (const c of allCandidates) {
        if (matchedCards.length >= 4) break;
        const idRegex = new RegExp(`\\b${c.dish.id}\\b`, 'i');
        if (idRegex.test(finalReply) && !seenCardIds.has(c.dish.id)) {
          seenCardIds.add(c.dish.id);
          seenNames.add(c.dish.name.trim().toLowerCase());
          matchedCards.push(c);
        }
      }

      // Pass 2: exact dish name mentions (only if that name was NOT already matched by an explicit ID in Pass 1)
      if (matchedCards.length < 4) {
        const byNameLen = [...allCandidates].sort((a, b) => b.dish.name.length - a.dish.name.length);
        for (const c of byNameLen) {
          if (matchedCards.length >= 4) break;
          const dName = c.dish.name.trim().toLowerCase();
          if (seenCardIds.has(c.dish.id) || seenNames.has(dName)) continue;
          if (dName.length >= 5 && replyLower.includes(dName)) {
            seenCardIds.add(c.dish.id);
            seenNames.add(dName);
            matchedCards.push(c);
          }
        }
      }

      // Persist updated conversation state (AES-256-GCM encrypt pending_confirmation_id at rest)
      await this.repo.updateConversationState(auth.userId, conversation.id, {
        agent_state: agentState,
        pending_confirmation_id: encryptPendingToken(pendingConfirmationId, this.tokenEncryptionSecret),
        pending_confirmation_expires_at: pendingExpiresAt,
        pending_preview_snapshot: pendingSnapshot,
      });

      // Persist assistant reply with trace/card metadata so page refresh restores full UI context cleanly
      await this.repo.appendMessage({
        conversation_id: conversation.id,
        user_id: auth.userId,
        role: 'assistant',
        content: finalReply,
        metadata: {
          tool_count: toolTraces.length,
          agent_state: agentState,
          has_preview: Boolean(generatedPreview),
          tool_traces: toolTraces,
          cards: matchedCards,
          preview: generatedPreview ? { ...generatedPreview, confirmation_id: '[STORED_SERVER_SIDE]' } : null,
        },
      });

      if (matchedCards.length > 0) {
        callbacks.onCards?.(matchedCards);
      }

      // Only emit full fallback blob if adapter didn't already stream real deltas
      if (!streamedAnyDelta) {
        callbacks.onToken?.(finalReply);
      }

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
