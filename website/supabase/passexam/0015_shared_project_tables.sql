-- Provision PassExam on a shared Supabase project. All tables and functions
-- introduced here belong to PassExam. The existing Auth and product tables
-- are left in place. PassExam registers its own profile through 0016.
begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table public.passexam_profiles (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  locale text not null default 'zh' check (locale in ('zh', 'en')),
  credits integer not null default 20 check (credits >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index passexam_profiles_email_unique on public.passexam_profiles (lower(email));

create table public.passexam_credit_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.passexam_profiles(id) on delete cascade,
  amount integer not null,
  balance_after integer not null check (balance_after >= 0),
  type text not null,
  reference text not null unique,
  created_at timestamptz not null default now(),
  bucket_version integer not null default 1,
  refund_debit_reference text references public.passexam_credit_transactions(reference) on delete cascade
);

create index passexam_credit_transactions_user_created_idx
  on public.passexam_credit_transactions (user_id, created_at desc);
create index passexam_credit_transactions_refund_debit_idx
  on public.passexam_credit_transactions (refund_debit_reference) where refund_debit_reference is not null;

create table public.passexam_purchases (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.passexam_profiles(id) on delete cascade,
  pack_id text not null,
  credits integer not null check (credits > 0),
  amount_minor integer not null check (amount_minor > 0),
  currency text not null default 'CNY',
  status text not null default 'pending' check (status in ('pending', 'processing', 'completed', 'failed')),
  provider text not null check (provider in ('alipay', 'wechat')),
  merchant_order_no text not null unique,
  provider_transaction_id text,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  credit_policy text not null default 'permanent',
  validity_days integer,
  entitlement_version integer not null default 1,
  constraint passexam_purchases_credit_policy_check check (
    (credit_policy = 'permanent' and validity_days is null and entitlement_version = 1)
    or (credit_policy = 'expiring' and validity_days is not null and validity_days = 30 and entitlement_version = 2)
  )
);

create unique index passexam_purchases_provider_transaction_unique
  on public.passexam_purchases (provider, provider_transaction_id) where provider_transaction_id is not null;
create index passexam_purchases_user_created_idx on public.passexam_purchases (user_id, created_at desc);

create table public.passexam_webhook_events (
  id text primary key,
  event_type text not null,
  created_at timestamptz not null default now(),
  purchase_id uuid references public.passexam_purchases(id) on delete set null,
  provider_transaction_id text
);

create table public.passexam_credit_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.passexam_profiles(id) on delete cascade,
  purchase_id uuid not null unique references public.passexam_purchases(id) on delete cascade,
  granted_credits integer not null check (granted_credits > 0),
  remaining_credits integer not null check (remaining_credits >= 0 and remaining_credits <= granted_credits),
  starts_at timestamptz not null,
  expires_at timestamptz not null check (expires_at > starts_at),
  created_at timestamptz not null default now()
);

create index passexam_credit_grants_available_idx
  on public.passexam_credit_grants (user_id, expires_at, id) where remaining_credits > 0;

create table public.passexam_credit_debit_allocations (
  id bigint generated always as identity primary key,
  debit_reference text not null references public.passexam_credit_transactions(reference) on delete cascade,
  grant_id uuid references public.passexam_credit_grants(id) on delete cascade,
  amount integer not null check (amount > 0),
  refunded_amount integer not null default 0 check (refunded_amount >= 0 and refunded_amount <= amount),
  unique (debit_reference, grant_id)
);

create unique index passexam_credit_debit_allocations_permanent_unique
  on public.passexam_credit_debit_allocations (debit_reference) where grant_id is null;

create table public.passexam_usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.passexam_profiles(id) on delete cascade,
  action text not null,
  provider text,
  model text,
  prompt_tokens integer not null default 0 check (prompt_tokens >= 0),
  completion_tokens integer not null default 0 check (completion_tokens >= 0),
  credits integer not null default 0 check (credits >= 0),
  reference text not null unique,
  created_at timestamptz not null default now()
);

create index passexam_usage_events_created_idx on public.passexam_usage_events (created_at desc);
create index passexam_usage_events_user_created_idx
  on public.passexam_usage_events (user_id, created_at desc, id desc);

create table public.passexam_admin_settings (
  key text primary key,
  value text not null default '',
  updated_at timestamptz not null default now()
);

