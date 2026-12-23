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
