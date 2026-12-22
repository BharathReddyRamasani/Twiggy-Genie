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
