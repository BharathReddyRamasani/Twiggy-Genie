import { z } from 'zod';

// =============================================================================
// Core Enums & Constants (Exact challenge contract)
// =============================================================================

export const SUPPORTED_DIETS = ['veg', 'nonveg', 'jain', 'eggetarian'] as const;
export const DietSchema = z.enum(SUPPORTED_DIETS);
export type Diet = z.infer<typeof DietSchema>;

export const DISH_VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;
export const DishVegTypeSchema = z.enum(DISH_VEG_TYPES);
export type DishVegType = z.infer<typeof DishVegTypeSchema>;

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export const OrderStatusSchema = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export const ACTIVE_ORDER_LIFECYCLE = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;

export const AGENT_STATES = [
  'IDLE',
  'COLLECTING_ITEMS',
  'CART_READY',
  'PREVIEW_CREATED',
  'AWAITING_USER_CONFIRMATION',
  'AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT',
  'ORDER_PLACED',
  'PREVIEW_EXPIRED',
  'ACTION_FAILED',
] as const;
export const AgentStateSchema = z.enum(AGENT_STATES);
export type AgentState = z.infer<typeof AgentStateSchema>;

export const CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
] as const;
export type SupportedCity = (typeof CITIES)[number];

export const MCP_TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

// =============================================================================
// Auth, Profile & Eval Token Contract
// =============================================================================

export const ProfileSchema = z.object({
  id: z.string().uuid(),
  full_name: z.string(),
  city: z.string().min(1),
  delivery_address: z.string(),
  delivery_lat: z.number().min(-90).max(90).nullable(),
  delivery_lng: z.number().min(-180).max(180).nullable(),
  diet: DietSchema,
  allergens: z.array(z.string()),
  default_budget_paise: z.number().int().positive().nullable(),
  personalization_enabled: z.boolean().optional(),
  is_eval_user: z.boolean().optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});
export type Profile = z.infer<typeof ProfileSchema>;

export const SupportedLanguageSchema = z.enum(['en', 'hi', 'hinglish']);
export type SupportedLanguage = z.infer<typeof SupportedLanguageSchema>;

export const PreferenceSourceSchema = z.enum(['explicit', 'inferred']);
export type PreferenceSource = z.infer<typeof PreferenceSourceSchema>;

export const UserPreferenceSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().uuid(),
  preference_key: z.string().min(1).max(80),
  preference_value: z.unknown(),
  source: PreferenceSourceSchema,
  confidence: z.number().min(0).max(1),
  last_confirmed_at: z.string().nullable(),
  expires_at: z.string().nullable(),
  is_active: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type UserPreference = z.infer<typeof UserPreferenceSchema>;

export const UpsertPreferenceInputSchema = z.object({
  preference_key: z.string().trim().min(1).max(80),
  preference_value: z.unknown(),
  source: PreferenceSourceSchema.optional().default('explicit'),
  confidence: z.number().min(0).max(1).optional().default(1),
});
export type UpsertPreferenceInput = z.infer<typeof UpsertPreferenceInputSchema>;

export const PreferenceSettingsInputSchema = z.object({
  personalization_enabled: z.boolean(),
});

export const UpdateProfileInputSchema = z.object({
  full_name: z.string().trim().min(1).max(120).optional(),
  city: z.string().trim().min(1).max(80).optional(),
  delivery_address: z.string().trim().max(300).optional(),
  delivery_lat: z.number().min(-90).max(90).nullable().optional(),
  delivery_lng: z.number().min(-180).max(180).nullable().optional(),
  diet: DietSchema.optional(),
  allergens: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  default_budget_rupees: z.number().positive().max(100000).nullable().optional(),
  default_budget_paise: z.number().int().positive().max(10000000).nullable().optional(),
});
export type UpdateProfileInput = z.infer<typeof UpdateProfileInputSchema>;

// Exact challenge contract: POST /api/eval/token
export const EvalTokenRequestSchema = z.object({
  diet: DietSchema,
  allergens: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  city: z.string().trim().min(1).max(80),
  budget: z.number().positive().max(100000).optional(),
});
export type EvalTokenRequest = z.infer<typeof EvalTokenRequestSchema>;

export const EvalTokenResponseSchema = z.object({
  token: z.string().min(1),
});
export type EvalTokenResponse = z.infer<typeof EvalTokenResponseSchema>;

// =============================================================================
// Catalogue Models
// =============================================================================

export const RestaurantSchema = z.object({
  id: z.string(),
  source_id: z.string(),
  name: z.string(),
  description: z.string(),
  city: z.string(),
  cuisine: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int().nullable(),
});
export type Restaurant = z.infer<typeof RestaurantSchema>;

export const DishSchema = z.object({
  id: z.string(),
  source_id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  veg_type: DishVegTypeSchema.nullable(),
  jain_friendly: z.boolean().nullable(),
  spice_level: z.number().int().min(0).max(5).nullable(),
  allergens: z.array(z.string()).nullable(),
  price_paise: z.number().int().positive(),
  prep_minutes: z.number().int().nonnegative(),
  rating: z.number().nullable(),
  is_available: z.boolean(),
});
export type Dish = z.infer<typeof DishSchema>;