insert into public.passexam_admin_settings (key, value) values
  ('registration_enabled', 'true'),
  ('support_email', ''),
  ('maintenance_message', '');

alter table public.passexam_profiles enable row level security;
alter table public.passexam_credit_transactions enable row level security;
alter table public.passexam_purchases enable row level security;
alter table public.passexam_webhook_events enable row level security;
alter table public.passexam_credit_grants enable row level security;
alter table public.passexam_credit_debit_allocations enable row level security;
alter table public.passexam_usage_events enable row level security;
alter table public.passexam_admin_settings enable row level security;

revoke all on public.passexam_profiles, public.passexam_credit_transactions,
  public.passexam_purchases, public.passexam_webhook_events, public.passexam_credit_grants,
  public.passexam_credit_debit_allocations, public.passexam_usage_events, public.passexam_admin_settings
  from public, anon, authenticated, service_role;
revoke all on sequence public.passexam_credit_debit_allocations_id_seq from public, anon, authenticated, service_role;

grant select on public.passexam_profiles, public.passexam_credit_transactions to service_role;
grant select, insert on public.passexam_purchases to service_role;
grant select, insert, update on public.passexam_admin_settings to service_role;
grant insert on public.passexam_usage_events to service_role;
-- The Data API inserts usage records with ON CONFLICT (reference) DO NOTHING.
grant select (reference) on public.passexam_usage_events to service_role;

create function public.passexam_protect_purchase_entitlement()
returns trigger language plpgsql set search_path = '' as $$
begin
  if row(new.user_id, new.pack_id, new.credits, new.amount_minor, new.currency,
         new.provider, new.merchant_order_no, new.credit_policy, new.validity_days,
         new.entitlement_version, new.created_at)
     is distinct from
     row(old.user_id, old.pack_id, old.credits, old.amount_minor, old.currency,
         old.provider, old.merchant_order_no, old.credit_policy, old.validity_days,
         old.entitlement_version, old.created_at) then
    raise exception 'purchase entitlement is immutable';
  end if;
  return new;
end;
$$;
create trigger protect_purchase_entitlement before update on public.passexam_purchases
  for each row execute function public.passexam_protect_purchase_entitlement();

-- The only interpretation of effective balance/expiry. Transaction owners pass
-- one DB timestamp captured AFTER acquiring the per-user lock. Public reads use
-- the same owner, with no expiry job or client-side aggregation required.
create function public.passexam_credit_balance_at(p_user_id uuid, p_at timestamptz)
returns table(balance integer, permanent_balance integer, expiring_balance integer, next_expiry timestamptz)
language sql stable security definer set search_path = '' as $$
  select (p.credits::bigint + coalesce(g.available, 0))::integer,
         p.credits, coalesce(g.available, 0)::integer, g.next_expiry
  from public.passexam_profiles p
  left join lateral (
    select sum(c.remaining_credits) as available, min(c.expires_at) as next_expiry
    from public.passexam_credit_grants c
    where c.user_id = p.id and c.remaining_credits > 0
      and c.starts_at <= p_at and c.expires_at > p_at
  ) g on true
  where p.id = p_user_id;
$$;
create function public.passexam_get_credit_balance(p_user_id uuid)
returns table(balance integer, permanent_balance integer, expiring_balance integer, next_expiry timestamptz)
language sql volatile security definer set search_path = '' as $$
  select * from public.passexam_credit_balance_at(p_user_id, clock_timestamp());
$$;

create function public.passexam_consume_credits(
  p_user_id uuid, p_cost integer, p_action text, p_reference text
)
returns table(success boolean, balance integer, duplicate boolean)
language plpgsql security definer set search_path = '' as $$
declare
  permanent integer;
  current_balance integer;
  existing public.passexam_credit_transactions%rowtype;
  grant_row public.passexam_credit_grants%rowtype;
  outstanding integer;
  taken integer;
  at_time timestamptz;
