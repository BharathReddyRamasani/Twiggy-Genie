import type {
  AgentState,
  Diet,
  Dish,
  OrderGroupStatus,
  OrderStatus,
  OrderStatusEventView,
  Profile,
  Restaurant,
  ToolTraceEvent,
  UserPreference,
} from '@twiggy/contracts';

export interface AuthContext {
  userId: string;
  accessToken: string;
  profile: Profile;
}

export interface RestaurantFilter {
  city?: string;
  cuisine?: string;
  minRating?: number;
  includeClosed?: boolean;
  limit?: number;
  offset?: number;
}

export interface DishFilter {
  restaurantIds?: string[];
  query?: string;
  maxPricePaise?: number;
  minSpiceLevel?: number;
  maxSpiceLevel?: number;
  availableOnly?: boolean;
}

export interface StoredCart {
  id: string;
  user_id: string;
  restaurant_id: string | null;
  status: 'active' | 'saved' | 'ordered' | 'cleared';
  cart_version: number;
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  total_paise: number;
}

export interface StoredCartItem {
  id: string;
  cart_id: string;
  dish_id: string;
  quantity: number;
  unit_price_paise: number;
  notes: string | null;
}

export interface StoredConfirmation {
  id: string;
  user_id: string;
  cart_id: string;
  cart_version: number;
  restaurant_id: string;
  token_hash: string;
  cart_snapshot: {
    items: Array<{
      dish_id: string;
      dish_name: string;
      quantity: number;
      unit_price_paise: number;
    }>;
  };
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  total_paise: number;
  eta_minutes: number;
  eta_is_approximate: boolean;
  delivery_address_snapshot: string;
  delivery_city_snapshot: string;
  requires_high_value_ack: boolean;
  high_value_acknowledged: boolean;
  expires_at: string;
  consumed_at: string | null;
  invalidated_at: string | null;
  order_id: string | null;
}

export interface StoredOrder {
  id: string;
  order_group_id?: string | null;
  user_id: string;
  restaurant_id: string;
  restaurant_name_snapshot: string;
  status: OrderStatus;
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  total_paise: number;
  delivery_address_snapshot: string;
  delivery_city_snapshot: string;
  eta_minutes: number;
  eta_is_approximate: boolean;
  cancellation_reason: string | null;
  next_transition_at: string | null;
  placed_at: string;
  updated_at: string;
}

export interface StoredOrderGroup {
  id: string;
  user_id: string;
  status: OrderGroupStatus;
  restaurant_count: number;
  item_count: number;
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  total_paise: number;
  currency: string;
  delivery_address_snapshot: string;
  delivery_city_snapshot: string;
  metadata: Record<string, unknown>;
  placed_at: string;
  updated_at: string;
}

export interface CheckoutConfirmationCartRef {
  cart_id: string;
  cart_version: number;
  restaurant_id: string;
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  total_paise: number;
  eta_minutes: number;
  eta_is_approximate: boolean;
  items: Array<{
    dish_id: string;
    dish_name: string;
    quantity: number;
    unit_price_paise: number;
  }>;
}

export interface StoredBudgetAuthorization {
  id: string;
  user_id: string;
  token_hash: string;
  basket_fingerprint: string;
  cart_ids: string[];
  profile_budget_paise_snapshot: number | null;
  required_amount_paise: number;
  authorized_budget_paise: number | null;
  currency: string;
  status: 'pending' | 'authorized' | 'consumed' | 'invalidated' | 'expired';
  authorization_source: 'rest_ui' | 'genie_chat' | null;
  conversation_id: string | null;
  expires_at: string;
  authorized_at: string | null;
  consumed_at: string | null;
  invalidated_at: string | null;
  order_group_id: string | null;
}

export interface StoredCheckoutConfirmation {
  id: string;
  user_id: string;
  token_hash: string;
  cart_ids: string[];
  cart_refs: CheckoutConfirmationCartRef[];
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  total_paise: number;
  delivery_address_snapshot: string;
  delivery_city_snapshot: string;
  requires_high_value_ack: boolean;
  high_value_acknowledged: boolean;
  budget_authorization_id?: string | null;
  profile_policy_version?: number | null;
  basket_revision?: string | null;
  expires_at: string;
  consumed_at: string | null;
  invalidated_at: string | null;
  order_group_id: string | null;
}

export type PlaceOrderGroupRpcResult =
  | { ok: true; order_group: StoredOrderGroup; orders: StoredOrder[] }
  | { ok: false; code: string; message: string; total_paise?: number; order_group_id?: string };

export type CancelOrderGroupRpcResult =
  | { ok: true; order_group: StoredOrderGroup; orders: StoredOrder[] }
  | {
      ok: false;
      code: string;
      message: string;
      cancellable_orders?: Array<{ id: string; restaurant_name: string; status: OrderStatus }>;
      non_cancellable_orders?: Array<{ id: string; restaurant_name: string; status: OrderStatus }>;
    };

