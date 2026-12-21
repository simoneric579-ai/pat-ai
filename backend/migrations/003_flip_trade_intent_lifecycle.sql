-- Flip Mode lifecycle, duplicate audit, and drawdown policy alignment.
-- Requires the existing trade_intents table with UUID primary key "id".
-- Fail clearly rather than silently creating a partial/parallel intent ledger.
DO $$
BEGIN
  IF to_regclass('public.trade_intents') IS NULL THEN
    RAISE EXCEPTION 'Required table public.trade_intents is missing; apply its owning schema migration before 003_flip_trade_intent_lifecycle.sql';
  END IF;
END $$;

ALTER TABLE public.account_execution_state
  ALTER COLUMN max_total_dd_pct SET DEFAULT 0.1000;

UPDATE public.account_execution_state
SET max_total_dd_pct = 0.1000, updated_at = NOW()
WHERE max_total_dd_pct <> 0.1000;

ALTER TABLE public.trade_intents
  ADD COLUMN IF NOT EXISTS duplicate_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_duplicate_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ;

ALTER TABLE public.trade_intents
  DROP CONSTRAINT IF EXISTS trade_intents_status_check;

ALTER TABLE public.trade_intents
  ADD CONSTRAINT trade_intents_status_check CHECK (status IN (
    'PENDING',
    'DUPLICATE',
    'REJECTED_PRECHECK',
    'SUBMITTING',
    'UNKNOWN',
    'VERIFYING_FILL',
    'PROTECTED',
    'RECONCILED_CLOSED_ON_FILL',
    'EMERGENCY_CLOSED',
    'UNPROTECTED_CRITICAL',
    'BROKER_REJECTED'
  ));

ALTER TABLE public.trade_intents
  ADD CONSTRAINT trade_intents_duplicate_count_nonnegative
  CHECK (duplicate_count >= 0);

CREATE TABLE IF NOT EXISTS public.trade_intent_duplicates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id UUID NOT NULL REFERENCES public.trade_intents(id),
  idempotency_key TEXT NOT NULL,
  source_request JSONB,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trade_intent_duplicates_key
  ON public.trade_intent_duplicates(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_trade_intent_duplicates_intent_time
  ON public.trade_intent_duplicates(intent_id, detected_at DESC);

-- Append-only protection against accidental UPDATE/DELETE by application code.
CREATE OR REPLACE FUNCTION public.reject_trade_intent_duplicate_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'trade_intent_duplicates is append-only';
END;
$$;

DROP TRIGGER IF EXISTS trade_intent_duplicates_no_mutation
  ON public.trade_intent_duplicates;
CREATE TRIGGER trade_intent_duplicates_no_mutation
  BEFORE UPDATE OR DELETE ON public.trade_intent_duplicates
  FOR EACH ROW EXECUTE FUNCTION public.reject_trade_intent_duplicate_mutation();

-- TRUNCATE does not fire row-level DELETE triggers, so block it separately.
CREATE OR REPLACE FUNCTION public.reject_trade_intent_duplicate_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'trade_intent_duplicates is append-only';
END;
$$;

DROP TRIGGER IF EXISTS trade_intent_duplicates_no_truncate
  ON public.trade_intent_duplicates;
CREATE TRIGGER trade_intent_duplicates_no_truncate
  BEFORE TRUNCATE ON public.trade_intent_duplicates
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_trade_intent_duplicate_truncate();