begin
  if p_cost is null or p_cost <= 0 or p_cost > 10000
     or p_action is null or p_action = '' or p_reference is null or p_reference = '' then
    raise exception 'invalid credit request';
  end if;
  select p.credits into permanent from public.passexam_profiles p where p.id = p_user_id for update;
  if not found then raise exception 'profile not found'; end if;
  at_time := clock_timestamp();
  select b.balance into current_balance from public.passexam_credit_balance_at(p_user_id, at_time) b;
  select * into existing from public.passexam_credit_transactions t where t.reference = p_reference;
  if found then
    if existing.user_id <> p_user_id or existing.amount <> -p_cost
       or existing.type <> p_action or existing.refund_debit_reference is not null then
      raise exception 'credit reference conflicts with another request';
    end if;
    return query select true, current_balance, true;
    return;
  end if;
  if current_balance < p_cost then
    return query select false, current_balance, false;
    return;
  end if;
  insert into public.passexam_credit_transactions(user_id, amount, balance_after, type, reference, bucket_version)
    values(p_user_id, -p_cost, current_balance - p_cost, p_action, p_reference, 2);
  outstanding := p_cost;
  for grant_row in
    select * from public.passexam_credit_grants g
    where g.user_id = p_user_id and g.remaining_credits > 0
      and g.starts_at <= at_time and g.expires_at > at_time
    order by g.expires_at, g.starts_at, g.id for update
  loop
    exit when outstanding = 0;
    taken := least(outstanding, grant_row.remaining_credits);
    update public.passexam_credit_grants set remaining_credits = remaining_credits - taken where id = grant_row.id;
    insert into public.passexam_credit_debit_allocations(debit_reference, grant_id, amount)
      values(p_reference, grant_row.id, taken);
    outstanding := outstanding - taken;
  end loop;
  if outstanding > 0 then
    update public.passexam_profiles set credits = credits - outstanding, updated_at = at_time where id = p_user_id;
    insert into public.passexam_credit_debit_allocations(debit_reference, grant_id, amount)
      values(p_reference, null, outstanding);
  end if;
  return query select true, current_balance - p_cost, false;
end;
$$;

create function public.passexam_refund_credit_debit(
  p_user_id uuid, p_debit_reference text, p_amount integer, p_action text, p_reference text
)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  debit public.passexam_credit_transactions%rowtype;
  existing public.passexam_credit_transactions%rowtype;
  allocation public.passexam_credit_debit_allocations%rowtype;
  at_time timestamptz;
  current_balance integer;
  prior_refunds bigint;
  allocated bigint;
  allocated_refunds bigint;
  outstanding integer;
  restored integer;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 10000
     or p_action is null or p_action = '' or p_reference is null or p_reference = ''
     or p_debit_reference is null or p_debit_reference = '' then
    raise exception 'invalid refund request';
  end if;
  perform 1 from public.passexam_profiles p where p.id = p_user_id for update;
  if not found then raise exception 'profile not found'; end if;
  at_time := clock_timestamp();
  select * into debit from public.passexam_credit_transactions t where t.reference = p_debit_reference;
  if not found or debit.user_id <> p_user_id or debit.amount >= 0 then
    raise exception 'original credit debit not found';
  end if;
  select * into existing from public.passexam_credit_transactions t where t.reference = p_reference;
  if found then
    if existing.user_id <> p_user_id or existing.amount <> p_amount
       or existing.type <> p_action or existing.refund_debit_reference is distinct from p_debit_reference then
      raise exception 'refund reference conflicts with another request';
    end if;
    select b.balance into current_balance from public.passexam_credit_balance_at(p_user_id, at_time) b;
    return current_balance;
  end if;
  select coalesce(sum(t.amount), 0) into prior_refunds
    from public.passexam_credit_transactions t where t.refund_debit_reference = p_debit_reference;
  if prior_refunds + p_amount > -debit.amount then raise exception 'refund exceeds original debit'; end if;
  if debit.bucket_version = 1 then
    -- Legacy debits only ever used profiles.credits; their original permanence
    -- is preserved without synthesizing a new monthly grant.
    update public.passexam_profiles set credits = credits + p_amount, updated_at = at_time where id = p_user_id;
  elsif debit.bucket_version = 2 then
    select coalesce(sum(a.amount),0), coalesce(sum(a.refunded_amount),0)
      into allocated, allocated_refunds from public.passexam_credit_debit_allocations a
      where a.debit_reference = p_debit_reference;
    if allocated <> -debit.amount or allocated_refunds <> prior_refunds then
      raise exception 'credit debit allocation mismatch';
    end if;
    outstanding := p_amount;
    -- Reverse the original draw order: partial settlement preserves the
    -- earliest-expiring-first allocation of the final actual charge.
    for allocation in
      select * from public.passexam_credit_debit_allocations a
      where a.debit_reference = p_debit_reference and a.refunded_amount < a.amount
      order by a.id desc for update
    loop
      exit when outstanding = 0;
      restored := least(outstanding, allocation.amount - allocation.refunded_amount);
      if allocation.grant_id is null then
        update public.passexam_profiles set credits = credits + restored, updated_at = at_time where id = p_user_id;
      else
        update public.passexam_credit_grants set remaining_credits = remaining_credits + restored
          where id = allocation.grant_id and user_id = p_user_id;
        if not found then raise exception 'original credit grant not found'; end if;
        -- Expired grants remain expired: neither timestamps nor the permanent
        -- balance are changed by restoring their recorded remaining amount.
      end if;
      update public.passexam_credit_debit_allocations set refunded_amount = refunded_amount + restored where id = allocation.id;
      outstanding := outstanding - restored;
    end loop;
    if outstanding <> 0 then raise exception 'credit refund allocation incomplete'; end if;
  else
    raise exception 'unknown credit debit version';
  end if;
  select b.balance into current_balance from public.passexam_credit_balance_at(p_user_id, at_time) b;
  insert into public.passexam_credit_transactions(user_id, amount, balance_after, type, reference, bucket_version, refund_debit_reference)
    values(p_user_id, p_amount, current_balance, p_action, p_reference, 2, p_debit_reference);
  return current_balance;
