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
-- =============================================================================
-- Twiggy Genie — Transactional RPC Functions (SECURITY DEFINER, fixed search_path)
-- Only service_role may execute these functions.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. place_order_from_confirmation
-- Atomically verifies confirmation ownership, expiry, single-use, cart version,
-- snapshot integrity, current availability, restaurant open status, high-value
-- acknowledgement, and creates immutable order + order_items + status event.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.place_order_from_confirmation(
  p_user_id uuid,
  p_token_hash text,
  p_high_value_acknowledged boolean DEFAULT false,
  p_simulator_interval_seconds integer DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_conf public.order_confirmations%ROWTYPE;
  v_cart public.carts%ROWTYPE;
  v_rest public.restaurants%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_item record;
  v_dish public.dishes%ROWTYPE;
  v_live_count integer;
  v_snap_count integer;
  v_snap_item jsonb;
  v_live_subtotal integer := 0;
  v_next_at timestamptz;
BEGIN
  -- 1. Lock confirmation row
  SELECT * INTO v_conf
  FROM public.order_confirmations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFIRMATION_NOT_FOUND', 'message', 'Invalid confirmation ID.');
  END IF;

  -- 2. Verify ownership
  IF v_conf.user_id <> p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFIRMATION_FORBIDDEN', 'message', 'Confirmation ID does not belong to the authenticated user.');
  END IF;

  -- 3. Verify unconsumed / not invalidated
  IF v_conf.consumed_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFIRMATION_ALREADY_USED', 'message', 'This confirmation ID has already been used.', 'order_id', v_conf.order_id);
  END IF;

  IF v_conf.invalidated_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFIRMATION_INVALIDATED', 'message', 'Cart changed after preview. Please create a new order preview.');
  END IF;

  -- 4. Verify expiry
  IF v_conf.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFIRMATION_EXPIRED', 'message', 'Order preview has expired. Please preview your order again.');
  END IF;

  -- 5. Verify high-value acknowledgement (> Rs 2,000)
  IF v_conf.requires_high_value_ack AND NOT (v_conf.high_value_acknowledged OR COALESCE(p_high_value_acknowledged, false)) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'HIGH_VALUE_ACK_REQUIRED',
      'message', 'Order total exceeds ₹2,000 and requires an additional explicit high-value acknowledgement before placing.',
      'total_paise', v_conf.total_paise
    );
  END IF;

  -- 6. Lock active cart and verify unchanged version
  SELECT * INTO v_cart
  FROM public.carts
  WHERE id = v_conf.cart_id
  FOR UPDATE;

  IF NOT FOUND OR v_cart.user_id <> p_user_id OR v_cart.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CART_NOT_ACTIVE', 'message', 'Cart is no longer active. Please create a new preview.');
  END IF;

  IF v_cart.cart_version <> v_conf.cart_version THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CART_MODIFIED', 'message', 'Cart was modified after the preview was created. Please preview again.');
  END IF;

  IF v_cart.restaurant_id IS DISTINCT FROM v_conf.restaurant_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CART_MODIFIED', 'message', 'Cart restaurant changed after preview. Please preview again.');
  END IF;

  -- 7. Lock restaurant and verify open
  SELECT * INTO v_rest
  FROM public.restaurants
  WHERE id = v_conf.restaurant_id
  FOR SHARE;

  IF NOT FOUND OR NOT v_rest.is_open THEN
    RETURN jsonb_build_object('ok', false, 'code', 'RESTAURANT_CLOSED', 'message', 'Restaurant is currently closed and cannot accept orders.');
  END IF;

  -- 8. Load user profile for server-side safety check reference
  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = p_user_id;

  -- 9. Re-verify exact cart items, live availability, and live prices against snapshot
  SELECT count(*) INTO v_live_count FROM public.cart_items WHERE cart_id = v_cart.id;
  v_snap_count := jsonb_array_length(COALESCE(v_conf.cart_snapshot->'items', '[]'::jsonb));

  IF v_live_count = 0 OR v_live_count <> v_snap_count THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', 'Cart contents no longer match the preview snapshot.');
  END IF;

  FOR v_item IN
    SELECT ci.dish_id, ci.quantity, ci.unit_price_paise, ci.notes
    FROM public.cart_items ci
    WHERE ci.cart_id = v_cart.id
    ORDER BY ci.dish_id
  LOOP
    SELECT * INTO v_dish
    FROM public.dishes
    WHERE id = v_item.dish_id
    FOR SHARE;

    IF NOT FOUND OR NOT v_dish.is_available THEN
      RETURN jsonb_build_object('ok', false, 'code', 'DISH_UNAVAILABLE', 'message', format('Dish %s is no longer available.', v_item.dish_id));
    END IF;

    IF v_dish.restaurant_id <> v_conf.restaurant_id THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', 'Dish restaurant mismatch detected.');
    END IF;

    -- Check live price matches snapshot price
    SELECT elem INTO v_snap_item
    FROM jsonb_array_elements(v_conf.cart_snapshot->'items') AS elem
    WHERE elem->>'dish_id' = v_item.dish_id
    LIMIT 1;

    IF v_snap_item IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', 'Cart items do not match preview snapshot.');
    END IF;

    IF (v_snap_item->>'quantity')::integer <> v_item.quantity THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', 'Item quantities changed after preview.');
    END IF;

    IF v_dish.price_paise <> (v_snap_item->>'unit_price_paise')::integer THEN
      RETURN jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'message', format('Price changed for %s. Please preview your order again.', v_dish.name));
    END IF;

    -- Re-verify strict diet constraint against live dish metadata
    IF FOUND AND v_profile.id IS NOT NULL THEN
      IF v_profile.diet = 'veg' AND (v_dish.veg_type IS DISTINCT FROM 'veg') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', format('Dish %s does not match your vegetarian diet preference.', v_dish.name));
      ELSIF v_profile.diet = 'jain' AND (v_dish.veg_type IS DISTINCT FROM 'veg' OR v_dish.jain_friendly IS DISTINCT FROM true) THEN
        RETURN jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', format('Dish %s is not marked Jain-friendly.', v_dish.name));
      ELSIF v_profile.diet = 'eggetarian' AND (v_dish.veg_type IS NULL OR v_dish.veg_type NOT IN ('veg', 'egg')) THEN
        RETURN jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', format('Dish %s does not match your eggetarian preference.', v_dish.name));
      END IF;

      -- Re-verify allergen constraint (conservative: NULL allergens fails closed when user declares allergens)
      IF array_length(v_profile.allergens, 1) IS NOT NULL AND array_length(v_profile.allergens, 1) > 0 THEN
        IF v_dish.allergens IS NULL THEN
          RETURN jsonb_build_object('ok', false, 'code', 'ALLERGEN_METADATA_UNKNOWN', 'message', format('Allergen metadata is unavailable for %s.', v_dish.name));
        END IF;
        IF v_dish.allergens && v_profile.allergens THEN
          RETURN jsonb_build_object('ok', false, 'code', 'ALLERGEN_CONFLICT', 'message', format('Dish %s contains a restricted allergen.', v_dish.name));
        END IF;
      END IF;
    END IF;

    v_live_subtotal := v_live_subtotal + (v_dish.price_paise * v_item.quantity);
  END LOOP;

  IF v_live_subtotal <> v_conf.subtotal_paise THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'message', 'Order subtotal changed since preview. Please preview again.');
  END IF;

  -- 10. Create immutable order
  v_next_at := now() + make_interval(secs => GREATEST(1, p_simulator_interval_seconds));

  INSERT INTO public.orders (
    user_id, restaurant_id, restaurant_name_snapshot, status,
    subtotal_paise, delivery_fee_paise, tax_paise, total_paise,
    delivery_address_snapshot, delivery_city_snapshot,
    eta_minutes, eta_is_approximate, next_transition_at, placed_at
  )
  VALUES (
    p_user_id, v_rest.id, v_rest.name, 'PLACED',
    v_conf.subtotal_paise, v_conf.delivery_fee_paise, v_conf.tax_paise, v_conf.total_paise,
    v_conf.delivery_address_snapshot, v_conf.delivery_city_snapshot,
    v_conf.eta_minutes, v_conf.eta_is_approximate, v_next_at, now()
  )
  RETURNING * INTO v_order;

  -- 11. Copy immutable order items
  INSERT INTO public.order_items (
    order_id, dish_id, dish_name_snapshot, quantity, unit_price_paise, line_total_paise, notes
  )
  SELECT
    v_order.id,
    d.id,
    d.name,
    ci.quantity,
    d.price_paise,
    d.price_paise * ci.quantity,
    ci.notes
  FROM public.cart_items ci
  JOIN public.dishes d ON d.id = ci.dish_id
  WHERE ci.cart_id = v_cart.id;

  -- 12. Record initial order status event
  INSERT INTO public.order_status_events (order_id, from_status, to_status, reason)
  VALUES (v_order.id, NULL, 'PLACED', 'Order placed after explicit user confirmation.');

  -- 13. Consume confirmation & close cart
  UPDATE public.order_confirmations
  SET consumed_at = now(),
      high_value_acknowledged = CASE WHEN v_conf.requires_high_value_ack THEN true ELSE high_value_acknowledged END,
      order_id = v_order.id
  WHERE id = v_conf.id;

  UPDATE public.carts
  SET status = 'ordered',
      cart_version = cart_version + 1
  WHERE id = v_cart.id;

  RETURN jsonb_build_object(
    'ok', true,
    'order', to_jsonb(v_order)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. advance_order_status (strict forward-only persisted simulator)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.advance_order_status(
  p_order_id uuid,
  p_simulator_interval_seconds integer DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_next_status text;
  v_next_at timestamptz;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ORDER_NOT_FOUND');
  END IF;

  IF v_order.status IN ('DELIVERED', 'CANCELLED') THEN
    RETURN jsonb_build_object('ok', true, 'advanced', false, 'order', to_jsonb(v_order));
  END IF;

  IF v_order.next_transition_at IS NULL OR v_order.next_transition_at > now() THEN
    RETURN jsonb_build_object('ok', true, 'advanced', false, 'order', to_jsonb(v_order));
  END IF;

  v_next_status := CASE v_order.status
    WHEN 'PLACED' THEN 'ACCEPTED'
    WHEN 'ACCEPTED' THEN 'PREPARING'
    WHEN 'PREPARING' THEN 'OUT_FOR_DELIVERY'
    WHEN 'OUT_FOR_DELIVERY' THEN 'DELIVERED'
    ELSE NULL
  END;

  IF v_next_status IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'advanced', false, 'order', to_jsonb(v_order));
  END IF;

  v_next_at := CASE
    WHEN v_next_status = 'DELIVERED' THEN NULL
    ELSE now() + make_interval(secs => GREATEST(1, p_simulator_interval_seconds))
  END;

  UPDATE public.orders
  SET status = v_next_status,
      next_transition_at = v_next_at
  WHERE id = v_order.id
  RETURNING * INTO v_order;

  INSERT INTO public.order_status_events (order_id, from_status, to_status, reason)
  VALUES (v_order.id, CASE v_next_status
    WHEN 'ACCEPTED' THEN 'PLACED'
    WHEN 'PREPARING' THEN 'ACCEPTED'
    WHEN 'OUT_FOR_DELIVERY' THEN 'PREPARING'
    WHEN 'DELIVERED' THEN 'OUT_FOR_DELIVERY'
  END, v_next_status, 'Automated order lifecycle transition.');

  RETURN jsonb_build_object('ok', true, 'advanced', true, 'order', to_jsonb(v_order));
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. cancel_order_atomic (only eligible in PLACED or ACCEPTED)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_order_atomic(
  p_user_id uuid,
  p_order_id uuid,
  p_reason text DEFAULT 'Cancelled by user.'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_from text;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ORDER_NOT_FOUND', 'message', 'Order not found.');
  END IF;

  IF v_order.user_id <> p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ORDER_FORBIDDEN', 'message', 'You cannot cancel another user''s order.');
  END IF;

  IF v_order.status = 'CANCELLED' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ORDER_ALREADY_CANCELLED', 'message', 'Order is already cancelled.', 'status', v_order.status);
  END IF;

  IF v_order.status NOT IN ('PLACED', 'ACCEPTED') THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'CANCELLATION_NOT_ALLOWED',
      'message', format('Order cannot be cancelled while in status %s.', v_order.status),
      'status', v_order.status
    );
  END IF;

  v_from := v_order.status;

  UPDATE public.orders
  SET status = 'CANCELLED',
      cancellation_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Cancelled by user.'),
      next_transition_at = NULL
  WHERE id = v_order.id
  RETURNING * INTO v_order;

  INSERT INTO public.order_status_events (order_id, from_status, to_status, reason)
  VALUES (v_order.id, v_from, 'CANCELLED', v_order.cancellation_reason);

  RETURN jsonb_build_object('ok', true, 'order', to_jsonb(v_order));
END;
$$;

-- Restrict RPC execution strictly to service_role
REVOKE ALL ON FUNCTION public.place_order_from_confirmation(uuid, text, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_order_from_confirmation(uuid, text, boolean, integer) TO service_role;

REVOKE ALL ON FUNCTION public.advance_order_status(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_order_status(uuid, integer) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_order_atomic(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_order_atomic(uuid, uuid, text) TO service_role;
-- =============================================================================
-- Twiggy Genie — Correction 5 Security Hardening Migration
-- Additive migration (does NOT reset or delete 0001_init.sql or 0002_rpc.sql).
--
-- Changes:
-- 1. Hardens all SECURITY DEFINER RPC functions to empty search_path ('')
--    with fully qualified schema names (public.* / pg_catalog.*).
-- 2. place_order_from_confirmation checks p_within_open_hours (computed server-side
--    in Asia/Kolkata using injected Clock) and enforces HIGH_VALUE_ACK_REQUIRED
--    WITHOUT consuming or invalidating the confirmation ID so the same valid
--    confirmation ID may be retried after the user's second explicit acknowledgement.
-- 3. Ensures authenticated user ownership is validated explicitly inside every RPC
--    and all user-owned RLS policies cover SELECT/INSERT/UPDATE/DELETE boundaries.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.place_order_from_confirmation(
  p_user_id uuid,
  p_token_hash text,
  p_high_value_acknowledged boolean DEFAULT false,
  p_simulator_interval_seconds integer DEFAULT 30,
  p_within_open_hours boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conf public.order_confirmations%ROWTYPE;
  v_cart public.carts%ROWTYPE;
  v_rest public.restaurants%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_item record;
  v_dish public.dishes%ROWTYPE;
  v_live_count integer;
  v_snap_count integer;
  v_snap_item jsonb;
  v_live_subtotal integer := 0;
  v_next_at timestamptz;
BEGIN
  -- 1. Lock confirmation row to prevent concurrent double-consumption
  SELECT * INTO v_conf
  FROM public.order_confirmations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_NOT_FOUND', 'message', 'Invalid confirmation ID.');
  END IF;

  -- 2. Explicit authenticated user ownership check
  IF v_conf.user_id <> p_user_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_FORBIDDEN', 'message', 'Confirmation ID does not belong to the authenticated user.');
  END IF;

  -- 3. Reject reused or invalidated confirmations
  IF v_conf.consumed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_ALREADY_USED', 'message', 'This confirmation ID has already been used.', 'order_id', v_conf.order_id);
  END IF;

  IF v_conf.invalidated_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_INVALIDATED', 'message', 'Cart changed after preview. Please create a new order preview.');
  END IF;

  -- 4. Reject expired confirmation
  IF v_conf.expires_at <= pg_catalog.now() THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_EXPIRED', 'message', 'Order preview has expired. Please preview your order again.');
  END IF;

  -- 5. Lock active cart and verify unchanged version before high-value check
  SELECT * INTO v_cart
  FROM public.carts
  WHERE id = v_conf.cart_id
  FOR UPDATE;

  IF NOT FOUND OR v_cart.user_id <> p_user_id OR v_cart.status <> 'active' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_NOT_ACTIVE', 'message', 'Cart is no longer active. Please create a new preview.');
  END IF;

  IF v_cart.cart_version <> v_conf.cart_version OR v_cart.restaurant_id IS DISTINCT FROM v_conf.restaurant_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_MODIFIED', 'message', 'Cart was modified after the preview was created. Please preview again.');
  END IF;

  -- 6. Lock restaurant and verify BOTH is_open flag AND Asia/Kolkata open_hours window
  SELECT * INTO v_rest
  FROM public.restaurants
  WHERE id = v_conf.restaurant_id
  FOR SHARE;

  IF NOT FOUND OR NOT v_rest.is_open OR NOT COALESCE(p_within_open_hours, false) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'RESTAURANT_CLOSED', 'message', 'Restaurant is currently closed and cannot accept orders.');
  END IF;

  -- 7. Load user profile for server-side safety check
  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = p_user_id;

  -- 8. Verify exact cart contents, live availability, prices, diet, and allergens
  SELECT pg_catalog.count(*) INTO v_live_count FROM public.cart_items WHERE cart_id = v_cart.id;
  v_snap_count := pg_catalog.jsonb_array_length(COALESCE(v_conf.cart_snapshot->'items', '[]'::jsonb));

  IF v_live_count = 0 OR v_live_count <> v_snap_count THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', 'Cart contents no longer match the preview snapshot.');
  END IF;

  FOR v_item IN
    SELECT ci.dish_id, ci.quantity, ci.unit_price_paise, ci.notes
    FROM public.cart_items ci
    WHERE ci.cart_id = v_cart.id
    ORDER BY ci.dish_id
  LOOP
    SELECT * INTO v_dish
    FROM public.dishes
    WHERE id = v_item.dish_id
    FOR SHARE;

    IF NOT FOUND OR NOT v_dish.is_available THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DISH_UNAVAILABLE', 'message', pg_catalog.format('Dish %s is no longer available.', v_item.dish_id));
    END IF;

    IF v_dish.restaurant_id <> v_conf.restaurant_id THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', 'Dish restaurant mismatch detected.');
    END IF;

    SELECT elem INTO v_snap_item
    FROM pg_catalog.jsonb_array_elements(v_conf.cart_snapshot->'items') AS elem
    WHERE elem->>'dish_id' = v_item.dish_id
    LIMIT 1;

    IF v_snap_item IS NULL OR (v_snap_item->>'quantity')::integer <> v_item.quantity THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', 'Cart items or quantities changed after preview.');
    END IF;

    IF v_dish.price_paise <> (v_snap_item->>'unit_price_paise')::integer THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'message', pg_catalog.format('Price changed for %s. Please preview your order again.', v_dish.name));
    END IF;

    IF v_profile.id IS NOT NULL THEN
      IF v_profile.diet = 'veg' AND (v_dish.veg_type IS DISTINCT FROM 'veg') THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s does not match your vegetarian diet preference.', v_dish.name));
      ELSIF v_profile.diet = 'jain' AND (v_dish.veg_type IS DISTINCT FROM 'veg' OR v_dish.jain_friendly IS DISTINCT FROM true) THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s is not marked Jain-friendly.', v_dish.name));
      ELSIF v_profile.diet = 'eggetarian' AND (v_dish.veg_type IS NULL OR v_dish.veg_type NOT IN ('veg', 'egg')) THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s does not match your eggetarian preference.', v_dish.name));
      END IF;

      IF pg_catalog.array_length(v_profile.allergens, 1) IS NOT NULL AND pg_catalog.array_length(v_profile.allergens, 1) > 0 THEN
        IF v_dish.allergens IS NULL THEN
          RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ALLERGEN_METADATA_UNKNOWN', 'message', pg_catalog.format('Allergen metadata is unavailable for %s.', v_dish.name));
        END IF;
        IF v_dish.allergens && v_profile.allergens THEN
          RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ALLERGEN_CONFLICT', 'message', pg_catalog.format('Dish %s contains a restricted allergen.', v_dish.name));
        END IF;
      END IF;
    END IF;

    v_live_subtotal := v_live_subtotal + (v_dish.price_paise * v_item.quantity);
  END LOOP;

  IF v_live_subtotal <> v_conf.subtotal_paise THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'message', 'Order subtotal changed since preview. Please preview again.');
  END IF;

  -- 9. High-value (> ₹2,000) gate: DO NOT consume confirmation ID; allow retry once acknowledged
  IF v_conf.requires_high_value_ack AND NOT COALESCE(p_high_value_acknowledged, false) THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'HIGH_VALUE_ACK_REQUIRED',
      'message', 'Order total exceeds ₹2,000 and requires an additional explicit high-value acknowledgement before placing. Retry place_order with the same confirmation_id and high_value_acknowledged: true after the user confirms.',
      'total_paise', v_conf.total_paise,
      'threshold_rupees', 2000,
      'restaurant_name', v_rest.name
    );
  END IF;

  -- 10. Create immutable order
  v_next_at := pg_catalog.now() + pg_catalog.make_interval(secs => GREATEST(1, p_simulator_interval_seconds));

  INSERT INTO public.orders (
    user_id, restaurant_id, restaurant_name_snapshot, status,
    subtotal_paise, delivery_fee_paise, tax_paise, total_paise,
    delivery_address_snapshot, delivery_city_snapshot,
    eta_minutes, eta_is_approximate, next_transition_at, placed_at
  )
  VALUES (
    p_user_id, v_rest.id, v_rest.name, 'PLACED',
    v_conf.subtotal_paise, v_conf.delivery_fee_paise, v_conf.tax_paise, v_conf.total_paise,
    v_conf.delivery_address_snapshot, v_conf.delivery_city_snapshot,
    v_conf.eta_minutes, v_conf.eta_is_approximate, v_next_at, pg_catalog.now()
  )
  RETURNING * INTO v_order;

  -- 11. Copy immutable order items
  INSERT INTO public.order_items (
    order_id, dish_id, dish_name_snapshot, quantity, unit_price_paise, line_total_paise, notes
  )
  SELECT
    v_order.id, d.id, d.name, ci.quantity, d.price_paise, d.price_paise * ci.quantity, ci.notes
  FROM public.cart_items ci
  JOIN public.dishes d ON d.id = ci.dish_id
  WHERE ci.cart_id = v_cart.id;

  -- 12. Record initial order status event
  INSERT INTO public.order_status_events (order_id, from_status, to_status, reason)
  VALUES (v_order.id, NULL, 'PLACED', 'Order placed after explicit user confirmation.');

  -- 13. Consume confirmation (single-use) & persist high-value acknowledgement timestamp/flag
  UPDATE public.order_confirmations
  SET consumed_at = pg_catalog.now(),
      high_value_acknowledged = CASE WHEN v_conf.requires_high_value_ack THEN true ELSE high_value_acknowledged END,
      order_id = v_order.id
  WHERE id = v_conf.id;

  UPDATE public.carts
  SET status = 'ordered',
      cart_version = cart_version + 1
  WHERE id = v_cart.id;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'order', pg_catalog.to_jsonb(v_order));
