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


-- =============================================================================
-- Twiggy Genie — Mixed Dietary Cart Support & Extensible Data Source Provenance
-- Additive migration (does NOT modify or delete 0001..0005 or dataset rows).
-- =============================================================================

-- 1. Separate strict dietary restriction vs soft preference on profiles.
--    Default is 'strict' to preserve 100% of existing challenge & eval safety behaviour.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS diet_enforcement_mode text NOT NULL DEFAULT 'strict';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'profiles_diet_enforcement_mode_check'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_diet_enforcement_mode_check
      CHECK (diet_enforcement_mode IN ('strict', 'preference'));
  END IF;
END $$;

-- 2. Controlled data_source provenance enum-check on restaurants & dishes.
--    Preserves all existing challenge dataset rows as 'challenge_dataset'.
ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS data_source text NOT NULL DEFAULT 'challenge_dataset';

ALTER TABLE public.dishes
  ADD COLUMN IF NOT EXISTS data_source text NOT NULL DEFAULT 'challenge_dataset';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_data_source_check'
  ) THEN
    ALTER TABLE public.restaurants
      ADD CONSTRAINT restaurants_data_source_check
      CHECK (data_source IN ('challenge_dataset', 'admin', 'manual_verified', 'external'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'dishes_data_source_check'
  ) THEN
    ALTER TABLE public.dishes
      ADD CONSTRAINT dishes_data_source_check
      CHECK (data_source IN ('challenge_dataset', 'admin', 'manual_verified', 'external'));
  END IF;
END $$;

-- Prevent cross-source source_id collisions while preserving challenge dataset uniqueness
ALTER TABLE public.restaurants DROP CONSTRAINT IF EXISTS restaurants_source_id_key;
ALTER TABLE public.dishes DROP CONSTRAINT IF EXISTS dishes_source_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_restaurants_source_unique
  ON public.restaurants(data_source, source_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_dishes_source_unique
  ON public.dishes(data_source, source_id);

CREATE INDEX IF NOT EXISTS idx_restaurants_data_source ON public.restaurants(data_source);
CREATE INDEX IF NOT EXISTS idx_dishes_data_source ON public.dishes(data_source);

-- 3. Allow explicit NULL for unverified external restaurant coordinates & ratings
--    (challenge_dataset rows remain fully populated and untouched).
ALTER TABLE public.restaurants ALTER COLUMN lat DROP NOT NULL;
ALTER TABLE public.restaurants ALTER COLUMN lng DROP NOT NULL;
ALTER TABLE public.restaurants ALTER COLUMN rating DROP NOT NULL;

-- 4. Update atomic place_order_from_confirmation RPC to respect diet_enforcement_mode
--    per item while ALWAYS enforcing allergens, missing-allergen fail-closed,
--    availability, open hours, pricing, cart version, and >₹2,000 acknowledgement.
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
  SELECT * INTO v_conf
  FROM public.order_confirmations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_NOT_FOUND', 'message', 'Invalid confirmation ID.');
  END IF;

  IF v_conf.user_id <> p_user_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_FORBIDDEN', 'message', 'Confirmation ID does not belong to the authenticated user.');
  END IF;

  IF v_conf.consumed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_ALREADY_USED', 'message', 'This confirmation ID has already been used.', 'order_id', v_conf.order_id);
  END IF;

  IF v_conf.invalidated_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_INVALIDATED', 'message', 'Cart changed after preview. Please create a new order preview.');
  END IF;

  IF v_conf.expires_at <= pg_catalog.now() THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_EXPIRED', 'message', 'Order preview has expired. Please preview your order again.');
  END IF;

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

  SELECT * INTO v_rest
  FROM public.restaurants
  WHERE id = v_conf.restaurant_id
  FOR SHARE;

  IF NOT FOUND OR NOT v_rest.is_open OR NOT COALESCE(p_within_open_hours, false) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'RESTAURANT_CLOSED', 'message', 'Restaurant is currently closed and cannot accept orders.');
  END IF;

  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = p_user_id;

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

    -- Per-item dietary check: strict only when diet_enforcement_mode = 'strict' (default).
    -- In 'preference' mode, mixed veg/nonveg/egg carts are permitted if veg_type is known,
    -- while allergen restrictions remain strictly enforced for EVERY item.
    IF v_profile.id IS NOT NULL THEN
      IF COALESCE(v_profile.diet_enforcement_mode, 'strict') = 'strict' THEN
        IF v_profile.diet = 'veg' AND (v_dish.veg_type IS DISTINCT FROM 'veg') THEN
          RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s does not match your strict vegetarian restriction.', v_dish.name));
        ELSIF v_profile.diet = 'jain' AND (v_dish.veg_type IS DISTINCT FROM 'veg' OR v_dish.jain_friendly IS DISTINCT FROM true) THEN
          RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s is not verified Jain-friendly.', v_dish.name));
        ELSIF v_profile.diet = 'eggetarian' AND (v_dish.veg_type IS NULL OR v_dish.veg_type NOT IN ('veg', 'egg')) THEN
          RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s does not match your strict eggetarian restriction.', v_dish.name));
        END IF;
      ELSE
        -- Data completeness still required in preference mode
        IF v_dish.veg_type IS NULL OR v_dish.veg_type NOT IN ('veg', 'egg', 'nonveg') THEN
          RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dietary classification is missing for %s.', v_dish.name));
        END IF;
      END IF;

      -- Allergen enforcement is ALWAYS strict across every item regardless of diet_enforcement_mode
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

  INSERT INTO public.order_items (
    order_id, dish_id, dish_name_snapshot, quantity, unit_price_paise, line_total_paise, notes
  )
  SELECT
    v_order.id, d.id, d.name, ci.quantity, d.price_paise, d.price_paise * ci.quantity, ci.notes
  FROM public.cart_items ci
  JOIN public.dishes d ON d.id = ci.dish_id
  WHERE ci.cart_id = v_cart.id;

  INSERT INTO public.order_status_events (order_id, from_status, to_status, reason)
  VALUES (v_order.id, NULL, 'PLACED', 'Order placed after explicit user confirmation.');

  UPDATE public.order_confirmations
  SET consumed_at = pg_catalog.now(),
      order_id = v_order.id,
      high_value_acknowledged = COALESCE(p_high_value_acknowledged, false)
  WHERE id = v_conf.id;

  UPDATE public.carts
  SET status = 'ordered',
      cart_version = cart_version + 1
  WHERE id = v_cart.id;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'order', pg_catalog.to_jsonb(v_order));
END;
$$;