end;
$$;

create function public.passexam_complete_purchase(
  p_purchase_id uuid, p_transaction_id text, p_event_id text, p_event_type text
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  purchase_row public.passexam_purchases%rowtype;
  event_row public.passexam_webhook_events%rowtype;
  at_time timestamptz;
  new_balance integer;
begin
  if p_transaction_id is null or p_transaction_id = '' or p_event_id is null or p_event_id = ''
     or p_event_type is null or p_event_type = '' then raise exception 'invalid payment completion'; end if;
  select * into purchase_row from public.passexam_purchases where id = p_purchase_id for update;
  if not found then raise exception 'purchase not found'; end if;
  select * into event_row from public.passexam_webhook_events where id = p_event_id;
  if found then
    if purchase_row.status <> 'completed' or purchase_row.provider_transaction_id is distinct from p_transaction_id
       or (event_row.purchase_id is not null and event_row.purchase_id <> p_purchase_id)
       or (event_row.provider_transaction_id is not null and event_row.provider_transaction_id <> p_transaction_id)
       or event_row.event_type <> p_event_type then raise exception 'payment event conflicts with another purchase'; end if;
    return 'duplicate';
  end if;
  if purchase_row.status = 'completed' and purchase_row.provider_transaction_id = p_transaction_id then
    insert into public.passexam_webhook_events(id,event_type,purchase_id,provider_transaction_id)
      values(p_event_id,p_event_type,p_purchase_id,p_transaction_id);
    return 'duplicate';
  end if;
  if purchase_row.status <> 'pending' then raise exception 'purchase is not payable'; end if;
  perform 1 from public.passexam_profiles p where p.id = purchase_row.user_id for update;
  if not found then raise exception 'profile not found'; end if;
  at_time := clock_timestamp();
  if purchase_row.credit_policy = 'permanent' and purchase_row.entitlement_version = 1
     and purchase_row.validity_days is null then
    update public.passexam_profiles set credits = credits + purchase_row.credits, updated_at = at_time
      where id = purchase_row.user_id;
  elsif purchase_row.credit_policy = 'expiring' and purchase_row.entitlement_version = 2
        and purchase_row.validity_days = 30 then
    insert into public.passexam_credit_grants(user_id,purchase_id,granted_credits,remaining_credits,starts_at,expires_at)
      values(purchase_row.user_id,purchase_row.id,purchase_row.credits,purchase_row.credits,
             at_time,at_time + interval '30 days');
  else raise exception 'unsupported purchase entitlement';
  end if;
  select b.balance into new_balance from public.passexam_credit_balance_at(purchase_row.user_id, at_time) b;
  insert into public.passexam_credit_transactions(user_id,amount,balance_after,type,reference,bucket_version)
    values(purchase_row.user_id,purchase_row.credits,new_balance,'purchase','purchase:' || purchase_row.id::text,2);
  update public.passexam_purchases set status='completed',provider_transaction_id=p_transaction_id,completed_at=at_time
    where id=purchase_row.id;
  insert into public.passexam_webhook_events(id,event_type,purchase_id,provider_transaction_id)
    values(p_event_id,p_event_type,p_purchase_id,p_transaction_id);
  return 'completed';
end;
$$;

create function public.passexam_account_usage_statistics(
  p_user_id uuid,
  p_days integer,
  p_as_of timestamptz,
  p_before_created_at timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  starts_at timestamptz;
  result jsonb;
begin
  if p_user_id is null or p_days is null or p_days not in (7, 30)
    or p_as_of is null or not isfinite(p_as_of)
    or p_limit is null or p_limit < 1 or p_limit > 20
    or ((p_before_created_at is null) <> (p_before_id is null)) then
    raise exception 'invalid account usage query';
  end if;
  starts_at := (date_trunc('day', p_as_of at time zone 'UTC') - (p_days - 1) * interval '1 day') at time zone 'UTC';
  if p_before_created_at is not null and
    (not isfinite(p_before_created_at) or p_before_created_at < starts_at or p_before_created_at > p_as_of) then
    raise exception 'invalid account usage cursor';
  end if;
  with dates as (
    select (starts_at at time zone 'UTC')::date + day as date
    from generate_series(0, p_days - 1) day
  ), event_days as (
    select (u.created_at at time zone 'UTC')::date as date,
      count(*) as requests,
      sum(u.prompt_tokens)::bigint as prompt_tokens,
      sum(u.completion_tokens)::bigint as completion_tokens
    from public.passexam_usage_events u
    where u.user_id = p_user_id and u.created_at >= starts_at and u.created_at <= p_as_of
    group by 1
  ), credit_days as (
    select (t.created_at at time zone 'UTC')::date as date,
      sum(case when t.amount < 0 then -t.amount::bigint else 0 end) as debited,
      sum(case when t.amount > 0 and t.refund_debit_reference is not null then t.amount::bigint else 0 end) as refunded
    from public.passexam_credit_transactions t
    where t.user_id = p_user_id and t.created_at >= starts_at and t.created_at <= p_as_of
    group by 1
  ), daily as (
    select d.date, coalesce(e.requests, 0) as requests,
      coalesce(e.prompt_tokens, 0) as prompt_tokens,
      coalesce(e.completion_tokens, 0) as completion_tokens,
      coalesce(c.debited, 0) as debited, coalesce(c.refunded, 0) as refunded
    from dates d left join event_days e using (date) left join credit_days c using (date)
  ), recent as (
    select u.* from public.passexam_usage_events u
    where u.user_id = p_user_id and u.created_at >= starts_at and u.created_at <= p_as_of
      and (p_before_created_at is null or (u.created_at, u.id) < (p_before_created_at, p_before_id))
    order by u.created_at desc, u.id desc limit (p_limit + 1)
  )
  select jsonb_build_object(
    'summary', (select jsonb_build_object(
      'recordedRequests', sum(requests), 'promptTokens', sum(prompt_tokens), 'completionTokens', sum(completion_tokens),
      'totalTokens', sum(prompt_tokens + completion_tokens),
      'creditsDebited', sum(debited), 'creditsRefunded', sum(refunded), 'netCreditsUsed', sum(debited - refunded)
    ) from daily),
    'daily', (select jsonb_agg(jsonb_build_object(
      'date', date, 'recordedRequests', requests, 'promptTokens', prompt_tokens, 'completionTokens', completion_tokens,
      'totalTokens', prompt_tokens + completion_tokens,
      'creditsDebited', debited, 'creditsRefunded', refunded, 'netCreditsUsed', debited - refunded
    ) order by date) from daily),
    'events', (select coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'action', action, 'provider', provider, 'model', model,
      'promptTokens', prompt_tokens, 'completionTokens', completion_tokens,
      'totalTokens', prompt_tokens::bigint + completion_tokens::bigint, 'recordedCredits', credits,
      'createdAt', to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    ) order by created_at desc, id desc), '[]'::jsonb) from recent)
  ) into result;
  return result;
