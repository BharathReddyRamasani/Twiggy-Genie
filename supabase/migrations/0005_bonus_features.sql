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
