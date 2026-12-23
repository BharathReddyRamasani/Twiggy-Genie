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