end;
$$;

revoke execute on function public.passexam_protect_purchase_entitlement(),
  public.passexam_credit_balance_at(uuid, timestamptz),
  public.passexam_get_credit_balance(uuid), public.passexam_consume_credits(uuid, integer, text, text),
  public.passexam_refund_credit_debit(uuid, text, integer, text, text),
  public.passexam_complete_purchase(uuid, text, text, text),
  public.passexam_account_usage_statistics(uuid, integer, timestamptz, timestamptz, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.passexam_get_credit_balance(uuid),
  public.passexam_consume_credits(uuid, integer, text, text),
  public.passexam_refund_credit_debit(uuid, text, integer, text, text),
  public.passexam_complete_purchase(uuid, text, text, text),
  public.passexam_account_usage_statistics(uuid, integer, timestamptz, timestamptz, uuid, integer)
  to service_role;

-- Store only extracted text, generated answers, and hashes of accepted images.
create table public.passexam_account_questions (
  user_id uuid not null references public.passexam_profiles(id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  question_hash text not null check (question_hash ~ '^[0-9a-f]{64}$'),
  question_markdown text not null check (char_length(question_markdown) between 1 and 24000),
  answer_markdown text check (char_length(answer_markdown) between 1 and 24000),
  claim_token uuid,
  lease_expires_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (user_id, id),
  unique (user_id, question_hash),
  check (
    (answer_markdown is null and claim_token is not null and lease_expires_at is not null) or
    (answer_markdown is not null and claim_token is null and lease_expires_at is null)
  )
);

create index passexam_account_questions_ready_idx
  on public.passexam_account_questions (user_id, created_at desc, id desc)
  where answer_markdown is not null;
create index passexam_account_questions_pending_idx
  on public.passexam_account_questions (user_id, lease_expires_at)
  where answer_markdown is null;

create table public.passexam_account_image_cache (
  user_id uuid not null references public.passexam_profiles(id) on delete cascade,
  image_hash text not null check (image_hash ~ '^[0-9a-f]{64}$'),
  result_id uuid,
  cached_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (user_id, image_hash),
  foreign key (user_id, result_id)
    references public.passexam_account_questions (user_id, id) on delete cascade
);

create index passexam_account_image_cache_recent_idx
  on public.passexam_account_image_cache (user_id, cached_at desc, image_hash desc);
create index passexam_account_image_cache_result_idx
  on public.passexam_account_image_cache (user_id, result_id)
  where result_id is not null;

alter table public.passexam_account_questions enable row level security;
alter table public.passexam_account_image_cache enable row level security;
revoke all on public.passexam_account_questions, public.passexam_account_image_cache from public, anon, authenticated, service_role;

create function public.passexam_account_json_result(question public.passexam_account_questions)
returns jsonb
language sql stable strict
set search_path = ''
as $$
  select jsonb_build_object(
    'id', question.id,
    'questionMarkdown', question.question_markdown,
    'answerMarkdown', question.answer_markdown,
    'createdAt', question.created_at
  );
$$;

create function public.passexam_account_lookup_image(p_user_id uuid, p_image_hash text)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object('result', public.passexam_account_json_result(q))
  from public.passexam_account_image_cache i
  left join public.passexam_account_questions q on q.user_id = i.user_id and q.id = i.result_id
  where i.user_id = p_user_id and i.image_hash = p_image_hash and i.expires_at > now();
$$;

create function public.passexam_account_claim_question(
  p_user_id uuid,
  p_question_hash text,
  p_question_markdown text
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  question public.passexam_account_questions%rowtype;
begin
  -- This account-level lock is held only during database mutations. Model
  -- generation runs outside the transaction under the per-question lease.
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 150015));
  delete from public.passexam_account_questions
    where user_id = p_user_id and answer_markdown is null
      and lease_expires_at < now() - interval '1 day';

  insert into public.passexam_account_questions as q
    (user_id, question_hash, question_markdown, claim_token, lease_expires_at)
    values (p_user_id, p_question_hash, p_question_markdown, gen_random_uuid(), clock_timestamp() + interval '3 minutes')
    on conflict (user_id, question_hash) do update set
      claim_token = excluded.claim_token,
      lease_expires_at = excluded.lease_expires_at
    where q.answer_markdown is null and q.lease_expires_at <= clock_timestamp()
    returning q.* into question;

  if found then
    return jsonb_build_object('state', 'claimed', 'id', question.id, 'claimToken', question.claim_token);
  end if;

  select q.* into strict question
    from public.passexam_account_questions q
    where q.user_id = p_user_id and q.question_hash = p_question_hash;
  if question.answer_markdown is not null then
    return jsonb_build_object('state', 'ready', 'result', public.passexam_account_json_result(question));
  end if;
  return jsonb_build_object('state', 'busy');
end;
$$;

create function public.passexam_account_finish_question(
  p_user_id uuid,
  p_result_id uuid,
  p_claim_token uuid,
  p_answer_markdown text
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  question public.passexam_account_questions%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 150015));
  update public.passexam_account_questions q
    set answer_markdown = p_answer_markdown, claim_token = null, lease_expires_at = null,
      created_at = clock_timestamp()
    where q.user_id = p_user_id and q.id = p_result_id and q.claim_token = p_claim_token
    returning q.* into question;
  if not found then return null; end if;
  return public.passexam_account_json_result(question);