END;
$$;

CREATE OR REPLACE FUNCTION public.advance_order_status(
  p_order_id uuid,
  p_simulator_interval_seconds integer DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_next_status text;
  v_next_at timestamptz;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ORDER_NOT_FOUND');
  END IF;

  IF v_order.status IN ('DELIVERED', 'CANCELLED') THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'advanced', false, 'order', pg_catalog.to_jsonb(v_order));
  END IF;

  IF v_order.next_transition_at IS NULL OR v_order.next_transition_at > pg_catalog.now() THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'advanced', false, 'order', pg_catalog.to_jsonb(v_order));
  END IF;

  v_next_status := CASE v_order.status
    WHEN 'PLACED' THEN 'ACCEPTED'
    WHEN 'ACCEPTED' THEN 'PREPARING'
    WHEN 'PREPARING' THEN 'OUT_FOR_DELIVERY'
    WHEN 'OUT_FOR_DELIVERY' THEN 'DELIVERED'
    ELSE NULL
  END;

  IF v_next_status IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'advanced', false, 'order', pg_catalog.to_jsonb(v_order));
  END IF;

  v_next_at := CASE
    WHEN v_next_status = 'DELIVERED' THEN NULL
    ELSE pg_catalog.now() + pg_catalog.make_interval(secs => GREATEST(1, p_simulator_interval_seconds))
  END;

  UPDATE public.orders
  SET status = v_next_status,
      next_transition_at = v_next_at
  WHERE id = v_order.id
  RETURNING * INTO v_order;

  INSERT INTO public.order_status_events (order_id, from_status, to_status, reason)
  VALUES (v_order.id, CASE v_next_status
    WHEN 'ACCEPTED' THEN 'PLACED'
    WHEN 'PREPARING' THEN 'ACCEPTED'
    WHEN 'OUT_FOR_DELIVERY' THEN 'PREPARING'
    WHEN 'DELIVERED' THEN 'OUT_FOR_DELIVERY'
  END, v_next_status, 'Automated order lifecycle transition.');

  RETURN pg_catalog.jsonb_build_object('ok', true, 'advanced', true, 'order', pg_catalog.to_jsonb(v_order));
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_order_atomic(
  p_user_id uuid,
  p_order_id uuid,
  p_reason text DEFAULT 'Cancelled by user.'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_from text;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ORDER_NOT_FOUND', 'message', 'Order not found.');
  END IF;

  IF v_order.user_id <> p_user_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ORDER_FORBIDDEN', 'message', 'You cannot cancel another user''s order.');
  END IF;

  IF v_order.status = 'CANCELLED' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ORDER_ALREADY_CANCELLED', 'message', 'Order is already cancelled.', 'status', v_order.status);
  END IF;

  IF v_order.status NOT IN ('PLACED', 'ACCEPTED') THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'CANCELLATION_NOT_ALLOWED',
      'message', pg_catalog.format('Order cannot be cancelled while in status %s.', v_order.status),
      'status', v_order.status
    );
  END IF;

  v_from := v_order.status;

  UPDATE public.orders
  SET status = 'CANCELLED',
      cancellation_reason = COALESCE(NULLIF(pg_catalog.btrim(p_reason), ''), 'Cancelled by user.'),
      next_transition_at = NULL
  WHERE id = v_order.id
  RETURNING * INTO v_order;

  INSERT INTO public.order_status_events (order_id, from_status, to_status, reason)
  VALUES (v_order.id, v_from, 'CANCELLED', v_order.cancellation_reason);

  RETURN pg_catalog.jsonb_build_object('ok', true, 'order', pg_catalog.to_jsonb(v_order));