// =============================================================================
// Exact 8 MCP Tool Input Schemas
// =============================================================================

export const SearchRestaurantsInputSchema = z.object({
  city: z.string().trim().min(1).max(80).optional(),
  cuisine: z.string().trim().min(1).max(80).optional(),
  query: z.string().trim().max(200).optional(),
  max_price: z.number().positive().max(100000).optional().describe('Maximum dish price in INR rupees'),
  min_rating: z.number().min(0).max(5).optional(),
  max_delivery_eta_minutes: z.number().int().positive().max(180).optional(),
  min_spice_level: z.number().int().min(0).max(5).optional(),
  max_spice_level: z.number().int().min(0).max(5).optional(),
  include_closed: z.boolean().optional().default(true),
  limit: z.number().int().min(1).max(30).optional().default(10),
  offset: z.number().int().min(0).optional().default(0),
});
export type SearchRestaurantsInput = z.infer<typeof SearchRestaurantsInputSchema>;

export const GetMenuInputSchema = z.object({
  restaurant_id: z.string().trim().min(1).max(64),
  query: z.string().trim().max(200).optional(),
  include_ineligible: z.boolean().optional().default(false),
  limit: z.number().int().min(1).max(100).optional().default(50),
  offset: z.number().int().min(0).optional().default(0),
});
export type GetMenuInput = z.infer<typeof GetMenuInputSchema>;

export const AddToCartInputSchema = z.object({
  dish_id: z.string().trim().min(1).max(64),
  quantity: z.number().int().min(1).max(50).default(1),
  notes: z.string().trim().max(250).optional(),
  replace_cart: z.boolean().optional().default(false),
  explicit_budget_rupees: z.number().positive().max(100000).optional(),
});
export type AddToCartInput = z.infer<typeof AddToCartInputSchema>;

export const ViewCartInputSchema = z.object({});
export type ViewCartInput = z.infer<typeof ViewCartInputSchema>;

export const PreviewOrderInputSchema = z.object({
  explicit_budget_rupees: z.number().positive().max(100000).optional(),
  delivery_address: z.string().trim().max(300).optional(),
});
export type PreviewOrderInput = z.infer<typeof PreviewOrderInputSchema>;

export const PlaceOrderInputSchema = z.object({
  confirmation_id: z.string().trim().min(10).max(256),
  high_value_acknowledged: z.boolean().optional().default(false),
});
export type PlaceOrderInput = z.infer<typeof PlaceOrderInputSchema>;

export const TrackOrderInputSchema = z.object({
  order_id: z.string().uuid(),
});
export type TrackOrderInput = z.infer<typeof TrackOrderInputSchema>;

export const CancelOrderInputSchema = z.object({
  order_id: z.string().uuid(),
  reason: z.string().trim().max(250).optional(),
});
export type CancelOrderInput = z.infer<typeof CancelOrderInputSchema>;

// =============================================================================
// REST-only Cart Helpers
// =============================================================================

export const UpdateCartItemInputSchema = z.object({
  quantity: z.number().int().min(0).max(50),
  notes: z.string().trim().max(250).optional(),
});
export type UpdateCartItemInput = z.infer<typeof UpdateCartItemInputSchema>;

// =============================================================================
// View Models & Outputs
// =============================================================================

export interface HoursStatus {
  open_hours: string;
  timezone: 'Asia/Kolkata';
  is_open_flag: boolean;
  is_within_hours: boolean | null;
  accepts_orders: boolean;
  status_label: 'open' | 'closed' | 'unknown';
}

export interface EtaEstimate {
  eta_minutes: number;
  prep_minutes: number;
  travel_minutes: number;
  buffer_minutes: number;
  distance_km: number;
  eta_is_approximate: boolean;
  label: string;
}

export interface SafetyEvaluation {
  eligible: boolean;
  diet_ok: boolean;
  allergen_ok: boolean;
  allergen_metadata_status: 'verified_present' | 'unknown';
  reasons: string[];
  matched_allergens: string[];
  disclaimer: string;
}

export interface DishSummary {
  id: string;
  restaurant_id: string;
  name: string;
  price_paise: number;
  price_rupees: number;
  price_formatted: string;
  veg_type: DishVegType | null;
  jain_friendly: boolean | null;
  spice_level: number | null;
  allergens: string[] | null;
  prep_minutes: number;
  rating: number | null;
  is_available: boolean;
  eta: EtaEstimate;
  safety: SafetyEvaluation;
  match_reasons: string[];
}

export interface RestaurantSearchResult {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description_untrusted: string;
  rating: number;
  price_band: number | null;
  hours: HoursStatus;
  eta: EtaEstimate;
  matching_dishes: DishSummary[];
  excluded_count: number;
}

