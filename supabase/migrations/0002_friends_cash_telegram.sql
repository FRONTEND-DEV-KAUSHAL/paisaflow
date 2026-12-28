-- Friends (lending), cash counts and the Telegram bot.
-- Only adds things: existing rows and the running app are unaffected. Safe to run twice.

-- 1. People you lend to, give to or borrow from
create table if not exists public.people (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 80),
  -- Names and UPI IDs the bank uses for this person, normalised by the app
  aliases text[] not null default '{}',
  -- What a new payment to them usually is
  usual text not null default 'loan' check (usual in ('loan', 'gift', 'ask')),
  created_at timestamptz not null default now(),
  unique (id, user_id)
);

create unique index if not exists idx_people_user_name
  on public.people (user_id, lower(trim(name)));

-- A linked transaction is a loan when classified 'transfer', and money given for good when 'expense'.
alter table public.transactions add column if not exists person_id uuid;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'transactions_person_fk') then
    -- Includes user_id so a row can never point at another user's friend.
    alter table public.transactions
      add constraint transactions_person_fk
      foreign key (person_id, user_id) references public.people (id, user_id)
      on delete set null (person_id);
  end if;
end $$;

create index if not exists idx_tx_person
  on public.transactions (person_id) where person_id is not null;

-- 2. Cash counts: what was really in the wallet, and when
create table if not exists public.cash_counts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  amount numeric(12, 2) not null check (amount >= 0),
  counted_at timestamptz not null default now(),
  source_ref text,
  unique (user_id, source_ref)
);

create index if not exists idx_cash_counts_user_time
  on public.cash_counts (user_id, counted_at desc);

-- 3. Telegram chat linked to a user
create table if not exists public.telegram_links (
  user_id uuid primary key references auth.users(id) on delete cascade,
  chat_id bigint unique,
  link_code text unique,
  link_code_expires_at timestamptz,
  linked_at timestamptz,
  -- Budget alerts already sent, so each goes out once
  alerts_sent text[] not null default '{}'
);

alter table public.people enable row level security;
alter table public.cash_counts enable row level security;
alter table public.telegram_links enable row level security;

drop policy if exists "people_own_all" on public.people;
create policy "people_own_all" on public.people
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "cash_counts_own_all" on public.cash_counts;
create policy "cash_counts_own_all" on public.cash_counts
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- The server alone writes links, so nobody can point the bot at someone else's chat.
drop policy if exists "telegram_links_own_read" on public.telegram_links;
create policy "telegram_links_own_read" on public.telegram_links
  for select using ((select auth.uid()) = user_id);

drop policy if exists "telegram_links_own_delete" on public.telegram_links;
create policy "telegram_links_own_delete" on public.telegram_links
  for delete using ((select auth.uid()) = user_id);