end;
$$;

create function public.passexam_account_release_question(
  p_user_id uuid,
  p_result_id uuid,
  p_claim_token uuid
)
returns void
language sql security definer
set search_path = ''
as $$
  delete from public.passexam_account_questions q
    where q.user_id = p_user_id and q.id = p_result_id and q.claim_token = p_claim_token;
$$;

create function public.passexam_account_remember_image(
  p_user_id uuid,
  p_image_hash text,
  p_result_id uuid
)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 150015));
  if p_result_id is not null and not exists (
    select from public.passexam_account_questions q
    where q.user_id = p_user_id and q.id = p_result_id and q.answer_markdown is not null
  ) then
    raise exception 'PassExam result is unavailable';
  end if;

  delete from public.passexam_account_image_cache
    where user_id = p_user_id and expires_at <= now();

  insert into public.passexam_account_image_cache as i
    (user_id, image_hash, result_id, expires_at)
    values (p_user_id, p_image_hash, p_result_id,
      now() + case when p_result_id is null then interval '1 day' else interval '30 days' end)
    on conflict (user_id, image_hash) do update set
      result_id = excluded.result_id,
      cached_at = excluded.cached_at,
      expires_at = excluded.expires_at
    where i.result_id is null and excluded.result_id is not null;

  delete from public.passexam_account_image_cache i
    where i.user_id = p_user_id and i.image_hash in (
      select older.image_hash from public.passexam_account_image_cache older
      where older.user_id = p_user_id
      order by older.cached_at desc, older.image_hash desc offset 1000
    );
