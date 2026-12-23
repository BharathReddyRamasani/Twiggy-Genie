import type {
  ActiveBudgetAuthorizationView,
  CartView,
  Diet,
  OrderGroupView,
  OrderPreviewResult,
  OrderView,
  Profile,
  RestaurantSearchResult,
  DishSummary,
  ToolTraceEvent,
  AgentState,
  PageContext,
  SavedCartSummary,
  UpdateProfileInput,
  UserPreference,
  PreferenceSource,
} from '@twiggy/contracts';

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
  }
}

async function apiFetch<T>(
  path: string,
  token: string | null,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...((options.headers as Record<string, string> | undefined) ?? {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const errObj = (json as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null)?.error;
    throw new ApiError(
      errObj?.code ?? `HTTP_${res.status}`,
      errObj?.message ?? `Request failed (${res.status})`,
      res.status,
      errObj?.details
    );
  }
  return json as T;
}

export const api = {
  health: () =>
    apiFetch<{ status: string; auth_mode: string; llm_configured: boolean; mcp_endpoint: string }>(
      '/health',
      null
    ),

  createEvalSession: (body: { diet: Diet; allergens: string[]; city: string; budget?: number }) =>
    apiFetch<{ token: string }>('/api/eval/token', null, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  signup: (body: {
    email: string;
    password: string;
    full_name: string;
    city: string;
    diet: Diet;
    allergens: string[];
    budget?: number;
  }) =>
    apiFetch<{
      token?: string;
      profile: Profile;
      email_confirmation_required?: boolean;
      message?: string;
    }>('/api/auth/signup', null, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getProfile: (token: string) => apiFetch<Profile>('/api/profile', token),

  updateProfile: (token: string, input: UpdateProfileInput) =>
    apiFetch<Profile>('/api/profile', token, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  searchRestaurants: (
    token: string,
    params: {
      city?: string;
      cuisine?: string;
      query?: string;
      max_price?: number;
      min_rating?: number;
      max_delivery_eta_minutes?: number;
      include_closed?: boolean;
      limit?: number;
    }
  ) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') sp.set(k, String(v));
    }
    const qs = sp.toString();
    return apiFetch<{
      city: string;
      restaurants: RestaurantSearchResult[];
      total_matching_restaurants: number;
      disclaimer: string;
    }>(`/api/restaurants${qs ? `?${qs}` : ''}`, token);
  },

  getMenu: (token: string, restaurantId: string, includeIneligible = true) =>
    apiFetch<{
      restaurant: {
        id: string;
        name: string;
        city: string;
        cuisine: string;
        description_untrusted: string;
        rating: number | null;
        hours: { open_hours: string; accepts_orders: boolean; status_label: string };
        eta: { eta_minutes: number; eta_is_approximate: boolean; label: string };
      };
      items: DishSummary[];
      excluded_count: number;
      disclaimer: string;
    }>(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu?include_ineligible=${includeIneligible}`, token),

  getCart: (token: string) => apiFetch<CartView>('/api/cart', token),

  addToCart: (
    token: string,
    body: { dish_id: string; quantity?: number; notes?: string; replace_cart?: boolean }
  ) =>
    apiFetch<CartView>('/api/cart/items', token, {
      method: 'POST',
      body: JSON.stringify({ quantity: 1, ...body }),
    }),

  updateCartItem: (token: string, itemId: string, quantity: number) =>
    apiFetch<CartView>(`/api/cart/items/${encodeURIComponent(itemId)}`, token, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    }),

  removeCartItem: (token: string, itemId: string) =>
    apiFetch<CartView>(`/api/cart/items/${encodeURIComponent(itemId)}`, token, {
      method: 'DELETE',
    }),

  clearCart: (token: string) => apiFetch<CartView>('/api/cart', token, { method: 'DELETE' }),

  clearRestaurantGroup: (token: string, restaurantId: string) =>
    apiFetch<CartView>(`/api/cart/groups/${encodeURIComponent(restaurantId)}`, token, { method: 'DELETE' }),

  listSavedCarts: (token: string) => apiFetch<SavedCartSummary[]>('/api/cart/saved', token),

  switchCartRestaurant: (token: string, restaurantId: string) =>
    apiFetch<CartView>('/api/cart/switch', token, {
      method: 'POST',
      body: JSON.stringify({ restaurant_id: restaurantId }),
    }),

  previewOrder: (
    token: string,
    body: { delivery_address?: string; explicit_budget_rupees?: number; restaurant_ids?: string[] } = {}
  ) =>
    apiFetch<OrderPreviewResult>('/api/orders/preview', token, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  authorizeCheckoutBudget: (
    token: string,
    body: { challenge_id: string; authorized_budget_rupees: number; explicit_confirm: true }
  ) =>
    apiFetch<ActiveBudgetAuthorizationView>('/api/checkout/budget-authorizations', token, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  revokeCheckoutBudget: (token: string) =>
    apiFetch<{ revoked: boolean }>('/api/checkout/budget-authorizations', token, {
      method: 'DELETE',
    }),

  placeOrder: (token: string, confirmationId: string, highValueAcknowledged = false) =>
    apiFetch<OrderView | OrderGroupView>('/api/orders', token, {
      method: 'POST',
      body: JSON.stringify({
        confirmation_id: confirmationId,
        high_value_acknowledged: highValueAcknowledged,
      }),
    }),

  listOrders: (token: string) => apiFetch<OrderView[]>('/api/orders', token),

  listOrderGroups: (token: string) => apiFetch<OrderGroupView[]>('/api/order-groups', token),

  trackOrder: (token: string, orderId: string) =>
    apiFetch<OrderView | OrderGroupView>(`/api/orders/${encodeURIComponent(orderId)}`, token),

  cancelOrder: (token: string, orderId: string, reason?: string) =>
    apiFetch<OrderView | OrderGroupView>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, token, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  cancelOrderGroup: (token: string, groupId: string, reason?: string) =>
    apiFetch<OrderGroupView>(`/api/order-groups/${encodeURIComponent(groupId)}/cancel`, token, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  agentStatus: () => apiFetch<{ configured: boolean }>('/api/agent/status', null),

  listConversations: (token: string) =>
    apiFetch<
      Array<{
        id: string;
        title: string;
        agent_state: AgentState;
        pending_preview_snapshot: OrderPreviewResult | null;
        pending_confirmation_expires_at: string | null;
        created_at: string;
        updated_at: string;
      }>
    >('/api/agent/conversations', token),

  createConversation: (token: string, title?: string) =>
    apiFetch<{
      id: string;
      title: string;
      agent_state: AgentState;
      created_at: string;
      updated_at: string;
    }>('/api/agent/conversations', token, {
      method: 'POST',
      body: JSON.stringify(title ? { title } : {}),
    }),

  getConversation: (token: string, conversationId: string) =>
    apiFetch<{
      conversation: {
        id: string;
        title: string;
        agent_state: AgentState;
        pending_preview_snapshot: OrderPreviewResult | null;
        pending_confirmation_expires_at: string | null;
        created_at: string;
        updated_at: string;
      };
      messages: Array<{
        id: string;
        role: 'user' | 'assistant' | 'system';
        content: string;
        metadata?: {
          tool_traces?: ToolTraceEvent[];
          cards?: Array<{ restaurant_name: string; dish: DishSummary; accepts_orders: boolean }>;
          preview?: OrderPreviewResult | null;
        };
        created_at: string;
      }>;
      tool_events: ToolTraceEvent[];
    }>(`/api/agent/conversations/${encodeURIComponent(conversationId)}`, token),

  deleteConversation: (token: string, conversationId: string) =>
    apiFetch<{ deleted: boolean; id: string }>(
      `/api/agent/conversations/${encodeURIComponent(conversationId)}`,
      token,
      { method: 'DELETE' }
    ),

  getPreferences: (token: string) =>
    apiFetch<{ personalization_enabled: boolean; preferences: UserPreference[] }>('/api/preferences', token),

  upsertPreference: (
    token: string,
    body: { preference_key: string; preference_value: unknown; source?: PreferenceSource; confidence?: number }
  ) =>
    apiFetch<UserPreference>('/api/preferences', token, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  deletePreference: (token: string, key: string) =>
    apiFetch<{ deleted: boolean }>(`/api/preferences/${encodeURIComponent(key)}`, token, {
      method: 'DELETE',
    }),

  setPersonalizationEnabled: (token: string, enabled: boolean) =>
    apiFetch<{ personalization_enabled: boolean }>('/api/preferences/settings', token, {
      method: 'PATCH',
      body: JSON.stringify({ personalization_enabled: enabled }),
    }),

  subscribeOrderEvents: (
    token: string,
    orderId: string,
    handlers: {
      onUpdate: (ev: { orderId: string; status: string; updatedAt: string; reason?: string }) => void;
      onOpen?: () => void;
      onError?: () => void;
    }
  ): (() => void) => {
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/orders/${encodeURIComponent(orderId)}/events`, {
          headers: {
            Accept: 'text/event-stream',
            Authorization: `Bearer ${token}`,
          },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          handlers.onError?.();
          return;
        }
        handlers.onOpen?.();
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const frames = buf.split('\n\n');
          buf = frames.pop() ?? '';
          for (const frame of frames) {
            let evName = '';
            let data = '';
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) evName = line.slice(6).trim();
              else if (line.startsWith('data:')) data += line.slice(5).trim();
            }
            if (evName === 'order.status.updated' && data) {
              try {
                handlers.onUpdate(JSON.parse(data));
              } catch {
                // ignore malformed frame
              }
            }
          }
        }
      } catch {
        if (!controller.signal.aborted) handlers.onError?.();
      }
    })();
    return () => controller.abort();
  },

  streamAgentChat: async (
    token: string,
    payload: { conversation_id?: string; message: string; page_context?: PageContext },
    handlers: {
      onState?: (state: AgentState) => void;
      onToolTrace?: (trace: ToolTraceEvent) => void;
      onPreview?: (preview: OrderPreviewResult) => void;
      onCards?: (cards: Array<{ restaurant_name: string; dish: DishSummary; accepts_orders: boolean }>) => void;
      onToken?: (delta: string) => void;
      onDone?: (data: {
        conversation_id: string;
        agent_state: AgentState;
        reply: string;
        tool_traces: ToolTraceEvent[];
        preview: OrderPreviewResult | null;
        cards?: Array<{ restaurant_name: string; dish: DishSummary; accepts_orders: boolean }>;
      }) => void;
      onError?: (err: { code: string; message: string }) => void;
    },
    options?: { signal?: AbortSignal }
  ): Promise<void> => {
    const res = await fetch(`${API_BASE}/api/agent/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
      signal: options?.signal,
    });

    if (!res.ok || !res.body) {
      const txt = await res.text();
      let code = `HTTP_${res.status}`;
      let msg = txt || 'Failed to connect to Genie.';
      try {
        const parsed = JSON.parse(txt) as { error?: { code?: string; message?: string } };
        if (parsed.error?.code) code = parsed.error.code;
        if (parsed.error?.message) msg = parsed.error.message;
      } catch {
        // leave raw message
      }
      handlers.onError?.({ code, message: msg });
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        const lines = block.split('\n');
        let eventName = 'message';
        let dataLine = '';
        for (const line of lines) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        try {
          const parsed = JSON.parse(dataLine);
          if (eventName === 'state') handlers.onState?.(parsed.state);
          else if (eventName === 'tool_trace') handlers.onToolTrace?.(parsed);
          else if (eventName === 'preview') handlers.onPreview?.(parsed);
          else if (eventName === 'cards') handlers.onCards?.(parsed.cards ?? []);
          else if (eventName === 'token') handlers.onToken?.(parsed.delta);
          else if (eventName === 'done') handlers.onDone?.(parsed);
          else if (eventName === 'error') handlers.onError?.(parsed);
        } catch {
          // ignore malformed partial frame
        }
      }
    }
  },
};
