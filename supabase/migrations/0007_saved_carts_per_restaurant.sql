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
