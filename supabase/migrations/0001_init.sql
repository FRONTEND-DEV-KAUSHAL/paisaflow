-- PaisaFlow Automated Expense Tracker Schema
-- Built for Supabase PostgreSQL with strict Row-Level Security (RLS)

create extension if not exists "pgcrypto";

-- 1. Profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text,
  default_currency text not null default 'INR',
  monthly_budget_target numeric(12, 2) not null default 50000,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Bank & Card Accounts
create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  institution_name text not null,
  account_name text not null,
  account_type text not null check (account_type in ('bank', 'credit_card', 'upi', 'wallet', 'investment')),
  last4 text,
  currency text not null default 'INR',
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- 3. Categories
create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('expense', 'income', 'refund', 'investment', 'transfer')),
  color text not null default '#2563eb',
  icon text not null default 'tag',
  is_default boolean not null default false,
  unique (user_id, name, kind)
);

-- 4. Transactions (core ledger with multi-layer deduplication)
create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid references public.accounts(id) on delete set null,
  category_name text not null default 'Uncategorized',
  gmail_message_id text,
  reference_number text,
  dedup_fingerprint text,
  occurred_at timestamptz not null,
  amount numeric(12, 2) not null check (amount > 0),
  currency text not null default 'INR',
  direction text not null check (direction in ('debit', 'credit')),
  classification text not null check (classification in ('expense', 'income', 'refund', 'investment', 'transfer')),
  merchant text not null,
  description text,
  payment_mode text not null default 'UPI',
  bank_name text,
  account_last4 text,
  is_recurring boolean not null default false,
  review_status text not null default 'auto_approved' check (review_status in ('auto_approved', 'needs_review', 'reviewed', 'ignored')),
  confidence_score numeric(3, 2) not null default 1.00 check (confidence_score >= 0 and confidence_score <= 1),
  email_sender text,
  email_subject text,
  raw_snippet text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Deduplication & query indexes
create unique index if not exists idx_tx_user_gmail_msg
  on public.transactions (user_id, gmail_message_id)
  where gmail_message_id is not null;

create unique index if not exists idx_tx_user_dedup_fp
  on public.transactions (user_id, dedup_fingerprint)
  where dedup_fingerprint is not null;

create index if not exists idx_tx_user_occurred_at
  on public.transactions (user_id, occurred_at desc);

create index if not exists idx_tx_user_ref_num
  on public.transactions (user_id, reference_number)
  where reference_number is not null;

create index if not exists idx_tx_user_classification
  on public.transactions (user_id, classification, occurred_at desc);

-- 5. Budgets
create table if not exists public.budgets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category_name text not null,
  monthly_limit numeric(12, 2) not null check (monthly_limit > 0),
  alert_threshold_pct integer not null default 80 check (alert_threshold_pct between 1 and 100),
  created_at timestamptz not null default now(),
  unique (user_id, category_name)
);

-- 6. Merchant Classification Rules (deterministic override before AI)
create table if not exists public.merchant_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  match_pattern text not null,
  assigned_category text not null,
  assigned_classification text not null check (assigned_classification in ('expense', 'income', 'refund', 'investment', 'transfer')),
  is_recurring boolean not null default false,
  created_at timestamptz not null default now()
);

-- 7. Gmail OAuth Connections (read-only tokens stored encrypted)
create table if not exists public.gmail_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  google_email text not null,
  access_token_encrypted text not null,
  refresh_token_encrypted text not null,
  token_expires_at timestamptz not null,
  last_history_id text,
  last_synced_at timestamptz,
  sync_status text not null default 'connected' check (sync_status in ('connected', 'syncing', 'error', 'disconnected')),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 8. Sync Run Audit Log
create table if not exists public.sync_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  trigger_source text not null default 'inngest_cron',
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  emails_scanned integer not null default 0,
  transactions_created integer not null default 0,
  duplicates_skipped integer not null default 0,
  needs_review_count integer not null default 0,
  status text not null default 'running' check (status in ('running', 'completed', 'failed')),
  error_message text
);

create index if not exists idx_sync_runs_user_started
  on public.sync_runs (user_id, started_at desc);

-- Enable Row-Level Security (RLS) on every table
alter table public.profiles enable row level security;
alter table public.accounts enable row level security;
alter table public.categories enable row level security;
alter table public.transactions enable row level security;
alter table public.budgets enable row level security;
alter table public.merchant_rules enable row level security;
alter table public.gmail_connections enable row level security;
alter table public.sync_runs enable row level security;

-- RLS Policies using (select auth.uid()) for optimal query planning
create policy "profiles_own_all" on public.profiles
  for all using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

create policy "accounts_own_all" on public.accounts
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "categories_own_all" on public.categories
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "transactions_own_all" on public.transactions
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "budgets_own_all" on public.budgets
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "merchant_rules_own_all" on public.merchant_rules
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "gmail_connections_own_all" on public.gmail_connections
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "sync_runs_own_all" on public.sync_runs
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Auto-seed profile & default Indian categories on signup
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, new.raw_user_meta_data ->> 'full_name')
  on conflict (id) do nothing;

  insert into public.categories (user_id, name, kind, color, icon, is_default) values
    (new.id, 'Food & Dining', 'expense', '#f97316', 'utensils', true),
    (new.id, 'Groceries', 'expense', '#22c55e', 'shopping-basket', true),
    (new.id, 'Transport & Fuel', 'expense', '#3b82f6', 'car', true),
    (new.id, 'Bills & Utilities', 'expense', '#eab308', 'zap', true),
    (new.id, 'Shopping', 'expense', '#ec4899', 'shopping-bag', true),
    (new.id, 'Subscriptions', 'expense', '#8b5cf6', 'repeat', true),
    (new.id, 'Health', 'expense', '#ef4444', 'heart-pulse', true),
    (new.id, 'Salary', 'income', '#10b981', 'briefcase', true),
    (new.id, 'Freelance & Bonus', 'income', '#14b8a6', 'sparkles', true),
    (new.id, 'Refund', 'refund', '#06b6d4', 'rotate-ccw', true),
    (new.id, 'SIP & Investments', 'investment', '#6366f1', 'trending-up', true),
    (new.id, 'Self Transfer', 'transfer', '#64748b', 'arrow-left-right', true)
  on conflict do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();