END;
$$;

-- Restrict EXECUTE permissions strictly to service_role
REVOKE ALL ON FUNCTION public.place_order_from_confirmation(uuid, text, boolean, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_order_from_confirmation(uuid, text, boolean, integer, boolean) TO service_role;

-- Keep old 4-arg signature revoked if present
DROP FUNCTION IF EXISTS public.place_order_from_confirmation(uuid, text, boolean, integer);

REVOKE ALL ON FUNCTION public.advance_order_status(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_order_status(uuid, integer) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_order_atomic(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_order_atomic(uuid, uuid, text) TO service_role;

-- Allow authenticated users to insert/read their own confirmations & tool events under RLS
DROP POLICY IF EXISTS confirmations_insert_own ON public.order_confirmations;
CREATE POLICY confirmations_insert_own ON public.order_confirmations
  FOR INSERT WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS tool_events_insert_own ON public.tool_execution_events;
CREATE POLICY tool_events_insert_own ON public.tool_execution_events
  FOR INSERT WITH CHECK (auth.uid() = user_id);
-- =============================================================================
-- Twiggy Genie — Policy Audit Trail Table (Additive Migration 0004)
-- Records structured allow/deny authorization & guardrail decisions WITHOUT
-- storing raw bearer tokens, API keys, passwords, or raw confirmation IDs.
-- Accessible strictly to administrative / service_role workflows.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.policy_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  trace_id text NOT NULL,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  operation text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  policy_name text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('allow', 'deny')),
  reason_code text NOT NULL,
  policy_version text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_policy_audit_user ON public.policy_audit_events(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_policy_audit_trace ON public.policy_audit_events(trace_id);
CREATE INDEX IF NOT EXISTS idx_policy_audit_reason ON public.policy_audit_events(reason_code, created_at DESC);

ALTER TABLE public.policy_audit_events ENABLE ROW LEVEL SECURITY;

-- No public/anon/authenticated SELECT or INSERT policies:
-- strictly restricted to service_role / trusted administrative audits.
REVOKE ALL ON public.policy_audit_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.policy_audit_events TO service_role;
-- =============================================================================
-- Twiggy Genie — Bonus Features Schema (Additive Migration 0005)
-- Adds persistent user_preferences table & profiles.personalization_enabled.
-- Zero destructive changes to existing tables or migrations.
-- =============================================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS personalization_enabled boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS public.user_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  preference_key text NOT NULL CHECK (char_length(trim(preference_key)) BETWEEN 1 AND 80),
  preference_value jsonb NOT NULL,
  source text NOT NULL DEFAULT 'explicit' CHECK (source IN ('explicit', 'inferred')),
  confidence numeric(3, 2) NOT NULL DEFAULT 1.00 CHECK (confidence >= 0 AND confidence <= 1),
  last_confirmed_at timestamptz,
  expires_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Prevent duplicate active preferences for the same user and key
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_preferences_active_unique
  ON public.user_preferences(user_id, preference_key)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_user_preferences_user_active
  ON public.user_preferences(user_id, is_active, updated_at DESC);

DROP TRIGGER IF EXISTS trg_user_preferences_updated_at ON public.user_preferences;
CREATE TRIGGER trg_user_preferences_updated_at
  BEFORE UPDATE ON public.user_preferences
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_preferences_own_all ON public.user_preferences;
CREATE POLICY user_preferences_own_all ON public.user_preferences
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
