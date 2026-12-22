-- =============================================================================
-- Twiggy Genie — Initial Database Schema & RLS Policies (Supabase PostgreSQL)
-- Source of truth for schema, constraints, indexes, and row-level security.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- Helper: updated_at trigger
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 1. profiles (1:1 with auth.users)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL DEFAULT '',
  city text NOT NULL CHECK (char_length(trim(city)) > 0),
  delivery_address text NOT NULL DEFAULT '',
  delivery_lat double precision,
  delivery_lng double precision,
  diet text NOT NULL CHECK (diet IN ('veg', 'nonveg', 'jain', 'eggetarian')),
  allergens text[] NOT NULL DEFAULT '{}'::text[],
  default_budget_paise integer CHECK (default_budget_paise IS NULL OR default_budget_paise > 0),
  is_eval_user boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 2. restaurants (preserves dataset IDs R001..R120 verbatim)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.restaurants (
  id text PRIMARY KEY CHECK (char_length(trim(id)) > 0),
  source_id text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  city text NOT NULL,
  cuisine text NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  rating numeric(3, 2) NOT NULL CHECK (rating >= 0 AND rating <= 5),
  open_hours text NOT NULL DEFAULT '',
  is_open boolean NOT NULL DEFAULT true,
  price_band integer CHECK (price_band IS NULL OR (price_band >= 1 AND price_band <= 4)),
  source_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_restaurants_city ON public.restaurants(city);
CREATE INDEX IF NOT EXISTS idx_restaurants_cuisine ON public.restaurants(cuisine);
CREATE INDEX IF NOT EXISTS idx_restaurants_city_open ON public.restaurants(city, is_open);
CREATE INDEX IF NOT EXISTS idx_restaurants_rating ON public.restaurants(rating DESC);

CREATE TRIGGER trg_restaurants_updated_at
  BEFORE UPDATE ON public.restaurants
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 3. dishes (preserves dataset IDs D0001..D3000 verbatim)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.dishes (
  id text PRIMARY KEY CHECK (char_length(trim(id)) > 0),
  source_id text NOT NULL UNIQUE,
  restaurant_id text NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  name text NOT NULL,
  description text,
  veg_type text CHECK (veg_type IS NULL OR veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly boolean,
  spice_level integer CHECK (spice_level IS NULL OR (spice_level >= 0 AND spice_level <= 5)),
  allergens text[],
  price_paise integer NOT NULL CHECK (price_paise > 0),
  prep_minutes integer NOT NULL CHECK (prep_minutes >= 0),
  rating numeric(3, 2) CHECK (rating IS NULL OR (rating >= 0 AND rating <= 5)),
  is_available boolean NOT NULL DEFAULT true,
  source_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON public.dishes(restaurant_id);
CREATE INDEX IF NOT EXISTS idx_dishes_price ON public.dishes(price_paise);
CREATE INDEX IF NOT EXISTS idx_dishes_veg_type ON public.dishes(veg_type);
CREATE INDEX IF NOT EXISTS idx_dishes_jain ON public.dishes(jain_friendly) WHERE jain_friendly = true;
CREATE INDEX IF NOT EXISTS idx_dishes_available ON public.dishes(restaurant_id, is_available);
CREATE INDEX IF NOT EXISTS idx_dishes_allergens_gin ON public.dishes USING GIN (allergens);
CREATE INDEX IF NOT EXISTS idx_dishes_name_lower ON public.dishes(lower(name));

CREATE TRIGGER trg_dishes_updated_at
  BEFORE UPDATE ON public.dishes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. carts & cart_items (single active cart per user, versioned)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.carts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  restaurant_id text REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ordered', 'cleared')),
  cart_version integer NOT NULL DEFAULT 1 CHECK (cart_version >= 1),
  subtotal_paise integer NOT NULL DEFAULT 0 CHECK (subtotal_paise >= 0),
  delivery_fee_paise integer NOT NULL DEFAULT 0 CHECK (delivery_fee_paise >= 0),
  tax_paise integer NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  total_paise integer NOT NULL DEFAULT 0 CHECK (total_paise >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_carts_one_active_per_user
  ON public.carts(user_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_carts_user_status ON public.carts(user_id, status);

CREATE TRIGGER trg_carts_updated_at
  BEFORE UPDATE ON public.carts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.cart_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id uuid NOT NULL REFERENCES public.carts(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES public.dishes(id) ON DELETE RESTRICT,
  quantity integer NOT NULL CHECK (quantity > 0 AND quantity <= 50),
  unit_price_paise integer NOT NULL CHECK (unit_price_paise > 0),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cart_id, dish_id)
);

CREATE INDEX IF NOT EXISTS idx_cart_items_cart ON public.cart_items(cart_id);

CREATE TRIGGER trg_cart_items_updated_at
  BEFORE UPDATE ON public.cart_items
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 5. orders, order_items, order_status_events
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  restaurant_name_snapshot text NOT NULL,
  status text NOT NULL DEFAULT 'PLACED'
    CHECK (status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  subtotal_paise integer NOT NULL CHECK (subtotal_paise >= 0),
  delivery_fee_paise integer NOT NULL CHECK (delivery_fee_paise >= 0),
  tax_paise integer NOT NULL CHECK (tax_paise >= 0),
  total_paise integer NOT NULL CHECK (total_paise >= 0),
  delivery_address_snapshot text NOT NULL DEFAULT '',
  delivery_city_snapshot text NOT NULL DEFAULT '',
  eta_minutes integer NOT NULL CHECK (eta_minutes >= 0),
  eta_is_approximate boolean NOT NULL DEFAULT false,
  cancellation_reason text,
  next_transition_at timestamptz,
  placed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_orders_user ON public.orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON public.orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_next_transition
  ON public.orders(next_transition_at)
  WHERE status NOT IN ('DELIVERED', 'CANCELLED') AND next_transition_at IS NOT NULL;

CREATE TRIGGER trg_orders_updated_at
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES public.dishes(id) ON DELETE RESTRICT,
  dish_name_snapshot text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price_paise integer NOT NULL CHECK (unit_price_paise > 0),
  line_total_paise integer NOT NULL CHECK (line_total_paise > 0),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_items_order ON public.order_items(order_id);

CREATE TABLE IF NOT EXISTS public.order_status_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL
    CHECK (to_status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_status_events_order ON public.order_status_events(order_id, created_at ASC);

-- -----------------------------------------------------------------------------
-- 6. order_confirmations (SHA-256 hash only; raw token never stored)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  cart_id uuid NOT NULL REFERENCES public.carts(id) ON DELETE CASCADE,
  cart_version integer NOT NULL,
  restaurant_id text NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  token_hash text NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  cart_snapshot jsonb NOT NULL,
  subtotal_paise integer NOT NULL CHECK (subtotal_paise >= 0),
  delivery_fee_paise integer NOT NULL CHECK (delivery_fee_paise >= 0),
  tax_paise integer NOT NULL CHECK (tax_paise >= 0),
  total_paise integer NOT NULL CHECK (total_paise >= 0),
  eta_minutes integer NOT NULL CHECK (eta_minutes >= 0),
  eta_is_approximate boolean NOT NULL DEFAULT false,
  delivery_address_snapshot text NOT NULL DEFAULT '',
  delivery_city_snapshot text NOT NULL DEFAULT '',
  requires_high_value_ack boolean NOT NULL DEFAULT false,
  high_value_acknowledged boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  invalidated_at timestamptz,
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_confirmations_user_cart ON public.order_confirmations(user_id, cart_id);
CREATE INDEX IF NOT EXISTS idx_confirmations_expires ON public.order_confirmations(expires_at);

-- -----------------------------------------------------------------------------
-- 7. conversations, messages, tool_execution_events (Genie agent state)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'New conversation',
  agent_state text NOT NULL DEFAULT 'IDLE'
    CHECK (agent_state IN (
      'IDLE',
      'COLLECTING_ITEMS',
      'CART_READY',
      'PREVIEW_CREATED',
      'AWAITING_USER_CONFIRMATION',
      'AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT',
      'ORDER_PLACED',
      'PREVIEW_EXPIRED',
      'ACTION_FAILED'
    )),
  pending_confirmation_id text, -- Encrypted/ephemeral server-side only; cleared on consume/expire/cart-change
  pending_confirmation_expires_at timestamptz,
  pending_preview_snapshot jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_conversations_user ON public.conversations(user_id, updated_at DESC);

CREATE TRIGGER trg_conversations_updated_at
  BEFORE UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation ON public.messages(conversation_id, created_at ASC);

CREATE TABLE IF NOT EXISTS public.tool_execution_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  trace_id text NOT NULL,
  tool_name text NOT NULL,
  input_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  result_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_code text,
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tool_events_conv ON public.tool_execution_events(conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_tool_events_user ON public.tool_execution_events(user_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 8. eval_runs (audit trail for automated evaluation runs)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.eval_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  model text NOT NULL,
  total_cases integer NOT NULL,
  passed_cases integer NOT NULL,
  constraint_violations integer NOT NULL,
  avg_tool_calls numeric(6, 2),
  avg_latency_ms integer,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- =============================================================================
-- ROW LEVEL SECURITY (RLS)
-- =============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dishes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_status_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tool_execution_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eval_runs ENABLE ROW LEVEL SECURITY;

-- Catalogue: publicly readable, server/service_role writes only
DROP POLICY IF EXISTS restaurants_select_all ON public.restaurants;
CREATE POLICY restaurants_select_all ON public.restaurants
  FOR SELECT USING (true);

DROP POLICY IF EXISTS dishes_select_all ON public.dishes;
CREATE POLICY dishes_select_all ON public.dishes
  FOR SELECT USING (true);

-- Profiles: users read/update only their own profile
DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own ON public.profiles
  FOR SELECT USING (auth.uid() = id);

DROP POLICY IF EXISTS profiles_insert_own ON public.profiles;
CREATE POLICY profiles_insert_own ON public.profiles
  FOR INSERT WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own ON public.profiles
  FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

-- Carts: strict user isolation
DROP POLICY IF EXISTS carts_own_all ON public.carts;
CREATE POLICY carts_own_all ON public.carts
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS cart_items_own_all ON public.cart_items;
CREATE POLICY cart_items_own_all ON public.cart_items
  FOR ALL
  USING (EXISTS (SELECT 1 FROM public.carts c WHERE c.id = cart_items.cart_id AND c.user_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.carts c WHERE c.id = cart_items.cart_id AND c.user_id = auth.uid()));

-- Orders & events: read-only for owner (mutations happen via trusted server / RPC)
DROP POLICY IF EXISTS orders_select_own ON public.orders;
CREATE POLICY orders_select_own ON public.orders
  FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS order_items_select_own ON public.order_items;
CREATE POLICY order_items_select_own ON public.order_items
  FOR SELECT USING (EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_items.order_id AND o.user_id = auth.uid()));

DROP POLICY IF EXISTS order_events_select_own ON public.order_status_events;
CREATE POLICY order_events_select_own ON public.order_status_events
  FOR SELECT USING (EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_status_events.order_id AND o.user_id = auth.uid()));

-- Confirmations: read-only own metadata; creation & consumption via server/RPC only
DROP POLICY IF EXISTS confirmations_select_own ON public.order_confirmations;
CREATE POLICY confirmations_select_own ON public.order_confirmations
  FOR SELECT USING (auth.uid() = user_id);

-- Conversations & messages & tool events: strict user isolation
DROP POLICY IF EXISTS conversations_own_all ON public.conversations;
CREATE POLICY conversations_own_all ON public.conversations
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS messages_own_all ON public.messages;
CREATE POLICY messages_own_all ON public.messages
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS tool_events_select_own ON public.tool_execution_events;
CREATE POLICY tool_events_select_own ON public.tool_execution_events
  FOR SELECT USING (auth.uid() = user_id);
