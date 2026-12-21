-- Durable Flip Mode trade-intent ledger and duplicate audit.
-- Safe on a fresh database and repeatable on subsequent deployments.
-- PostgreSQL 13+ provides gen_random_uuid() natively.

CREATE TABLE IF NOT EXISTS public.trade_intents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT NOT NULL UNIQUE,
  signal_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  status TEXT NOT NULL DEFAULT 'PENDING',
  request_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  broker_order_id TEXT,
  broker_position_id TEXT,
  fill_price NUMERIC(24,10),
  filled_volume NUMERIC(24,10),
  stop_loss NUMERIC(24,10),
  take_profit NUMERIC(24,10),
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  last_duplicate_at TIMESTAMPTZ,
  reconciled_at TIMESTAMPTZ,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ensure required lifecycle columns also exist if an earlier partial table was
-- created. Existing rows are backfilled before NOT NULL is enforced.
ALTER TABLE public.trade_intents
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS signal_id TEXT,
  ADD COLUMN IF NOT EXISTS symbol TEXT,
  ADD COLUMN IF NOT EXISTS side TEXT,
  ADD COLUMN IF NOT EXISTS request_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS broker_order_id TEXT,
  ADD COLUMN IF NOT EXISTS broker_position_id TEXT,
  ADD COLUMN IF NOT EXISTS fill_price NUMERIC(24,10),
  ADD COLUMN IF NOT EXISTS filled_volume NUMERIC(24,10),
  ADD COLUMN IF NOT EXISTS stop_loss NUMERIC(24,10),
  ADD COLUMN IF NOT EXISTS take_profit NUMERIC(24,10),
  ADD COLUMN IF NOT EXISTS duplicate_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_duplicate_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Existing legacy rows receive a stable non-reusable key. These rows must be
-- reconciled before any execution is enabled.
UPDATE public.trade_intents
SET idempotency_key = 'legacy:' || id::text
WHERE idempotency_key IS NULL;
UPDATE public.trade_intents SET signal_id = 'legacy:' || id::text WHERE signal_id IS NULL;
UPDATE public.trade_intents SET symbol = 'UNKNOWN' WHERE symbol IS NULL;
UPDATE public.trade_intents SET side = 'BUY' WHERE side IS NULL;

ALTER TABLE public.trade_intents
  ALTER COLUMN idempotency_key SET NOT NULL,
  ALTER COLUMN signal_id SET NOT NULL,
  ALTER COLUMN symbol SET NOT NULL,
  ALTER COLUMN side SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS trade_intents_idempotency_key_uidx
  ON public.trade_intents(idempotency_key);

ALTER TABLE public.trade_intents
  DROP CONSTRAINT IF EXISTS trade_intents_status_check;
ALTER TABLE public.trade_intents
  ADD CONSTRAINT trade_intents_status_check CHECK (status IN (
    'PENDING','DUPLICATE','REJECTED_PRECHECK','SUBMITTING','UNKNOWN',
    'VERIFYING_FILL','PROTECTED','RECONCILED_CLOSED_ON_FILL',
    'EMERGENCY_CLOSED','UNPROTECTED_CRITICAL','BROKER_REJECTED'
  ));

ALTER TABLE public.trade_intents
  DROP CONSTRAINT IF EXISTS trade_intents_duplicate_count_nonnegative;
ALTER TABLE public.trade_intents
  ADD CONSTRAINT trade_intents_duplicate_count_nonnegative
  CHECK (duplicate_count >= 0);
ALTER TABLE public.trade_intents
  DROP CONSTRAINT IF EXISTS trade_intents_side_check;
ALTER TABLE public.trade_intents
  ADD CONSTRAINT trade_intents_side_check CHECK (side IN ('BUY','SELL'));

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

-- The audit is append-only, including protection against TRUNCATE.
CREATE OR REPLACE FUNCTION public.reject_trade_intent_duplicate_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'trade_intent_duplicates is append-only';
END;
$$;
DROP TRIGGER IF EXISTS trade_intent_duplicates_no_mutation ON public.trade_intent_duplicates;
CREATE TRIGGER trade_intent_duplicates_no_mutation
  BEFORE UPDATE OR DELETE ON public.trade_intent_duplicates
  FOR EACH ROW EXECUTE FUNCTION public.reject_trade_intent_duplicate_mutation();
