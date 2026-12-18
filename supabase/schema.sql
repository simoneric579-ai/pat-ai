-- Patwin AI / Pipnex v5 Supabase schema
-- Apply in Supabase SQL Editor. Uses Supabase Auth UUIDs and per-user RLS.

create extension if not exists pgcrypto;

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.prop_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null default 'My prop account',
  firm text,
  account_number_masked text,
  starting_balance numeric(18,2) not null default 0 check (starting_balance >= 0),
  current_balance numeric(18,2) not null default 0,
  daily_drawdown_limit_pct numeric(6,3) not null default 5 check (daily_drawdown_limit_pct between 0 and 100),
  total_drawdown_limit_pct numeric(6,3) not null default 10 check (total_drawdown_limit_pct between 0 and 100),
  currency char(3) not null default 'USD',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.journal_trades (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  prop_account_id uuid references public.prop_accounts(id) on delete set null,
  external_ticket text,
  symbol text not null,
  direction text not null check (direction in ('BUY','SELL')),
  timeframe text,
  entry_price numeric(24,10) not null,
  stop_loss numeric(24,10),
  take_profit numeric(24,10),
  exit_price numeric(24,10),
  volume numeric(18,8),
  risk_amount numeric(18,2),
  pnl numeric(18,2),
  fees numeric(18,2) not null default 0,
  status text not null default 'open' check (status in ('open','closed','cancelled')),
  setup_type text,
  notes text,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.zone_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  symbol text not null,
  timeframe text,
  direction text check (direction in ('BUY','SELL','BOTH')),
  trigger_price numeric(24,10) not null,
  comparison text not null check (comparison in ('LTE','GTE')),
  note text,
  is_enabled boolean not null default true,
  triggered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  plan text not null default 'free',
  provider text check (provider in ('stripe','flutterwave_momo','manual')),
  provider_customer_id text,
  provider_subscription_id text,
  status text not null default 'inactive' check (status in ('inactive','active','past_due','cancelled','trialing')),
  current_period_start timestamptz,
  current_period_end timestamptz,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.forward_signals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  signal_key text,
  symbol text not null,
  timeframe text,
  direction text not null check (direction in ('BUY','SELL')),
  entry_price numeric(24,10) not null,
  stop_loss numeric(24,10) not null,
  take_profit_1 numeric(24,10),
  take_profit_2 numeric(24,10),
  confidence numeric(5,2) check (confidence between 0 and 100),
  strategy text,
  status text not null default 'pending' check (status in ('pending','active','tp1','tp2','stopped','cancelled','expired')),
  outcome_r numeric(12,4),
  payload jsonb not null default '{}'::jsonb,
  logged_at timestamptz not null default now(),
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists prop_accounts_user_idx on public.prop_accounts(user_id);
create index if not exists journal_trades_user_opened_idx on public.journal_trades(user_id, opened_at desc);
create index if not exists journal_trades_account_idx on public.journal_trades(prop_account_id);
create index if not exists zone_alerts_user_enabled_idx on public.zone_alerts(user_id, is_enabled);
create index if not exists forward_signals_user_logged_idx on public.forward_signals(user_id, logged_at desc);
create index if not exists forward_signals_symbol_logged_idx on public.forward_signals(symbol, logged_at desc);

drop trigger if exists prop_accounts_updated_at on public.prop_accounts;
create trigger prop_accounts_updated_at before update on public.prop_accounts
for each row execute function public.set_updated_at();
drop trigger if exists journal_trades_updated_at on public.journal_trades;
create trigger journal_trades_updated_at before update on public.journal_trades
for each row execute function public.set_updated_at();
drop trigger if exists zone_alerts_updated_at on public.zone_alerts;
create trigger zone_alerts_updated_at before update on public.zone_alerts
for each row execute function public.set_updated_at();
drop trigger if exists subscriptions_updated_at on public.subscriptions;
create trigger subscriptions_updated_at before update on public.subscriptions
for each row execute function public.set_updated_at();

alter table public.prop_accounts enable row level security;
alter table public.journal_trades enable row level security;
alter table public.zone_alerts enable row level security;
alter table public.subscriptions enable row level security;
alter table public.forward_signals enable row level security;

drop policy if exists "Users manage own prop accounts" on public.prop_accounts;
create policy "Users manage own prop accounts" on public.prop_accounts
for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users manage own journal trades" on public.journal_trades;
create policy "Users manage own journal trades" on public.journal_trades
for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users manage own zone alerts" on public.zone_alerts;
create policy "Users manage own zone alerts" on public.zone_alerts
for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users read own subscription" on public.subscriptions;
create policy "Users read own subscription" on public.subscriptions
for select to authenticated using (auth.uid() = user_id);

drop policy if exists "Users read own forward signals" on public.forward_signals;
create policy "Users read own forward signals" on public.forward_signals
for select to authenticated using (auth.uid() = user_id);

-- Writes to subscriptions/forward_signals are server-side only (service role).
revoke all on public.subscriptions from anon, authenticated;
grant select on public.subscriptions to authenticated;
revoke all on public.forward_signals from anon, authenticated;
grant select on public.forward_signals to authenticated;
grant all on public.prop_accounts, public.journal_trades, public.zone_alerts to authenticated;