REVOKE ALL ON FUNCTION public.place_order_from_confirmation(uuid, text, boolean, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_order_from_confirmation(uuid, text, boolean, integer, boolean) TO service_role;



-- =============================================================================
-- Twiggy Genie — Persistent Saved Carts per Restaurant
-- Additive migration (does NOT modify or delete 0001..0006 or existing orders/data).
--
-- Keeps AT MOST ONE 'active' cart per user for full challenge & 8-tool MCP
-- compatibility while allowing users to preserve & restore saved carts per
-- restaurant when switching kitchens instead of discarding items.
-- =============================================================================

ALTER TABLE public.carts DROP CONSTRAINT IF EXISTS carts_status_check;

ALTER TABLE public.carts
  ADD CONSTRAINT carts_status_check
  CHECK (status IN ('active', 'saved', 'ordered', 'cleared'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_carts_one_saved_per_user_restaurant
  ON public.carts(user_id, restaurant_id)
  WHERE status = 'saved' AND restaurant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_carts_user_saved
  ON public.carts(user_id, updated_at DESC)
  WHERE status = 'saved';



-- =============================================================================
-- Twiggy Genie — Multi-Restaurant Basket & Combined Checkout
-- Additive migration (0008): preserves all historical orders, saved carts,
-- challenge dataset IDs (R001-R120, D0001-D3000), and single-restaurant flows.
-- =============================================================================

-- 1. Allow multiple ACTIVE carts per user (at most one active cart per user per restaurant).
DROP INDEX IF EXISTS public.idx_carts_one_active_per_user;

CREATE UNIQUE INDEX IF NOT EXISTS idx_carts_one_active_per_user_restaurant
  ON public.carts(user_id, restaurant_id)
  WHERE status = 'active' AND restaurant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_carts_user_active
  ON public.carts(user_id, updated_at DESC)
  WHERE status = 'active';

-- 2. Parent checkout / order group entity.
CREATE TABLE IF NOT EXISTS public.order_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'PLACED' CHECK (
    status IN (
      'PLACED',
      'PARTIALLY_ACCEPTED',
      'ACCEPTED',
      'PARTIALLY_PREPARING',
      'PREPARING',
      'PARTIALLY_OUT_FOR_DELIVERY',
      'OUT_FOR_DELIVERY',
      'PARTIALLY_DELIVERED',
      'DELIVERED',
      'PARTIALLY_CANCELLED',
      'CANCELLED'
    )
  ),
  restaurant_count integer NOT NULL CHECK (restaurant_count >= 1),
  item_count integer NOT NULL CHECK (item_count >= 1),
  subtotal_paise integer NOT NULL CHECK (subtotal_paise >= 0),
  delivery_fee_paise integer NOT NULL CHECK (delivery_fee_paise >= 0),
  tax_paise integer NOT NULL CHECK (tax_paise >= 0),
  total_paise integer NOT NULL CHECK (total_paise >= 0),
  currency text NOT NULL DEFAULT 'INR',
  delivery_address_snapshot text NOT NULL DEFAULT '',
  delivery_city_snapshot text NOT NULL DEFAULT '',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  placed_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_groups_user_placed
  ON public.order_groups(user_id, placed_at DESC);

DROP TRIGGER IF EXISTS trg_order_groups_updated_at ON public.order_groups;
CREATE TRIGGER trg_order_groups_updated_at
  BEFORE UPDATE ON public.order_groups
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.order_groups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS order_groups_select_own ON public.order_groups;
CREATE POLICY order_groups_select_own ON public.order_groups
  FOR SELECT USING (auth.uid() = user_id);

REVOKE ALL ON public.order_groups FROM PUBLIC, anon;
GRANT SELECT ON public.order_groups TO authenticated;
GRANT ALL ON public.order_groups TO service_role;

-- 3. Link child restaurant orders to parent checkout group (nullable for historical orders).
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS order_group_id uuid REFERENCES public.order_groups(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_orders_group
  ON public.orders(order_group_id)
  WHERE order_group_id IS NOT NULL;

-- 4. Aggregate checkout confirmations binding ALL participating restaurant carts atomically.
CREATE TABLE IF NOT EXISTS public.checkout_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  cart_ids uuid[] NOT NULL,
  cart_refs jsonb NOT NULL,
  subtotal_paise integer NOT NULL CHECK (subtotal_paise >= 0),
  delivery_fee_paise integer NOT NULL CHECK (delivery_fee_paise >= 0),
  tax_paise integer NOT NULL CHECK (tax_paise >= 0),
  total_paise integer NOT NULL CHECK (total_paise >= 0),
  delivery_address_snapshot text NOT NULL DEFAULT '',
  delivery_city_snapshot text NOT NULL DEFAULT '',
  requires_high_value_ack boolean NOT NULL DEFAULT false,
  high_value_acknowledged boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  invalidated_at timestamptz,
  order_group_id uuid REFERENCES public.order_groups(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_checkout_confirmations_cart_ids
  ON public.checkout_confirmations USING gin(cart_ids);

CREATE INDEX IF NOT EXISTS idx_checkout_confirmations_user_expires
  ON public.checkout_confirmations(user_id, expires_at DESC);

ALTER TABLE public.checkout_confirmations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS checkout_confirmations_select_own ON public.checkout_confirmations;
CREATE POLICY checkout_confirmations_select_own ON public.checkout_confirmations
  FOR SELECT USING (auth.uid() = user_id);

REVOKE ALL ON public.checkout_confirmations FROM PUBLIC, anon;
GRANT SELECT ON public.checkout_confirmations TO authenticated;
GRANT ALL ON public.checkout_confirmations TO service_role;

-- 5. Atomic Multi-Restaurant Order Placement RPC (SECURITY DEFINER, SET search_path = '').
--    Locks confirmation, locks ALL participating carts in deterministic id order,
--    revalidates versions/prices/hours/city/availability/diet/allergens/high-value ack,
--    creates 1 parent order_group + N child restaurant orders in ONE transaction.
CREATE OR REPLACE FUNCTION public.place_order_group_from_confirmation(
  p_user_id uuid,
  p_token_hash text,
  p_high_value_acknowledged boolean DEFAULT false,
  p_simulator_interval_seconds integer DEFAULT 30,
  p_open_restaurant_ids text[] DEFAULT '{}'::text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conf public.checkout_confirmations%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_group public.order_groups%ROWTYPE;
  v_cart public.carts%ROWTYPE;
  v_rest public.restaurants%ROWTYPE;
  v_dish public.dishes%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_ref jsonb;
  v_item record;
  v_snap_item jsonb;
  v_cart_id uuid;
  v_expected_version integer;
  v_rest_id text;
  v_live_count integer;
  v_snap_count integer;
  v_rest_subtotal integer;
  v_rest_delivery_fee integer;
  v_rest_tax integer;
  v_rest_total integer;
  v_rest_eta integer;
  v_rest_eta_approx boolean;
  v_total_subtotal integer := 0;
  v_total_delivery_fee integer := 0;
  v_total_tax integer := 0;
  v_total_amount integer := 0;
  v_total_items integer := 0;
  v_rest_count integer := 0;
  v_next_at timestamptz;
  v_child_orders jsonb := '[]'::jsonb;
  v_cust_city_norm text;
  v_rest_city_norm text;
BEGIN
  -- 1. Lock confirmation row to prevent concurrent duplicate checkouts
  SELECT * INTO v_conf
  FROM public.checkout_confirmations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_NOT_FOUND', 'message', 'Invalid confirmation ID.');
  END IF;

  IF v_conf.user_id <> p_user_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_FORBIDDEN', 'message', 'Confirmation ID does not belong to the authenticated user.');
  END IF;

  IF v_conf.consumed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'CONFIRMATION_ALREADY_USED',
      'message', 'This confirmation ID has already been used.',
      'order_group_id', v_conf.order_group_id
    );
  END IF;

  IF v_conf.invalidated_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_INVALIDATED', 'message', 'Your basket changed after preview. Please create a fresh order preview.');
  END IF;

  IF v_conf.expires_at <= pg_catalog.now() THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_EXPIRED', 'message', 'Order preview has expired. Please preview your order again.');
  END IF;

  v_rest_count := pg_catalog.jsonb_array_length(COALESCE(v_conf.cart_refs, '[]'::jsonb));
  IF v_rest_count < 1 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'EMPTY_CART', 'message', 'Preview contains no restaurants.');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_user_id;
  v_cust_city_norm := pg_catalog.lower(pg_catalog.btrim(COALESCE(v_conf.delivery_city_snapshot, v_profile.city, '')));
  IF v_cust_city_norm = 'bangalore' THEN v_cust_city_norm := 'bengaluru'; END IF;
  IF v_cust_city_norm = 'bombay' THEN v_cust_city_norm := 'mumbai'; END IF;
  IF v_cust_city_norm = 'madras' THEN v_cust_city_norm := 'chennai'; END IF;

  -- 2. Lock ALL participating carts in deterministic UUID order (deadlock-free)
  PERFORM 1
  FROM public.carts c
  WHERE c.id = ANY(v_conf.cart_ids)
  ORDER BY c.id
  FOR UPDATE;

  -- 3. Pre-validate EVERY restaurant group BEFORE writing parent or any child order
  FOR v_ref IN
    SELECT elem FROM pg_catalog.jsonb_array_elements(v_conf.cart_refs) AS elem ORDER BY (elem->>'cart_id')
  LOOP
    v_cart_id := (v_ref->>'cart_id')::uuid;
    v_expected_version := (v_ref->>'cart_version')::integer;
    v_rest_id := v_ref->>'restaurant_id';

    SELECT * INTO v_cart FROM public.carts WHERE id = v_cart_id;
    IF NOT FOUND OR v_cart.user_id <> p_user_id OR v_cart.status <> 'active' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_NOT_ACTIVE', 'message', 'One of the restaurant carts is no longer active. Please preview again.');
    END IF;

    IF v_cart.cart_version <> v_expected_version OR v_cart.restaurant_id IS DISTINCT FROM v_rest_id THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_MODIFIED', 'message', 'One of the restaurant carts changed after preview. Please preview again.');
    END IF;

    SELECT * INTO v_rest FROM public.restaurants WHERE id = v_rest_id FOR SHARE;
    IF NOT FOUND OR NOT v_rest.is_open OR NOT (v_rest.id = ANY(COALESCE(p_open_restaurant_ids, '{}'::text[]))) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'RESTAURANT_CLOSED', 'message', pg_catalog.format('Restaurant %s is currently closed and cannot accept orders.', COALESCE(v_rest.name, v_rest_id)));
    END IF;

    v_rest_city_norm := pg_catalog.lower(pg_catalog.btrim(COALESCE(v_rest.city, '')));
    IF v_rest_city_norm = 'bangalore' THEN v_rest_city_norm := 'bengaluru'; END IF;
    IF v_rest_city_norm = 'bombay' THEN v_rest_city_norm := 'mumbai'; END IF;
    IF v_rest_city_norm = 'madras' THEN v_rest_city_norm := 'chennai'; END IF;
    IF v_cust_city_norm <> '' AND v_rest_city_norm <> '' AND v_cust_city_norm <> v_rest_city_norm THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CROSS_CITY_DELIVERY_UNSUPPORTED', 'message', pg_catalog.format('Cross-city delivery from %s (%s) to %s is not supported.', v_rest.name, v_rest.city, v_conf.delivery_city_snapshot));
    END IF;

    SELECT pg_catalog.count(*) INTO v_live_count FROM public.cart_items WHERE cart_id = v_cart.id;
    v_snap_count := pg_catalog.jsonb_array_length(COALESCE(v_ref->'items', '[]'::jsonb));
    IF v_live_count = 0 OR v_live_count <> v_snap_count THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', pg_catalog.format('Items in %s changed after preview. Please preview again.', v_rest.name));
    END IF;

    v_rest_subtotal := 0;
    FOR v_item IN
      SELECT ci.dish_id, ci.quantity, ci.unit_price_paise, ci.notes
      FROM public.cart_items ci
      WHERE ci.cart_id = v_cart.id
      ORDER BY ci.dish_id
    LOOP
      SELECT * INTO v_dish FROM public.dishes WHERE id = v_item.dish_id FOR SHARE;
      IF NOT FOUND OR NOT v_dish.is_available THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DISH_UNAVAILABLE', 'message', pg_catalog.format('Dish %s is no longer available.', v_item.dish_id));
      END IF;
      IF v_dish.restaurant_id <> v_rest_id THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', 'Dish restaurant mismatch detected.');
      END IF;

      SELECT elem INTO v_snap_item
      FROM pg_catalog.jsonb_array_elements(v_ref->'items') AS elem
      WHERE elem->>'dish_id' = v_item.dish_id
      LIMIT 1;

      IF v_snap_item IS NULL OR (v_snap_item->>'quantity')::integer <> v_item.quantity THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', 'Cart items or quantities changed after preview.');
      END IF;
      IF v_dish.price_paise <> (v_snap_item->>'unit_price_paise')::integer THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'message', pg_catalog.format('Price changed for %s. Please preview again.', v_dish.name));
      END IF;

      -- Fail-closed dietary check (including missing veg_type across ALL modes)
      IF v_profile.id IS NOT NULL THEN
        IF v_dish.veg_type IS NULL OR v_dish.veg_type NOT IN ('veg', 'egg', 'nonveg') THEN
          RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dietary classification is missing for %s.', v_dish.name));
        END IF;

        IF COALESCE(v_profile.diet_enforcement_mode, 'strict') = 'strict' THEN
          IF v_profile.diet = 'veg' AND v_dish.veg_type <> 'veg' THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s violates your strict vegetarian restriction.', v_dish.name));
          ELSIF v_profile.diet = 'jain' AND (v_dish.veg_type <> 'veg' OR v_dish.jain_friendly IS DISTINCT FROM true) THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s is not verified Jain-friendly.', v_dish.name));
          ELSIF v_profile.diet = 'eggetarian' AND v_dish.veg_type NOT IN ('veg', 'egg') THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s violates your strict eggetarian restriction.', v_dish.name));
          END IF;
        END IF;

        -- Allergens are ALWAYS strict across every restaurant & every dish
        IF pg_catalog.array_length(v_profile.allergens, 1) IS NOT NULL AND pg_catalog.array_length(v_profile.allergens, 1) > 0 THEN
          IF v_dish.allergens IS NULL THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ALLERGEN_METADATA_UNKNOWN', 'message', pg_catalog.format('Allergen metadata unavailable for %s.', v_dish.name));
          END IF;
          IF v_dish.allergens && v_profile.allergens THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ALLERGEN_CONFLICT', 'message', pg_catalog.format('Dish %s contains a restricted allergen.', v_dish.name));
          END IF;
        END IF;
      END IF;

      v_rest_subtotal := v_rest_subtotal + (v_dish.price_paise * v_item.quantity);
      v_total_items := v_total_items + v_item.quantity;
    END LOOP;

    IF v_rest_subtotal <> (v_ref->>'subtotal_paise')::integer THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'message', pg_catalog.format('Subtotal changed for %s since preview.', v_rest.name));
    END IF;

    v_total_subtotal := v_total_subtotal + v_rest_subtotal;
    v_total_delivery_fee := v_total_delivery_fee + (v_ref->>'delivery_fee_paise')::integer;
    v_total_tax := v_total_tax + (v_ref->>'tax_paise')::integer;
    v_total_amount := v_total_amount + (v_ref->>'total_paise')::integer;
  END LOOP;

  IF v_total_subtotal <> v_conf.subtotal_paise OR v_total_amount <> v_conf.total_paise THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'message', 'Aggregate checkout total changed since preview.');
  END IF;

  -- 4. High-value check on COMBINED checkout total (> ₹2,000) without consuming confirmation!
  IF v_conf.requires_high_value_ack AND NOT COALESCE(p_high_value_acknowledged, false) THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'HIGH_VALUE_ACK_REQUIRED',
      'message', 'Combined checkout total exceeds ₹2,000 and requires an additional explicit high-value acknowledgement before placing. Retry place_order with the same confirmation_id and high_value_acknowledged: true after the user confirms.',
      'total_paise', v_conf.total_paise,
      'threshold_rupees', 2000
    );
  END IF;

  -- 5. Create parent order_group + ALL child restaurant orders atomically
  INSERT INTO public.order_groups (
    user_id, status, restaurant_count, item_count,
    subtotal_paise, delivery_fee_paise, tax_paise, total_paise,
    currency, delivery_address_snapshot, delivery_city_snapshot,
    metadata, placed_at
  )
  VALUES (
    p_user_id, 'PLACED', v_rest_count, v_total_items,
    v_total_subtotal, v_total_delivery_fee, v_total_tax, v_total_amount,
    'INR', v_conf.delivery_address_snapshot, v_conf.delivery_city_snapshot,
    pg_catalog.jsonb_build_object('simulation', true, 'high_value_acknowledged', COALESCE(p_high_value_acknowledged, false)),
    pg_catalog.now()
  )
  RETURNING * INTO v_group;

  v_next_at := pg_catalog.now() + pg_catalog.make_interval(secs => GREATEST(1, p_simulator_interval_seconds));

  FOR v_ref IN
    SELECT elem FROM pg_catalog.jsonb_array_elements(v_conf.cart_refs) AS elem ORDER BY (elem->>'cart_id')
  LOOP
    v_cart_id := (v_ref->>'cart_id')::uuid;
    v_rest_id := v_ref->>'restaurant_id';
    v_rest_subtotal := (v_ref->>'subtotal_paise')::integer;
    v_rest_delivery_fee := (v_ref->>'delivery_fee_paise')::integer;
    v_rest_tax := (v_ref->>'tax_paise')::integer;
    v_rest_total := (v_ref->>'total_paise')::integer;
    v_rest_eta := (v_ref->>'eta_minutes')::integer;
    v_rest_eta_approx := COALESCE((v_ref->>'eta_is_approximate')::boolean, false);

    SELECT * INTO v_rest FROM public.restaurants WHERE id = v_rest_id;

    INSERT INTO public.orders (
      user_id, order_group_id, restaurant_id, restaurant_name_snapshot, status,
      subtotal_paise, delivery_fee_paise, tax_paise, total_paise,
      delivery_address_snapshot, delivery_city_snapshot,
      eta_minutes, eta_is_approximate, next_transition_at, placed_at
    )
    VALUES (
      p_user_id, v_group.id, v_rest.id, v_rest.name, 'PLACED',
      v_rest_subtotal, v_rest_delivery_fee, v_rest_tax, v_rest_total,
      v_conf.delivery_address_snapshot, v_conf.delivery_city_snapshot,
      v_rest_eta, v_rest_eta_approx, v_next_at, pg_catalog.now()
    )
    RETURNING * INTO v_order;

    INSERT INTO public.order_items (
      order_id, dish_id, dish_name_snapshot, quantity, unit_price_paise, line_total_paise, notes
    )
    SELECT
      v_order.id, d.id, d.name, ci.quantity, d.price_paise, d.price_paise * ci.quantity, ci.notes
    FROM public.cart_items ci
    JOIN public.dishes d ON d.id = ci.dish_id
    WHERE ci.cart_id = v_cart_id;

    INSERT INTO public.order_status_events (order_id, from_status, to_status, reason)
    VALUES (v_order.id, NULL, 'PLACED', 'Order placed under combined multi-restaurant checkout.');

    UPDATE public.carts
    SET status = 'ordered',
        cart_version = cart_version + 1
    WHERE id = v_cart_id;

    v_child_orders := v_child_orders || pg_catalog.to_jsonb(v_order);
  END LOOP;

  -- 6. Consume aggregate confirmation atomically
  UPDATE public.checkout_confirmations
  SET consumed_at = pg_catalog.now(),
      order_group_id = v_group.id,
      high_value_acknowledged = COALESCE(p_high_value_acknowledged, false)
  WHERE id = v_conf.id;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'order_group', pg_catalog.to_jsonb(v_group),
    'orders', v_child_orders
  );
