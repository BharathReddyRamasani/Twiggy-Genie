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
