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