END;
$$;

REVOKE ALL ON FUNCTION public.place_order_group_from_confirmation(uuid, text, boolean, integer, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_order_group_from_confirmation(uuid, text, boolean, integer, text[]) TO service_role;

-- 6. Atomic Parent Checkout Cancellation RPC (prevents silent partial cancellation).
CREATE OR REPLACE FUNCTION public.cancel_order_group_atomic(
  p_user_id uuid,
  p_order_group_id uuid,
  p_reason text DEFAULT 'Cancelled by user.'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_group public.order_groups%ROWTYPE;
  v_child public.orders%ROWTYPE;
  v_cancellable jsonb := '[]'::jsonb;
  v_non_cancellable jsonb := '[]'::jsonb;
  v_cancelled_count integer := 0;
  v_non_cancel_count integer := 0;
  v_updated_orders jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_group FROM public.order_groups WHERE id = p_order_group_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ORDER_NOT_FOUND', 'message', 'Checkout group not found.');
  END IF;
  IF v_group.user_id <> p_user_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ORDER_FORBIDDEN', 'message', 'Checkout group does not belong to the authenticated user.');
  END IF;

  -- Lock all child orders in deterministic order
  FOR v_child IN
    SELECT * FROM public.orders WHERE order_group_id = p_order_group_id ORDER BY id FOR UPDATE
  LOOP
    IF v_child.status IN ('PLACED', 'ACCEPTED') THEN
      v_cancellable := v_cancellable || pg_catalog.jsonb_build_object('id', v_child.id, 'restaurant_name', v_child.restaurant_name_snapshot, 'status', v_child.status);
      v_cancelled_count := v_cancelled_count + 1;
    ELSIF v_child.status <> 'CANCELLED' THEN
      v_non_cancellable := v_non_cancellable || pg_catalog.jsonb_build_object('id', v_child.id, 'restaurant_name', v_child.restaurant_name_snapshot, 'status', v_child.status);
      v_non_cancel_count := v_non_cancel_count + 1;
    END IF;
  END LOOP;

  IF v_cancelled_count = 0 THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'ORDER_NOT_CANCELLABLE',
      'message', 'None of the orders in this checkout can be cancelled anymore.',
      'non_cancellable_orders', v_non_cancellable
    );
  END IF;

  -- Never silently cancel only a subset of restaurants
  IF v_non_cancel_count > 0 THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'PARTIAL_CANCELLATION_CONFIRMATION_REQUIRED',
      'message', 'Some restaurant orders in this checkout have already progressed past cancellation. Confirm which eligible child orders you want to cancel individually.',
      'cancellable_orders', v_cancellable,
      'non_cancellable_orders', v_non_cancellable
    );
  END IF;

  FOR v_child IN
    SELECT * FROM public.orders WHERE order_group_id = p_order_group_id AND status IN ('PLACED', 'ACCEPTED') ORDER BY id
  LOOP
    UPDATE public.orders
    SET status = 'CANCELLED',
        cancellation_reason = COALESCE(p_reason, 'Cancelled by user.'),
        next_transition_at = NULL
    WHERE id = v_child.id;

    INSERT INTO public.order_status_events (order_id, from_status, to_status, reason)
    VALUES (v_child.id, v_child.status, 'CANCELLED', COALESCE(p_reason, 'Cancelled by user.'));
  END LOOP;

  UPDATE public.order_groups
  SET status = 'CANCELLED'
  WHERE id = p_order_group_id
  RETURNING * INTO v_group;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(o) ORDER BY o.id), '[]'::jsonb)
  INTO v_updated_orders
  FROM public.orders o
  WHERE o.order_group_id = p_order_group_id;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'order_group', pg_catalog.to_jsonb(v_group),
    'orders', v_updated_orders
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_order_group_atomic(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_order_group_atomic(uuid, uuid, text) TO service_role;



-- =============================================================================
-- Twiggy Genie — Smart Budget Management, One-Time Checkout Authorization &
-- Database-Owned Clock Authority (additive migration 0009)
-- =============================================================================

-- 1. Extend conversations.agent_state with AWAITING_BUDGET_AUTHORIZATION.
ALTER TABLE public.conversations
  DROP CONSTRAINT IF EXISTS conversations_agent_state_check;

ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_agent_state_check CHECK (
    agent_state = ANY (ARRAY[
      'IDLE'::text,
      'COLLECTING_ITEMS'::text,
      'CART_READY'::text,
      'PREVIEW_CREATED'::text,
      'AWAITING_BUDGET_AUTHORIZATION'::text,
      'AWAITING_USER_CONFIRMATION'::text,
      'AWAITING_HIGH_VALUE_ACKNOWLEDGEMENT'::text,
      'ORDER_PLACED'::text,
      'PREVIEW_EXPIRED'::text,
      'ACTION_FAILED'::text
    ])
  );

-- 2. Dedicated one-time checkout budget authorizations table.
--    Never stores raw opaque tokens (SHA-256 hex digest only).
--    Uses PostgreSQL clock_timestamp() as the single clock authority.
CREATE TABLE IF NOT EXISTS public.checkout_budget_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  basket_fingerprint text NOT NULL CHECK (char_length(basket_fingerprint) >= 16),
  cart_ids uuid[] NOT NULL,
  profile_budget_paise_snapshot integer,
  required_amount_paise integer NOT NULL CHECK (required_amount_paise >= 0),
  authorized_budget_paise integer CHECK (authorized_budget_paise IS NULL OR authorized_budget_paise >= 0),
  currency text NOT NULL DEFAULT 'INR',
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'authorized', 'consumed', 'invalidated', 'expired')
  ),
  authorization_source text CHECK (
    authorization_source IS NULL OR authorization_source IN ('rest_ui', 'genie_chat')
  ),
  conversation_id uuid REFERENCES public.conversations(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL DEFAULT (pg_catalog.clock_timestamp() + interval '10 minutes'),
  authorized_at timestamptz,
  consumed_at timestamptz,
  invalidated_at timestamptz,
  order_group_id uuid REFERENCES public.order_groups(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_budget_auth_user_status_expires
  ON public.checkout_budget_authorizations(user_id, status, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_budget_auth_cart_ids
  ON public.checkout_budget_authorizations USING gin(cart_ids);

CREATE INDEX IF NOT EXISTS idx_budget_auth_user_fingerprint
  ON public.checkout_budget_authorizations(user_id, basket_fingerprint);

DROP TRIGGER IF EXISTS trg_checkout_budget_auth_updated_at ON public.checkout_budget_authorizations;
CREATE TRIGGER trg_checkout_budget_auth_updated_at
  BEFORE UPDATE ON public.checkout_budget_authorizations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.checkout_budget_authorizations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS checkout_budget_auth_select_own ON public.checkout_budget_authorizations;
CREATE POLICY checkout_budget_auth_select_own ON public.checkout_budget_authorizations
  FOR SELECT USING (auth.uid() = user_id);

REVOKE ALL ON public.checkout_budget_authorizations FROM PUBLIC, anon;
GRANT SELECT ON public.checkout_budget_authorizations TO authenticated;
GRANT ALL ON public.checkout_budget_authorizations TO service_role;

-- 3. Bind optional one-time budget authorization to aggregate checkout confirmations.
ALTER TABLE public.checkout_confirmations
  ADD COLUMN IF NOT EXISTS budget_authorization_id uuid
    REFERENCES public.checkout_budget_authorizations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_checkout_confirmations_budget_auth
  ON public.checkout_confirmations(budget_authorization_id)
  WHERE budget_authorization_id IS NOT NULL;

-- 4. Update place_order_group_from_confirmation to:
--    (a) enforce DB clock_timestamp() for confirmation & budget-auth expiry
--    (b) re-verify saved profile budget OR bound one-time budget authorization under FOR UPDATE lock
--    (c) atomically consume the budget authorization alongside parent+child order creation
CREATE OR REPLACE FUNCTION public.place_order_group_from_confirmation(
  p_user_id uuid,
  p_token_hash text,
  p_high_value_acknowledged boolean DEFAULT false,
  p_simulator_interval_seconds integer DEFAULT 30,
  p_open_restaurant_ids text[] DEFAULT '{}'::text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conf public.checkout_confirmations%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_budget_auth public.checkout_budget_authorizations%ROWTYPE;
  v_group public.order_groups%ROWTYPE;
  v_cart public.carts%ROWTYPE;
  v_rest public.restaurants%ROWTYPE;
  v_dish public.dishes%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_ref jsonb;
  v_item record;
  v_snap_item jsonb;
  v_cart_id uuid;
  v_expected_version integer;
  v_rest_id text;
  v_live_count integer;
  v_snap_count integer;
  v_rest_subtotal integer;
  v_rest_delivery_fee integer;
  v_rest_tax integer;
  v_rest_total integer;
  v_rest_eta integer;
  v_rest_eta_approx boolean;
  v_total_subtotal integer := 0;
  v_total_delivery_fee integer := 0;
  v_total_tax integer := 0;
  v_total_amount integer := 0;
  v_total_items integer := 0;
  v_rest_count integer := 0;
  v_next_at timestamptz;
  v_child_orders jsonb := '[]'::jsonb;
  v_cust_city_norm text;
  v_rest_city_norm text;
  v_db_now timestamptz;
  v_has_budget_auth boolean := false;
BEGIN
  v_db_now := pg_catalog.clock_timestamp();

  -- 1. Lock confirmation row to prevent concurrent duplicate checkouts
  SELECT * INTO v_conf
  FROM public.checkout_confirmations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_NOT_FOUND', 'message', 'Invalid confirmation ID.');
  END IF;

  IF v_conf.user_id <> p_user_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_FORBIDDEN', 'message', 'Confirmation ID does not belong to the authenticated user.');
  END IF;

  IF v_conf.consumed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'CONFIRMATION_ALREADY_USED',
      'message', 'This confirmation ID has already been used.',
      'order_group_id', v_conf.order_group_id
    );
  END IF;

  IF v_conf.invalidated_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_INVALIDATED', 'message', 'Your basket changed after preview. Please create a fresh order preview.');
  END IF;

  IF v_conf.expires_at <= v_db_now THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_EXPIRED', 'message', 'Order preview has expired. Please preview your order again.');
  END IF;

  v_rest_count := pg_catalog.jsonb_array_length(COALESCE(v_conf.cart_refs, '[]'::jsonb));
  IF v_rest_count < 1 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'EMPTY_CART', 'message', 'Preview contains no restaurants.');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_user_id;
  v_cust_city_norm := pg_catalog.lower(pg_catalog.btrim(COALESCE(v_conf.delivery_city_snapshot, v_profile.city, '')));
  IF v_cust_city_norm = 'bangalore' THEN v_cust_city_norm := 'bengaluru'; END IF;
  IF v_cust_city_norm = 'bombay' THEN v_cust_city_norm := 'mumbai'; END IF;
  IF v_cust_city_norm = 'madras' THEN v_cust_city_norm := 'chennai'; END IF;

  -- 2. Lock ALL participating carts in deterministic UUID order (deadlock-free)
  PERFORM 1
  FROM public.carts c
  WHERE c.id = ANY(v_conf.cart_ids)
  ORDER BY c.id
  FOR UPDATE;

  -- 3. Pre-validate EVERY restaurant group BEFORE writing parent or any child order
  FOR v_ref IN
    SELECT elem FROM pg_catalog.jsonb_array_elements(v_conf.cart_refs) AS elem ORDER BY (elem->>'cart_id')
  LOOP
    v_cart_id := (v_ref->>'cart_id')::uuid;
    v_expected_version := (v_ref->>'cart_version')::integer;
    v_rest_id := v_ref->>'restaurant_id';

    SELECT * INTO v_cart FROM public.carts WHERE id = v_cart_id;
    IF NOT FOUND OR v_cart.user_id <> p_user_id OR v_cart.status <> 'active' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_NOT_ACTIVE', 'message', 'One of the restaurant carts is no longer active. Please preview again.');
    END IF;

    IF v_cart.cart_version <> v_expected_version OR v_cart.restaurant_id IS DISTINCT FROM v_rest_id THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_MODIFIED', 'message', 'One of the restaurant carts changed after preview. Please preview again.');
    END IF;

    SELECT * INTO v_rest FROM public.restaurants WHERE id = v_rest_id FOR SHARE;
    IF NOT FOUND OR NOT v_rest.is_open OR NOT (v_rest.id = ANY(COALESCE(p_open_restaurant_ids, '{}'::text[]))) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'RESTAURANT_CLOSED', 'message', pg_catalog.format('Restaurant %s is currently closed and cannot accept orders.', COALESCE(v_rest.name, v_rest_id)));
    END IF;

    v_rest_city_norm := pg_catalog.lower(pg_catalog.btrim(COALESCE(v_rest.city, '')));
    IF v_rest_city_norm = 'bangalore' THEN v_rest_city_norm := 'bengaluru'; END IF;
    IF v_rest_city_norm = 'bombay' THEN v_rest_city_norm := 'mumbai'; END IF;
    IF v_rest_city_norm = 'madras' THEN v_rest_city_norm := 'chennai'; END IF;
    IF v_cust_city_norm <> '' AND v_rest_city_norm <> '' AND v_cust_city_norm <> v_rest_city_norm THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CROSS_CITY_DELIVERY_UNSUPPORTED', 'message', pg_catalog.format('Cross-city delivery from %s (%s) to %s is not supported.', v_rest.name, v_rest.city, v_conf.delivery_city_snapshot));
    END IF;

    SELECT pg_catalog.count(*) INTO v_live_count FROM public.cart_items WHERE cart_id = v_cart.id;
    v_snap_count := pg_catalog.jsonb_array_length(COALESCE(v_ref->'items', '[]'::jsonb));
    IF v_live_count = 0 OR v_live_count <> v_snap_count THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', pg_catalog.format('Items in %s changed after preview. Please preview again.', v_rest.name));
    END IF;

    v_rest_subtotal := 0;
    FOR v_item IN
      SELECT ci.dish_id, ci.quantity, ci.unit_price_paise, ci.notes
      FROM public.cart_items ci
      WHERE ci.cart_id = v_cart.id
      ORDER BY ci.dish_id
    LOOP
      SELECT * INTO v_dish FROM public.dishes WHERE id = v_item.dish_id FOR SHARE;
      IF NOT FOUND OR NOT v_dish.is_available THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DISH_UNAVAILABLE', 'message', pg_catalog.format('Dish %s is no longer available.', v_item.dish_id));
      END IF;
      IF v_dish.restaurant_id <> v_rest_id THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', 'Dish restaurant mismatch detected.');
      END IF;

      SELECT elem INTO v_snap_item
      FROM pg_catalog.jsonb_array_elements(v_ref->'items') AS elem
      WHERE elem->>'dish_id' = v_item.dish_id
      LIMIT 1;

      IF v_snap_item IS NULL OR (v_snap_item->>'quantity')::integer <> v_item.quantity THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', 'Cart items or quantities changed after preview.');
      END IF;
      IF v_dish.price_paise <> (v_snap_item->>'unit_price_paise')::integer THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'message', pg_catalog.format('Price changed for %s. Please preview again.', v_dish.name));
      END IF;

      -- Fail-closed dietary check (including missing veg_type across ALL modes)
      IF v_profile.id IS NOT NULL THEN
        IF v_dish.veg_type IS NULL OR v_dish.veg_type NOT IN ('veg', 'egg', 'nonveg') THEN
          RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dietary classification is missing for %s.', v_dish.name));
        END IF;

        IF COALESCE(v_profile.diet_enforcement_mode, 'strict') = 'strict' THEN
          IF v_profile.diet = 'veg' AND v_dish.veg_type <> 'veg' THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s violates your strict vegetarian restriction.', v_dish.name));
          ELSIF v_profile.diet = 'jain' AND (v_dish.veg_type <> 'veg' OR v_dish.jain_friendly IS DISTINCT FROM true) THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s is not verified Jain-friendly.', v_dish.name));
          ELSIF v_profile.diet = 'eggetarian' AND v_dish.veg_type NOT IN ('veg', 'egg') THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s violates your strict eggetarian restriction.', v_dish.name));
          END IF;
        END IF;

        -- Allergens are ALWAYS strict across every restaurant & every dish
        IF pg_catalog.array_length(v_profile.allergens, 1) IS NOT NULL AND pg_catalog.array_length(v_profile.allergens, 1) > 0 THEN
          IF v_dish.allergens IS NULL THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ALLERGEN_METADATA_UNKNOWN', 'message', pg_catalog.format('Allergen metadata unavailable for %s.', v_dish.name));
          END IF;
          IF v_dish.allergens && v_profile.allergens THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ALLERGEN_CONFLICT', 'message', pg_catalog.format('Dish %s contains a restricted allergen.', v_dish.name));
          END IF;
        END IF;
      END IF;

      v_rest_subtotal := v_rest_subtotal + (v_dish.price_paise * v_item.quantity);
      v_total_items := v_total_items + v_item.quantity;
    END LOOP;

    IF v_rest_subtotal <> (v_ref->>'subtotal_paise')::integer THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'message', pg_catalog.format('Subtotal changed for %s since preview.', v_rest.name));
    END IF;

    v_total_subtotal := v_total_subtotal + v_rest_subtotal;
    v_total_delivery_fee := v_total_delivery_fee + (v_ref->>'delivery_fee_paise')::integer;
    v_total_tax := v_total_tax + (v_ref->>'tax_paise')::integer;
    v_total_amount := v_total_amount + (v_ref->>'total_paise')::integer;
  END LOOP;

  IF v_total_subtotal <> v_conf.subtotal_paise OR v_total_amount <> v_conf.total_paise THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'message', 'Aggregate checkout total changed since preview.');
  END IF;

  -- 4. Revalidate saved default budget OR bound one-time budget authorization atomically
  IF v_conf.budget_authorization_id IS NOT NULL THEN
    SELECT * INTO v_budget_auth
    FROM public.checkout_budget_authorizations
    WHERE id = v_conf.budget_authorization_id
    FOR UPDATE;

    IF NOT FOUND OR v_budget_auth.user_id <> p_user_id THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'BUDGET_AUTHORIZATION_INVALID', 'message', 'Checkout budget authorization is invalid.');
    END IF;
    IF v_budget_auth.consumed_at IS NOT NULL OR v_budget_auth.status = 'consumed' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'BUDGET_AUTHORIZATION_INVALID', 'message', 'Checkout budget authorization has already been consumed.');
    END IF;
    IF v_budget_auth.invalidated_at IS NOT NULL OR v_budget_auth.status = 'invalidated' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'BUDGET_AUTHORIZATION_INVALID', 'message', 'Checkout budget authorization was invalidated. Please preview again.');
    END IF;
    IF v_budget_auth.status <> 'authorized' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'BUDGET_OVERRIDE_REQUIRED', 'message', 'Explicit one-time budget authorization is required before placing this order.');
    END IF;
    IF v_budget_auth.expires_at <= v_db_now THEN
      UPDATE public.checkout_budget_authorizations SET status = 'expired' WHERE id = v_budget_auth.id;
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'BUDGET_AUTHORIZATION_EXPIRED', 'message', 'One-time budget authorization has expired. Please preview again.');
    END IF;
    IF v_budget_auth.profile_budget_paise_snapshot IS DISTINCT FROM v_profile.default_budget_paise THEN
      UPDATE public.checkout_budget_authorizations SET status = 'invalidated', invalidated_at = v_db_now WHERE id = v_budget_auth.id;
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'BUDGET_AUTHORIZATION_INVALID', 'message', 'Your saved profile budget changed after authorization. Please preview again.');
    END IF;
    IF v_budget_auth.authorized_budget_paise IS NULL OR v_total_amount > v_budget_auth.authorized_budget_paise THEN
      RETURN pg_catalog.jsonb_build_object(
        'ok', false,
        'code', 'BUDGET_OVERRIDE_REQUIRED',
        'message', 'Checkout total exceeds your authorized one-time budget. Please authorize the updated total.',
        'total_paise', v_total_amount
      );
    END IF;
    v_has_budget_auth := true;
  ELSIF v_profile.id IS NOT NULL AND v_profile.default_budget_paise IS NOT NULL AND v_total_amount > v_profile.default_budget_paise THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'BUDGET_OVERRIDE_REQUIRED',
      'message', 'Checkout total exceeds your saved default budget. Explicit one-time budget authorization is required.',
      'total_paise', v_total_amount
    );
  END IF;

  -- 5. High-value check on COMBINED checkout total (> ₹2,000) without consuming confirmation or budget auth!
  IF v_conf.requires_high_value_ack AND NOT COALESCE(p_high_value_acknowledged, false) THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'HIGH_VALUE_ACK_REQUIRED',
      'message', 'Combined checkout total exceeds ₹2,000 and requires an additional explicit high-value acknowledgement before placing. Retry place_order with the same confirmation_id and high_value_acknowledged: true after the user confirms.',
      'total_paise', v_conf.total_paise,
      'threshold_rupees', 2000
    );
  END IF;

  -- 6. Create parent order_group + ALL child restaurant orders atomically
  INSERT INTO public.order_groups (
    user_id, status, restaurant_count, item_count,
    subtotal_paise, delivery_fee_paise, tax_paise, total_paise,
    currency, delivery_address_snapshot, delivery_city_snapshot,
    metadata, placed_at
  )
  VALUES (
    p_user_id, 'PLACED', v_rest_count, v_total_items,
    v_total_subtotal, v_total_delivery_fee, v_total_tax, v_total_amount,
    'INR', v_conf.delivery_address_snapshot, v_conf.delivery_city_snapshot,
    pg_catalog.jsonb_build_object(
      'simulation', true,
      'high_value_acknowledged', COALESCE(p_high_value_acknowledged, false),
      'one_time_budget_authorized', v_has_budget_auth,
      'authorized_budget_paise', CASE WHEN v_has_budget_auth THEN v_budget_auth.authorized_budget_paise ELSE NULL END
    ),
    v_db_now
  )
  RETURNING * INTO v_group;

  v_next_at := v_db_now + pg_catalog.make_interval(secs => GREATEST(1, p_simulator_interval_seconds));

  FOR v_ref IN
    SELECT elem FROM pg_catalog.jsonb_array_elements(v_conf.cart_refs) AS elem ORDER BY (elem->>'cart_id')
  LOOP
    v_cart_id := (v_ref->>'cart_id')::uuid;
    v_rest_id := v_ref->>'restaurant_id';
    v_rest_subtotal := (v_ref->>'subtotal_paise')::integer;
    v_rest_delivery_fee := (v_ref->>'delivery_fee_paise')::integer;
    v_rest_tax := (v_ref->>'tax_paise')::integer;
    v_rest_total := (v_ref->>'total_paise')::integer;
    v_rest_eta := (v_ref->>'eta_minutes')::integer;
    v_rest_eta_approx := COALESCE((v_ref->>'eta_is_approximate')::boolean, false);

    SELECT * INTO v_rest FROM public.restaurants WHERE id = v_rest_id;

    INSERT INTO public.orders (
      user_id, order_group_id, restaurant_id, restaurant_name_snapshot, status,
      subtotal_paise, delivery_fee_paise, tax_paise, total_paise,
      delivery_address_snapshot, delivery_city_snapshot,
      eta_minutes, eta_is_approximate, next_transition_at, placed_at
    )
    VALUES (
      p_user_id, v_group.id, v_rest.id, v_rest.name, 'PLACED',
      v_rest_subtotal, v_rest_delivery_fee, v_rest_tax, v_rest_total,
      v_conf.delivery_address_snapshot, v_conf.delivery_city_snapshot,
      v_rest_eta, v_rest_eta_approx, v_next_at, v_db_now
    )
    RETURNING * INTO v_order;

    INSERT INTO public.order_items (
      order_id, dish_id, dish_name_snapshot, quantity, unit_price_paise, line_total_paise, notes
    )
    SELECT
      v_order.id, d.id, d.name, ci.quantity, d.price_paise, d.price_paise * ci.quantity, ci.notes
    FROM public.cart_items ci
    JOIN public.dishes d ON d.id = ci.dish_id
    WHERE ci.cart_id = v_cart_id;

    INSERT INTO public.order_status_events (order_id, from_status, to_status, reason)
    VALUES (v_order.id, NULL, 'PLACED', 'Order placed under combined multi-restaurant checkout.');

    UPDATE public.carts
    SET status = 'ordered',
        cart_version = cart_version + 1
    WHERE id = v_cart_id;

    v_child_orders := v_child_orders || pg_catalog.to_jsonb(v_order);
  END LOOP;

  -- 7. Consume aggregate confirmation & one-time budget authorization atomically
  UPDATE public.checkout_confirmations
  SET consumed_at = v_db_now,
      order_group_id = v_group.id,
      high_value_acknowledged = COALESCE(p_high_value_acknowledged, false)
  WHERE id = v_conf.id;

  IF v_has_budget_auth THEN
    UPDATE public.checkout_budget_authorizations
    SET status = 'consumed',
        consumed_at = v_db_now,
        order_group_id = v_group.id
    WHERE id = v_budget_auth.id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'order_group', pg_catalog.to_jsonb(v_group),
    'orders', v_child_orders
  );