end;
$$;

create function public.passexam_account_list_results(p_user_id uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(public.passexam_account_json_result(q) order by q.created_at desc, q.id desc), '[]'::jsonb)
  from (
    select *
    from public.passexam_account_questions
    where user_id = p_user_id and answer_markdown is not null
    order by created_at desc, id desc
    limit 30
  ) q;
$$;

create function public.passexam_account_list_results_page(
  p_user_id uuid,
  p_before_created_at timestamptz default null,
  p_before_id uuid default null
)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if (p_before_created_at is null) <> (p_before_id is null) then
    raise exception 'Both PassExam history cursor values are required' using errcode = '22023';
  end if;

  -- A separate query branch for each page type lets the ready index seek to
  -- the cursor, even when PostgreSQL reuses a generic query plan.
  return (
    select coalesce(jsonb_agg(public.passexam_account_json_result(q) order by q.created_at desc, q.id desc), '[]'::jsonb)
    from (
      (select *
        from public.passexam_account_questions
        where user_id = p_user_id and answer_markdown is not null and p_before_created_at is null
        order by created_at desc, id desc
        limit 31)
      union all
      (select *
        from public.passexam_account_questions
        where user_id = p_user_id and answer_markdown is not null and p_before_created_at is not null
          and (created_at, id) < (p_before_created_at, p_before_id)
        order by created_at desc, id desc
        limit 31)
    ) q
  );
end;
$$;

revoke all on function public.passexam_account_json_result(public.passexam_account_questions) from public, anon, authenticated, service_role;
revoke all on function public.passexam_account_lookup_image(uuid, text),
  public.passexam_account_claim_question(uuid, text, text),
  public.passexam_account_finish_question(uuid, uuid, uuid, text),
  public.passexam_account_release_question(uuid, uuid, uuid),
  public.passexam_account_remember_image(uuid, text, uuid),
  public.passexam_account_list_results(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.passexam_account_lookup_image(uuid, text),
  public.passexam_account_claim_question(uuid, text, text),
  public.passexam_account_finish_question(uuid, uuid, uuid, text),
  public.passexam_account_release_question(uuid, uuid, uuid),
  public.passexam_account_remember_image(uuid, text, uuid),
  public.passexam_account_list_results(uuid)
  to service_role;

revoke all on function public.passexam_account_list_results_page(uuid, timestamptz, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.passexam_account_list_results_page(uuid, timestamptz, uuid)
  to service_role;

commit;