export interface CartItemView {
  id: string;
  dish_id: string;
  dish_name: string;
  veg_type: DishVegType | null;
  jain_friendly: boolean | null;
  allergens: string[] | null;
  spice_level: number | null;
  quantity: number;
  unit_price_paise: number;
  unit_price_rupees: number;
  unit_price_formatted: string;
  line_total_paise: number;
  line_total_rupees: number;
  line_total_formatted: string;
  notes: string | null;
  is_available: boolean;
}

export interface CartView {
  cart_id: string | null;
  cart_version: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    hours: HoursStatus;
  } | null;
  items: CartItemView[];
  item_count: number;
  subtotal_paise: number;
  subtotal_rupees: number;
  subtotal_formatted: string;
  delivery_fee_paise: number;
  delivery_fee_rupees: number;
  delivery_fee_formatted: string;
  tax_paise: number;
  tax_rupees: number;
  tax_formatted: string;
  total_paise: number;
  total_rupees: number;
  total_formatted: string;
  eta: EtaEstimate | null;
  requires_high_value_ack: boolean;
  high_value_threshold_rupees: number;
  safety_summary: {
    all_eligible: boolean;
    issues: string[];
    disclaimer: string;
  };
}

export interface OrderPreviewResult {
  confirmation_id: string;
  expires_at: string;
  ttl_seconds: number;
  cart_id: string;
  cart_version: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
  };
  items: CartItemView[];
  subtotal_paise: number;
  subtotal_rupees: number;
  subtotal_formatted: string;
  delivery_fee_paise: number;
  delivery_fee_rupees: number;
  delivery_fee_formatted: string;
  tax_paise: number;
  tax_rupees: number;
  tax_formatted: string;
  total_paise: number;
  total_rupees: number;
  total_formatted: string;
  eta: EtaEstimate;
  delivery_address: string;
  delivery_city: string;
  requires_high_value_ack: boolean;
  high_value_threshold_rupees: number;
  high_value_warning: string | null;
  safety_disclaimer: string;
  validation_summary: string[];
}

export interface OrderStatusEventView {
  id: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  reason: string;
  created_at: string;
}

export interface OrderItemView {
  id: string;
  dish_id: string;
  dish_name: string;
  quantity: number;
  unit_price_paise: number;
  unit_price_rupees: number;
  unit_price_formatted: string;
  line_total_paise: number;
  line_total_rupees: number;
  line_total_formatted: string;
  notes: string | null;
}

export interface OrderView {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: OrderStatus;
  subtotal_paise: number;
  subtotal_rupees: number;
  subtotal_formatted: string;
  delivery_fee_paise: number;
  delivery_fee_rupees: number;
  delivery_fee_formatted: string;
  tax_paise: number;
  tax_rupees: number;
  tax_formatted: string;
  total_paise: number;
  total_rupees: number;
  total_formatted: string;
  delivery_address: string;
  delivery_city: string;
  eta_minutes: number;
  eta_is_approximate: boolean;
  cancellable: boolean;
  cancellation_reason: string | null;
  placed_at: string;
  updated_at: string;
  items: OrderItemView[];
  status_history: OrderStatusEventView[];
}

// =============================================================================
// Genie Agent & SSE Events
// =============================================================================

export interface ToolTraceEvent {
  trace_id: string;
  tool_name: string;
  status: 'running' | 'completed' | 'failed';
  input_summary: Record<string, unknown>;
  result_summary?: Record<string, unknown>;
  error_code?: string;
  duration_ms?: number;
  timestamp: string;
}

export const AgentChatRequestSchema = z.object({
  conversation_id: z.string().uuid().optional(),
  message: z.string().trim().min(1).max(2000),
});
export type AgentChatRequest = z.infer<typeof AgentChatRequestSchema>;

// Typed structured intent model (Phase 5.B)
export const StructuredIntentSchema = z.object({
  intent_type: z.enum([
    'discover',
    'menu',
    'add_to_cart',
    'update_cart',
    'view_cart',
    'substitute',
    'preview_order',
    'confirm_order',
    'track_order',
    'cancel_order',
    'clarify',
  ]),
  city: z.string().nullable().optional(),
  cuisine: z.string().nullable().optional(),
  diet: DietSchema.nullable().optional(),
  allergens: z.array(z.string()).default([]),
  spice_preference: z.enum(['mild', 'medium', 'spicy', 'very_spicy']).nullable().optional(),
  max_dish_price_rupees: z.number().positive().nullable().optional(),
  max_order_total_rupees: z.number().positive().nullable().optional(),
  max_delivery_eta_minutes: z.number().int().positive().nullable().optional(),
  restaurant_preference: z.string().nullable().optional(),
  dish_preference: z.string().nullable().optional(),
  quantity: z.number().int().positive().max(50).nullable().optional(),
  substitution_requirements: z.string().nullable().optional(),
  restaurant_id: z.string().nullable().optional(),
  dish_id: z.string().nullable().optional(),
  order_id: z.string().uuid().nullable().optional(),
  requires_clarification: z.boolean().default(false),
  clarification_question: z.string().nullable().optional(),
});
export type StructuredIntent = z.infer<typeof StructuredIntentSchema>;

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    request_id?: string;
  };
}