END;
$$;

REVOKE ALL ON FUNCTION public.place_order_group_from_confirmation(uuid, text, boolean, integer, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_order_group_from_confirmation(uuid, text, boolean, integer, text[]) TO service_role;



-- =============================================================================
-- Twiggy Genie — Hardening Migration 0010:
--   1. profiles.policy_version (atomic bump on budget/diet/mode/allergen change)
--   2. checkout_confirmations.profile_policy_version + basket_revision
--   3. cart_idempotency_keys (atomic user-scoped idempotent add_to_cart)
--   4. Strengthen place_order_group_from_confirmation with exact active-cart-set
--      verification and live profile policy_version locking.
-- =============================================================================

-- 1. Authoritative profile policy_version
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS policy_version integer NOT NULL DEFAULT 1;

CREATE OR REPLACE FUNCTION public.bump_profile_policy_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF (
    NEW.default_budget_paise IS DISTINCT FROM OLD.default_budget_paise OR
    NEW.diet IS DISTINCT FROM OLD.diet OR
    NEW.diet_enforcement_mode IS DISTINCT FROM OLD.diet_enforcement_mode OR
    NEW.allergens IS DISTINCT FROM OLD.allergens
  ) THEN
    NEW.policy_version := COALESCE(OLD.policy_version, 1) + 1;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_bump_policy_version ON public.profiles;
CREATE TRIGGER trg_profiles_bump_policy_version
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.bump_profile_policy_version();

-- 2. Bind aggregate checkout confirmations to profile_policy_version & basket_revision
ALTER TABLE public.checkout_confirmations
  ADD COLUMN IF NOT EXISTS profile_policy_version integer,
  ADD COLUMN IF NOT EXISTS basket_revision text;

-- 3. Optional idempotency keys for add_to_cart (user-scoped, unique, RLS enabled)
CREATE TABLE IF NOT EXISTS public.cart_idempotency_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation text NOT NULL DEFAULT 'add_to_cart',
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  request_fingerprint text NOT NULL CHECK (char_length(request_fingerprint) = 64),
  response_payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  UNIQUE (user_id, operation, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_cart_idem_created
  ON public.cart_idempotency_keys(created_at DESC);

ALTER TABLE public.cart_idempotency_keys ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS cart_idempotency_select_own ON public.cart_idempotency_keys;
CREATE POLICY cart_idempotency_select_own ON public.cart_idempotency_keys
  FOR SELECT USING (auth.uid() = user_id);

REVOKE ALL ON public.cart_idempotency_keys FROM PUBLIC, anon;
GRANT SELECT ON public.cart_idempotency_keys TO authenticated;
GRANT ALL ON public.cart_idempotency_keys TO service_role;

-- 4. Strengthen place_order_group_from_confirmation with:
--    (a) FOR SHARE lock on profiles + policy_version check
--    (b) Exact active-cart-set verification (no unseen extra restaurant cart added!)
CREATE OR REPLACE FUNCTION public.place_order_group_from_confirmation(
  p_user_id uuid,
  p_token_hash text,
  p_high_value_acknowledged boolean DEFAULT false,
  p_simulator_interval_seconds integer DEFAULT 30,
  p_open_restaurant_ids text[] DEFAULT '{}'::text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conf public.checkout_confirmations%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_budget_auth public.checkout_budget_authorizations%ROWTYPE;
  v_group public.order_groups%ROWTYPE;
  v_cart public.carts%ROWTYPE;
  v_rest public.restaurants%ROWTYPE;
  v_dish public.dishes%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_ref jsonb;
  v_item record;
  v_snap_item jsonb;
  v_cart_id uuid;
  v_expected_version integer;
  v_rest_id text;
  v_live_count integer;
  v_snap_count integer;
  v_rest_subtotal integer;
  v_rest_delivery_fee integer;
  v_rest_tax integer;
  v_rest_total integer;
  v_rest_eta integer;
  v_rest_eta_approx boolean;
  v_total_subtotal integer := 0;
  v_total_delivery_fee integer := 0;
  v_total_tax integer := 0;
  v_total_amount integer := 0;
  v_total_items integer := 0;
  v_rest_count integer := 0;
  v_extra_active_carts integer := 0;
  v_next_at timestamptz;
  v_child_orders jsonb := '[]'::jsonb;
  v_cust_city_norm text;
  v_rest_city_norm text;
  v_db_now timestamptz;
  v_has_budget_auth boolean := false;
BEGIN
  v_db_now := pg_catalog.clock_timestamp();

  -- 1. Lock confirmation row to prevent concurrent duplicate checkouts
  SELECT * INTO v_conf
  FROM public.checkout_confirmations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_NOT_FOUND', 'message', 'Invalid confirmation ID.');
  END IF;

  IF v_conf.user_id <> p_user_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_FORBIDDEN', 'message', 'Confirmation ID does not belong to the authenticated user.');
  END IF;

  IF v_conf.consumed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'CONFIRMATION_ALREADY_USED',
      'message', 'This confirmation ID has already been used.',
      'order_group_id', v_conf.order_group_id
    );
  END IF;

  IF v_conf.invalidated_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_INVALIDATED', 'message', 'Your basket changed after preview. Please create a fresh order preview.');
  END IF;

  IF v_conf.expires_at <= v_db_now THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CONFIRMATION_EXPIRED', 'message', 'Order preview has expired. Please preview your order again.');
  END IF;

  v_rest_count := pg_catalog.jsonb_array_length(COALESCE(v_conf.cart_refs, '[]'::jsonb));
  IF v_rest_count < 1 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'EMPTY_CART', 'message', 'Preview contains no restaurants.');
  END IF;

  -- Lock authoritative profile row FOR SHARE so concurrent policy updates serialize cleanly
  SELECT * INTO v_profile FROM public.profiles WHERE id = p_user_id FOR SHARE;

  IF v_profile.id IS NOT NULL AND v_conf.profile_policy_version IS NOT NULL AND v_profile.policy_version <> v_conf.profile_policy_version THEN
    UPDATE public.checkout_confirmations SET invalidated_at = v_db_now WHERE id = v_conf.id;
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'CONFIRMATION_INVALIDATED',
      'message', 'Your profile budget, diet, or allergen policy changed after preview. Please create a fresh order preview.'
    );
  END IF;

  v_cust_city_norm := pg_catalog.lower(pg_catalog.btrim(COALESCE(v_conf.delivery_city_snapshot, v_profile.city, '')));
  IF v_cust_city_norm = 'bangalore' THEN v_cust_city_norm := 'bengaluru'; END IF;
  IF v_cust_city_norm = 'bombay' THEN v_cust_city_norm := 'mumbai'; END IF;
  IF v_cust_city_norm = 'madras' THEN v_cust_city_norm := 'chennai'; END IF;

  -- 2. Lock ALL active carts for this user in deterministic UUID order (deadlock-free)
  PERFORM 1
  FROM public.carts c
  WHERE c.user_id = p_user_id AND c.status = 'active'
  ORDER BY c.id
  FOR UPDATE;

  -- Reject if ANY extra non-empty active restaurant cart exists that was NOT in this confirmation
  SELECT pg_catalog.count(*) INTO v_extra_active_carts
  FROM public.carts c
  WHERE c.user_id = p_user_id
    AND c.status = 'active'
    AND NOT (c.id = ANY(v_conf.cart_ids))
    AND EXISTS (SELECT 1 FROM public.cart_items ci WHERE ci.cart_id = c.id);

  IF v_extra_active_carts > 0 THEN
    UPDATE public.checkout_confirmations SET invalidated_at = v_db_now WHERE id = v_conf.id;
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'CONFIRMATION_INVALIDATED',
      'message', 'Additional restaurant items were added to your basket after preview. Please create a fresh order preview.'
    );
  END IF;

  -- 3. Pre-validate EVERY restaurant group BEFORE writing parent or any child order
  FOR v_ref IN
    SELECT elem FROM pg_catalog.jsonb_array_elements(v_conf.cart_refs) AS elem ORDER BY (elem->>'cart_id')
  LOOP
    v_cart_id := (v_ref->>'cart_id')::uuid;
    v_expected_version := (v_ref->>'cart_version')::integer;
    v_rest_id := v_ref->>'restaurant_id';

    SELECT * INTO v_cart FROM public.carts WHERE id = v_cart_id;
    IF NOT FOUND OR v_cart.user_id <> p_user_id OR v_cart.status <> 'active' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_NOT_ACTIVE', 'message', 'One of the restaurant carts is no longer active. Please preview again.');
    END IF;

    IF v_cart.cart_version <> v_expected_version OR v_cart.restaurant_id IS DISTINCT FROM v_rest_id THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_MODIFIED', 'message', 'One of the restaurant carts changed after preview. Please preview again.');
    END IF;

    SELECT * INTO v_rest FROM public.restaurants WHERE id = v_rest_id FOR SHARE;
    IF NOT FOUND OR NOT v_rest.is_open OR NOT (v_rest.id = ANY(COALESCE(p_open_restaurant_ids, '{}'::text[]))) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'RESTAURANT_CLOSED', 'message', pg_catalog.format('Restaurant %s is currently closed and cannot accept orders.', COALESCE(v_rest.name, v_rest_id)));
    END IF;

    v_rest_city_norm := pg_catalog.lower(pg_catalog.btrim(COALESCE(v_rest.city, '')));
    IF v_rest_city_norm = 'bangalore' THEN v_rest_city_norm := 'bengaluru'; END IF;
    IF v_rest_city_norm = 'bombay' THEN v_rest_city_norm := 'mumbai'; END IF;
    IF v_rest_city_norm = 'madras' THEN v_rest_city_norm := 'chennai'; END IF;
    IF v_cust_city_norm <> '' AND v_rest_city_norm <> '' AND v_cust_city_norm <> v_rest_city_norm THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CROSS_CITY_DELIVERY_UNSUPPORTED', 'message', pg_catalog.format('Cross-city delivery from %s (%s) to %s is not supported.', v_rest.name, v_rest.city, v_conf.delivery_city_snapshot));
    END IF;

    SELECT pg_catalog.count(*) INTO v_live_count FROM public.cart_items WHERE cart_id = v_cart.id;
    v_snap_count := pg_catalog.jsonb_array_length(COALESCE(v_ref->'items', '[]'::jsonb));
    IF v_live_count = 0 OR v_live_count <> v_snap_count THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', pg_catalog.format('Items in %s changed after preview. Please preview again.', v_rest.name));
    END IF;

    v_rest_subtotal := 0;
    FOR v_item IN
      SELECT ci.dish_id, ci.quantity, ci.unit_price_paise, ci.notes
      FROM public.cart_items ci
      WHERE ci.cart_id = v_cart.id
      ORDER BY ci.dish_id
    LOOP
      SELECT * INTO v_dish FROM public.dishes WHERE id = v_item.dish_id FOR SHARE;
      IF NOT FOUND OR NOT v_dish.is_available THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DISH_UNAVAILABLE', 'message', pg_catalog.format('Dish %s is no longer available.', v_item.dish_id));
      END IF;
      IF v_dish.restaurant_id <> v_rest_id THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', 'Dish restaurant mismatch detected.');
      END IF;

      SELECT elem INTO v_snap_item
      FROM pg_catalog.jsonb_array_elements(v_ref->'items') AS elem
      WHERE elem->>'dish_id' = v_item.dish_id
      LIMIT 1;

      IF v_snap_item IS NULL OR (v_snap_item->>'quantity')::integer <> v_item.quantity THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CART_SNAPSHOT_MISMATCH', 'message', 'Cart items or quantities changed after preview.');
      END IF;
      IF v_dish.price_paise <> (v_snap_item->>'unit_price_paise')::integer THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'message', pg_catalog.format('Price changed for %s. Please preview again.', v_dish.name));
      END IF;

      -- Fail-closed dietary check (including missing veg_type across ALL modes)
      IF v_profile.id IS NOT NULL THEN
        IF v_dish.veg_type IS NULL OR v_dish.veg_type NOT IN ('veg', 'egg', 'nonveg') THEN
          RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dietary classification is missing for %s.', v_dish.name));
        END IF;

        IF COALESCE(v_profile.diet_enforcement_mode, 'strict') = 'strict' THEN
          IF v_profile.diet = 'veg' AND v_dish.veg_type <> 'veg' THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s violates your strict vegetarian restriction.', v_dish.name));
          ELSIF v_profile.diet = 'jain' AND (v_dish.veg_type <> 'veg' OR v_dish.jain_friendly IS DISTINCT FROM true) THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s is not verified Jain-friendly.', v_dish.name));
          ELSIF v_profile.diet = 'eggetarian' AND v_dish.veg_type NOT IN ('veg', 'egg') THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DIET_VIOLATION', 'message', pg_catalog.format('Dish %s violates your strict eggetarian restriction.', v_dish.name));
          END IF;
        END IF;

        -- Allergens are ALWAYS strict across every restaurant & every dish
        IF pg_catalog.array_length(v_profile.allergens, 1) IS NOT NULL AND pg_catalog.array_length(v_profile.allergens, 1) > 0 THEN
          IF v_dish.allergens IS NULL THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ALLERGEN_METADATA_UNKNOWN', 'message', pg_catalog.format('Allergen metadata unavailable for %s.', v_dish.name));
          END IF;
          IF v_dish.allergens && v_profile.allergens THEN
            RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ALLERGEN_CONFLICT', 'message', pg_catalog.format('Dish %s contains a restricted allergen.', v_dish.name));
          END IF;
        END IF;
      END IF;

      v_rest_subtotal := v_rest_subtotal + (v_dish.price_paise * v_item.quantity);
      v_total_items := v_total_items + v_item.quantity;
    END LOOP;

    IF v_rest_subtotal <> (v_ref->>'subtotal_paise')::integer THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'message', pg_catalog.format('Subtotal changed for %s since preview.', v_rest.name));
    END IF;

    v_total_subtotal := v_total_subtotal + v_rest_subtotal;
    v_total_delivery_fee := v_total_delivery_fee + (v_ref->>'delivery_fee_paise')::integer;
    v_total_tax := v_total_tax + (v_ref->>'tax_paise')::integer;
    v_total_amount := v_total_amount + (v_ref->>'total_paise')::integer;
  END LOOP;

  IF v_total_subtotal <> v_conf.subtotal_paise OR v_total_amount <> v_conf.total_paise THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED', 'message', 'Aggregate checkout total changed since preview.');
  END IF;

  -- 4. Revalidate saved default budget OR bound one-time budget authorization atomically
  IF v_conf.budget_authorization_id IS NOT NULL THEN
    SELECT * INTO v_budget_auth
    FROM public.checkout_budget_authorizations
    WHERE id = v_conf.budget_authorization_id
    FOR UPDATE;

    IF NOT FOUND OR v_budget_auth.user_id <> p_user_id THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'BUDGET_AUTHORIZATION_INVALID', 'message', 'Checkout budget authorization is invalid.');
    END IF;
    IF v_budget_auth.consumed_at IS NOT NULL OR v_budget_auth.status = 'consumed' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'BUDGET_AUTHORIZATION_INVALID', 'message', 'Checkout budget authorization has already been consumed.');
    END IF;
    IF v_budget_auth.invalidated_at IS NOT NULL OR v_budget_auth.status = 'invalidated' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'BUDGET_AUTHORIZATION_INVALID', 'message', 'Checkout budget authorization was invalidated. Please preview again.');
    END IF;
    IF v_budget_auth.status <> 'authorized' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'BUDGET_OVERRIDE_REQUIRED', 'message', 'Explicit one-time budget authorization is required before placing this order.');
    END IF;
    IF v_budget_auth.expires_at <= v_db_now THEN
      UPDATE public.checkout_budget_authorizations SET status = 'expired' WHERE id = v_budget_auth.id;
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'BUDGET_AUTHORIZATION_EXPIRED', 'message', 'One-time budget authorization has expired. Please preview again.');
    END IF;
    IF v_budget_auth.profile_budget_paise_snapshot IS DISTINCT FROM v_profile.default_budget_paise THEN
      UPDATE public.checkout_budget_authorizations SET status = 'invalidated', invalidated_at = v_db_now WHERE id = v_budget_auth.id;
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'BUDGET_AUTHORIZATION_INVALID', 'message', 'Your saved profile budget changed after authorization. Please preview again.');
    END IF;
    IF v_budget_auth.authorized_budget_paise IS NULL OR v_total_amount > v_budget_auth.authorized_budget_paise THEN
      RETURN pg_catalog.jsonb_build_object(
        'ok', false,
        'code', 'BUDGET_OVERRIDE_REQUIRED',
        'message', 'Checkout total exceeds your authorized one-time budget. Please authorize the updated total.',
        'total_paise', v_total_amount
      );
    END IF;
    v_has_budget_auth := true;
  ELSIF v_profile.id IS NOT NULL AND v_profile.default_budget_paise IS NOT NULL AND v_total_amount > v_profile.default_budget_paise THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'BUDGET_OVERRIDE_REQUIRED',
      'message', 'Checkout total exceeds your saved default budget. Explicit one-time budget authorization is required.',
      'total_paise', v_total_amount
    );
  END IF;

  -- 5. High-value check on COMBINED checkout total (> ₹2,000) without consuming confirmation or budget auth!
  IF v_conf.requires_high_value_ack AND NOT COALESCE(p_high_value_acknowledged, false) THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'HIGH_VALUE_ACK_REQUIRED',
      'message', 'Combined checkout total exceeds ₹2,000 and requires an additional explicit high-value acknowledgement before placing. Retry place_order with the same confirmation_id and high_value_acknowledged: true after the user confirms.',
      'total_paise', v_conf.total_paise,
      'threshold_rupees', 2000
    );
  END IF;

  -- 6. Create parent order_group + ALL child restaurant orders atomically
  INSERT INTO public.order_groups (
    user_id, status, restaurant_count, item_count,
    subtotal_paise, delivery_fee_paise, tax_paise, total_paise,
    currency, delivery_address_snapshot, delivery_city_snapshot,
    metadata, placed_at
  )
  VALUES (
    p_user_id, 'PLACED', v_rest_count, v_total_items,
    v_total_subtotal, v_total_delivery_fee, v_total_tax, v_total_amount,
    'INR', v_conf.delivery_address_snapshot, v_conf.delivery_city_snapshot,
    pg_catalog.jsonb_build_object(
      'simulation', true,
      'high_value_acknowledged', COALESCE(p_high_value_acknowledged, false),
      'one_time_budget_authorized', v_has_budget_auth,
      'authorized_budget_paise', CASE WHEN v_has_budget_auth THEN v_budget_auth.authorized_budget_paise ELSE NULL END
    ),
    v_db_now
  )
  RETURNING * INTO v_group;

  v_next_at := v_db_now + pg_catalog.make_interval(secs => GREATEST(1, p_simulator_interval_seconds));

  FOR v_ref IN
    SELECT elem FROM pg_catalog.jsonb_array_elements(v_conf.cart_refs) AS elem ORDER BY (elem->>'cart_id')
  LOOP
    v_cart_id := (v_ref->>'cart_id')::uuid;
    v_rest_id := v_ref->>'restaurant_id';
    v_rest_subtotal := (v_ref->>'subtotal_paise')::integer;
    v_rest_delivery_fee := (v_ref->>'delivery_fee_paise')::integer;
    v_rest_tax := (v_ref->>'tax_paise')::integer;
    v_rest_total := (v_ref->>'total_paise')::integer;
    v_rest_eta := (v_ref->>'eta_minutes')::integer;
    v_rest_eta_approx := COALESCE((v_ref->>'eta_is_approximate')::boolean, false);

    SELECT * INTO v_rest FROM public.restaurants WHERE id = v_rest_id;

    INSERT INTO public.orders (
      user_id, order_group_id, restaurant_id, restaurant_name_snapshot, status,
      subtotal_paise, delivery_fee_paise, tax_paise, total_paise,
      delivery_address_snapshot, delivery_city_snapshot,
      eta_minutes, eta_is_approximate, next_transition_at, placed_at
    )
    VALUES (
      p_user_id, v_group.id, v_rest.id, v_rest.name, 'PLACED',
      v_rest_subtotal, v_rest_delivery_fee, v_rest_tax, v_rest_total,
      v_conf.delivery_address_snapshot, v_conf.delivery_city_snapshot,
      v_rest_eta, v_rest_eta_approx, v_next_at, v_db_now
    )
    RETURNING * INTO v_order;

    INSERT INTO public.order_items (
      order_id, dish_id, dish_name_snapshot, quantity, unit_price_paise, line_total_paise, notes
    )
    SELECT
      v_order.id, d.id, d.name, ci.quantity, d.price_paise, d.price_paise * ci.quantity, ci.notes
    FROM public.cart_items ci
    JOIN public.dishes d ON d.id = ci.dish_id
    WHERE ci.cart_id = v_cart_id;

    INSERT INTO public.order_status_events (order_id, from_status, to_status, reason)
    VALUES (v_order.id, NULL, 'PLACED', 'Order placed under combined multi-restaurant checkout.');

    UPDATE public.carts
    SET status = 'ordered',
        cart_version = cart_version + 1
    WHERE id = v_cart_id;

    v_child_orders := v_child_orders || pg_catalog.to_jsonb(v_order);
  END LOOP;

  -- 7. Consume aggregate confirmation & one-time budget authorization atomically
  UPDATE public.checkout_confirmations
  SET consumed_at = v_db_now,
      order_group_id = v_group.id,
      high_value_acknowledged = COALESCE(p_high_value_acknowledged, false)
  WHERE id = v_conf.id;

  IF v_has_budget_auth THEN
    UPDATE public.checkout_budget_authorizations
    SET status = 'consumed',
        consumed_at = v_db_now,
        order_group_id = v_group.id
    WHERE id = v_budget_auth.id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'order_group', pg_catalog.to_jsonb(v_group),
    'orders', v_child_orders
  );
