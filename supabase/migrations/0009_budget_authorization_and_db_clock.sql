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