CREATE OR REPLACE FUNCTION public.reject_trade_intent_duplicate_truncate()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'trade_intent_duplicates is append-only';
END;
$$;
DROP TRIGGER IF EXISTS trade_intent_duplicates_no_truncate ON public.trade_intent_duplicates;
CREATE TRIGGER trade_intent_duplicates_no_truncate
  BEFORE TRUNCATE ON public.trade_intent_duplicates
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_trade_intent_duplicate_truncate();

-- Atomic reservation: the UNIQUE key serializes concurrent requests. Only the
-- caller receiving RESERVED may proceed to preflight and, later, broker submit.
CREATE OR REPLACE FUNCTION public.reserve_trade_intent(
  p_idempotency_key TEXT,
  p_signal_id TEXT,
  p_symbol TEXT,
  p_side TEXT,
  p_source_request JSONB DEFAULT '{}'::jsonb
)
RETURNS TABLE(result TEXT, intent_id UUID, current_status TEXT)
LANGUAGE plpgsql
AS $$
DECLARE
  v_id UUID;
  v_status TEXT;
BEGIN
  IF COALESCE(length(trim(p_idempotency_key)),0) = 0
     OR COALESCE(length(trim(p_signal_id)),0) = 0
     OR COALESCE(length(trim(p_symbol)),0) = 0
     OR upper(p_side) NOT IN ('BUY','SELL') THEN
    RAISE EXCEPTION 'Invalid trade-intent reservation arguments';
  END IF;

  -- Serialize new reservations and block every new key while any previous
  -- broker outcome or protection state remains unresolved. This advisory lock
  -- is global because the current deployment has one configured broker account.
  PERFORM pg_advisory_xact_lock(hashtext('patwin-flip-execution-global'));

  -- Handle a repeated key first so duplicate attempts are still audited even
  -- while its original intent is SUBMITTING/UNKNOWN.
  SELECT ti.id, ti.status INTO v_id, v_status
  FROM public.trade_intents ti
  WHERE ti.idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF v_id IS NOT NULL THEN
    UPDATE public.trade_intents
    SET duplicate_count = duplicate_count + 1,
        last_duplicate_at = NOW(),
        updated_at = NOW()
    WHERE id = v_id;
    INSERT INTO public.trade_intent_duplicates(intent_id,idempotency_key,source_request)
    VALUES (v_id,p_idempotency_key,COALESCE(p_source_request,'{}'::jsonb));
    RETURN QUERY SELECT 'DUPLICATE'::TEXT, v_id, v_status;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.trade_intents
    WHERE status IN ('SUBMITTING','UNKNOWN','VERIFYING_FILL','UNPROTECTED_CRITICAL')
  ) THEN
    RETURN QUERY SELECT 'BLOCKED_UNRESOLVED'::TEXT, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  INSERT INTO public.trade_intents
    (idempotency_key, signal_id, symbol, side, request_payload, status)
  VALUES
    (p_idempotency_key, p_signal_id, upper(p_symbol), upper(p_side),
     COALESCE(p_source_request,'{}'::jsonb), 'PENDING')
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id, status INTO v_id, v_status;

  IF v_id IS NOT NULL THEN
    RETURN QUERY SELECT 'RESERVED'::TEXT, v_id, v_status;
    RETURN;
  END IF;

  -- Advisory transaction lock serializes reservations; this conflict branch
  -- is retained as a fail-closed safeguard for callers bypassing the function.
  RAISE EXCEPTION 'Unexpected idempotency conflict; reservation denied';
END;
$$;

-- Unknown broker outcomes block the account until a reconciler resolves them.
CREATE OR REPLACE FUNCTION public.has_unresolved_trade_intents()
RETURNS BOOLEAN LANGUAGE SQL STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.trade_intents
    WHERE status IN ('SUBMITTING','UNKNOWN','VERIFYING_FILL','UNPROTECTED_CRITICAL')
  );
$$;

-- Persist kill-switch state across Worker restarts.
ALTER TABLE public.account_execution_state
  ADD COLUMN IF NOT EXISTS kill_switch_active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS kill_switch_reason TEXT,
  ADD COLUMN IF NOT EXISTS kill_switch_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 10% total drawdown hard stop is the canonical policy.
ALTER TABLE public.account_execution_state
  ALTER COLUMN max_total_dd_pct SET DEFAULT 0.1000;
UPDATE public.account_execution_state
SET max_total_dd_pct = 0.1000, updated_at = NOW()
WHERE max_total_dd_pct <> 0.1000;