END;
$$;

REVOKE ALL ON FUNCTION public.place_order_group_from_confirmation(uuid, text, boolean, integer, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_order_group_from_confirmation(uuid, text, boolean, integer, text[]) TO service_role;


-- =============================================================================
-- Twiggy Genie — Production Security Lockdown (Additive Migration 0011)
-- Closes direct PostgREST bypasses and protects server-only confirmation tokens:
--   1. Drops confirmations_insert_own on public.order_confirmations and revokes
--      all client writes (prevents forging requires_high_value_ack = false).
--   2. Converts public.carts & public.cart_items to SELECT-only for authenticated
--      clients (all mutations must pass through CommerceService / PolicyEngine).
--   3. Drops tool_events_insert_own on public.tool_execution_events (audit rows
--      are written strictly by trusted server service_role).
--   4. Revokes column-level SELECT on conversations.pending_confirmation_id from
--      anon/authenticated (defense-in-depth alongside AES-256-GCM encryption).
-- =============================================================================

-- 1. order_confirmations: strictly server/service_role writes only
DROP POLICY IF EXISTS confirmations_insert_own ON public.order_confirmations;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.order_confirmations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.order_confirmations TO authenticated;
GRANT ALL ON public.order_confirmations TO service_role;

-- 2. carts & cart_items: read-only for authenticated owners; mutations strictly server-side
DROP POLICY IF EXISTS carts_own_all ON public.carts;
DROP POLICY IF EXISTS carts_select_own ON public.carts;
CREATE POLICY carts_select_own ON public.carts
  FOR SELECT USING (auth.uid() = user_id);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.carts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.carts TO authenticated;
GRANT ALL ON public.carts TO service_role;

DROP POLICY IF EXISTS cart_items_own_all ON public.cart_items;
DROP POLICY IF EXISTS cart_items_select_own ON public.cart_items;
CREATE POLICY cart_items_select_own ON public.cart_items
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.carts c WHERE c.id = cart_items.cart_id AND c.user_id = auth.uid())
  );
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.cart_items FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.cart_items TO authenticated;
GRANT ALL ON public.cart_items TO service_role;

-- 3. tool_execution_events: strictly server-written audit/trace log
DROP POLICY IF EXISTS tool_events_insert_own ON public.tool_execution_events;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.tool_execution_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.tool_execution_events TO authenticated;
GRANT ALL ON public.tool_execution_events TO service_role;

-- 4. conversations.pending_confirmation_id: never readable by anon/authenticated clients
REVOKE SELECT (pending_confirmation_id) ON public.conversations FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  user_id,
  title,
  agent_state,
  pending_confirmation_expires_at,
  pending_preview_snapshot,
  created_at,
  updated_at
) ON public.conversations TO authenticated;
GRANT ALL ON public.conversations TO service_role;