export interface StoredOrderItem {
  id: string;
  order_id: string;
  dish_id: string;
  dish_name_snapshot: string;
  quantity: number;
  unit_price_paise: number;
  line_total_paise: number;
  notes: string | null;
}

export type PlaceOrderRpcResult =
  | { ok: true; order: StoredOrder }
  | { ok: false; code: string; message: string; total_paise?: number; order_id?: string };

export type CancelOrderRpcResult =
  | { ok: true; order: StoredOrder }
  | { ok: false; code: string; message: string; status?: OrderStatus };

export interface StoredConversation {
  id: string;
  user_id: string;
  title: string;
  agent_state: AgentState;
  pending_confirmation_id: string | null;
  pending_confirmation_expires_at: string | null;
  pending_preview_snapshot: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface StoredMessage {
  id: string;
  conversation_id: string;
  user_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface CommerceRepository {
  // Profiles
  getProfile(userId: string): Promise<Profile | null>;
  upsertProfile(input: {
    id: string;
    full_name: string;
    city: string;
    delivery_address: string;
    delivery_lat: number | null;
    delivery_lng: number | null;
    diet: Diet;
    diet_enforcement_mode?: 'strict' | 'preference';
    allergens: string[];
    default_budget_paise: number | null;
    is_eval_user?: boolean;
  }): Promise<Profile>;

  // Catalogue
  listRestaurants(filter: RestaurantFilter): Promise<Restaurant[]>;
  getRestaurantById(id: string): Promise<Restaurant | null>;
  listDishesByRestaurants(filter: DishFilter): Promise<Dish[]>;
  getDishById(id: string): Promise<Dish | null>;
  getDishesByIds(ids: string[]): Promise<Dish[]>;

  // Cart (multi-restaurant active carts + legacy single-cart compatibility)
  getActiveCart(userId: string): Promise<StoredCart | null>;
  listActiveCarts?(userId: string): Promise<StoredCart[]>;
  getActiveCartForRestaurant?(userId: string, restaurantId: string): Promise<StoredCart | null>;
  clearRestaurantCart?(userId: string, restaurantId: string): Promise<StoredCart | null>;
  listSavedCarts(userId: string): Promise<Array<{ cart: StoredCart; item_count: number }>>;
  getCartItems(cartId: string): Promise<StoredCartItem[]>;
  createOrGetActiveCart(userId: string, restaurantId: string): Promise<StoredCart>;
  upsertCartItem(input: {
    cartId: string;
    dishId: string;
    quantity: number;
    unitPricePaise: number;
    notes: string | null;
  }): Promise<StoredCartItem>;
  updateCartItemQuantity(
    userId: string,
    itemId: string,
    quantity: number,
    notes?: string
  ): Promise<{ cart: StoredCart; removed: boolean }>;
  removeCartItem(userId: string, itemId: string): Promise<StoredCart>;
  clearCart(userId: string): Promise<StoredCart | null>;
  replaceCartRestaurant(userId: string, newRestaurantId: string): Promise<StoredCart>;
  restoreSavedCart?(
    userId: string,
    restaurantId: string
  ): Promise<
    | { ok: true; cart: StoredCart }
    | { ok: false; code: string; message: string }
  >;
  reserveCartIdempotencyKey?(input: {
    userId: string;
    operation: string;
    idempotencyKey: string;
    requestFingerprint: string;
  }): Promise<{ acquired: true } | { acquired: false; existing: { request_fingerprint: string; response_payload: unknown } }>;
  releaseCartIdempotencyKey?(userId: string, operation: string, idempotencyKey: string): Promise<void>;
  getCartIdempotencyRecord?(
    userId: string,
    operation: string,
    idempotencyKey: string
  ): Promise<{ request_fingerprint: string; response_payload: unknown } | null>;
  saveCartIdempotencyRecord?(input: {
    userId: string;
    operation: string;
    idempotencyKey: string;
    requestFingerprint: string;
    responsePayload: unknown;
  }): Promise<{ inserted: boolean; existing?: { request_fingerprint: string; response_payload: unknown } }>;
  saveCartTotals(
    cartId: string,
    totals: {
      subtotal_paise: number;
      delivery_fee_paise: number;
      tax_paise: number;
      total_paise: number;
    },
    incrementVersion: boolean
  ): Promise<StoredCart>;

  // Confirmations & One-Time Budget Authorizations
  invalidateCartConfirmations(cartId: string): Promise<void>;
  invalidateAllUserConfirmations?(userId: string): Promise<void>;
  createConfirmation(
    data: Omit<StoredConfirmation, 'id' | 'consumed_at' | 'invalidated_at' | 'order_id'>
  ): Promise<StoredConfirmation>;
  getConfirmationByHash(tokenHash: string): Promise<StoredConfirmation | null>;
  createCheckoutConfirmation?(
    data: Omit<StoredCheckoutConfirmation, 'id' | 'consumed_at' | 'invalidated_at' | 'order_group_id'> & {
      ttl_seconds?: number;
    }
  ): Promise<StoredCheckoutConfirmation>;
  getCheckoutConfirmationByHash?(tokenHash: string): Promise<StoredCheckoutConfirmation | null>;
  createBudgetAuthorizationChallenge?(input: {
    user_id: string;
    token_hash: string;
    basket_fingerprint: string;
    cart_ids: string[];
    profile_budget_paise_snapshot: number | null;
    required_amount_paise: number;
    conversation_id?: string | null;
    ttl_seconds: number;
  }): Promise<StoredBudgetAuthorization>;
  getBudgetAuthorizationByHash?(tokenHash: string): Promise<StoredBudgetAuthorization | null>;
  getBudgetAuthorizationById?(id: string): Promise<StoredBudgetAuthorization | null>;
  findActiveAuthorizedBudget?(input: {
    userId: string;
    basketFingerprint: string;
    profileBudgetPaise: number | null;
  }): Promise<StoredBudgetAuthorization | null>;
  authorizeBudgetChallenge?(input: {
    userId: string;
    tokenHash: string;
    authorizedBudgetPaise: number;
    source: 'rest_ui' | 'genie_chat';
    conversationId?: string | null;
  }): Promise<
    | { ok: true; authorization: StoredBudgetAuthorization }
    | { ok: false; code: string; message: string }
  >;
  invalidateUserBudgetAuthorizations?(userId: string): Promise<void>;

  // Orders (atomic RPCs)
  placeOrderFromConfirmation(input: {
    userId: string;
    tokenHash: string;
    highValueAcknowledged: boolean;
    simulatorIntervalSeconds: number;
    withinOpenHours: boolean;
  }): Promise<PlaceOrderRpcResult>;
  placeOrderGroupFromConfirmation?(input: {
    userId: string;
    tokenHash: string;
    highValueAcknowledged: boolean;
    simulatorIntervalSeconds: number;
    openRestaurantIds: string[];
  }): Promise<PlaceOrderGroupRpcResult>;
  listOrderGroups?(userId: string, limit?: number): Promise<StoredOrderGroup[]>;
  getOrderGroupById?(orderGroupId: string): Promise<StoredOrderGroup | null>;
  getOrdersByGroupId?(orderGroupId: string): Promise<StoredOrder[]>;
  updateOrderGroupStatus?(orderGroupId: string, status: OrderGroupStatus): Promise<void>;
  cancelOrderGroup?(userId: string, orderGroupId: string, reason: string): Promise<CancelOrderGroupRpcResult>;
  listOrders(userId: string, limit?: number): Promise<StoredOrder[]>;
  getOrderById(orderId: string): Promise<StoredOrder | null>;
  getOrderItems(orderId: string): Promise<StoredOrderItem[]>;
  getOrderStatusEvents(orderId: string): Promise<OrderStatusEventView[]>;
  advanceOrderStatus(orderId: string, simulatorIntervalSeconds: number): Promise<StoredOrder | null>;
  listDueOrderIds(limit?: number): Promise<string[]>;
  cancelOrder(userId: string, orderId: string, reason: string): Promise<CancelOrderRpcResult>;

  // Conversations & Agent traces
  listConversations(userId: string): Promise<StoredConversation[]>;
  getConversation(userId: string, conversationId: string): Promise<StoredConversation | null>;
  deleteConversation(userId: string, conversationId: string): Promise<boolean>;
  createConversation(userId: string, title?: string): Promise<StoredConversation>;
  updateConversationState(
    userId: string,
    conversationId: string,
    patch: Partial<
      Pick<
        StoredConversation,
        | 'title'
        | 'agent_state'
        | 'pending_confirmation_id'
        | 'pending_confirmation_expires_at'
        | 'pending_preview_snapshot'
      >
    >
  ): Promise<StoredConversation>;
  listMessages(userId: string, conversationId: string, limit?: number): Promise<StoredMessage[]>;
  appendMessage(input: {
    conversation_id: string;
    user_id: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    metadata?: Record<string, unknown>;
  }): Promise<StoredMessage>;
  recordToolEvent(
    userId: string,
    conversationId: string | null,
    event: ToolTraceEvent
  ): Promise<void>;
  listToolEvents(userId: string, conversationId: string): Promise<ToolTraceEvent[]>;

  // Persistent AI Preference Memory (Feature 1)
  listUserPreferences(userId: string): Promise<UserPreference[]>;
  upsertUserPreference(input: {
    userId: string;
    preferenceKey: string;
    preferenceValue: unknown;
    source: 'explicit' | 'inferred';
    confidence: number;
  }): Promise<UserPreference>;
  deleteUserPreference(userId: string, preferenceKey: string): Promise<boolean>;
  setPersonalizationEnabled(userId: string, enabled: boolean): Promise<void>;
}
