begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table public.passexam_credentials (
  user_id uuid primary key references public.passexam_profiles(id) on delete cascade,
  password_hash text not null
);

create table public.passexam_auth_sessions (
  token_hash text primary key check (token_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid not null references public.passexam_profiles(id) on delete cascade,
  kind text not null check (kind in ('web', 'desktop')),
  expires_at timestamptz not null
);
create index passexam_auth_sessions_user_idx on public.passexam_auth_sessions (user_id, expires_at);

create table public.passexam_password_resets (
  token_hash text primary key check (token_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid not null unique references public.passexam_profiles(id) on delete cascade,
  expires_at timestamptz not null
);

create table public.passexam_auth_attempts (
  scope text not null,
  subject text not null,
  attempts integer not null,
  expires_at timestamptz not null,
  primary key (scope, subject)
);
create index passexam_auth_attempts_expiry_idx on public.passexam_auth_attempts (expires_at);

alter table public.passexam_credentials enable row level security;
alter table public.passexam_auth_sessions enable row level security;
alter table public.passexam_password_resets enable row level security;
alter table public.passexam_auth_attempts enable row level security;
revoke all on public.passexam_credentials, public.passexam_auth_sessions,
  public.passexam_password_resets, public.passexam_auth_attempts
  from public, anon, authenticated, service_role;

-- Supabase and self-managed Postgres can install pgcrypto in different schemas.
-- Bind to the installed extension without changing its configuration.
do $migration$
declare
  extension_schema text;
begin
  select n.nspname into strict extension_schema
  from pg_catalog.pg_extension e
  join pg_catalog.pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'pgcrypto';
  execute format($definition$
    create function public.passexam_auth_bcrypt(p_password_sha256 text, p_hash text default null)
    returns text language sql volatile set search_path = '' as $body$
      select %1$I.crypt(p_password_sha256, coalesce(p_hash, %1$I.gen_salt('bf', 12)))
    $body$;
  $definition$, extension_schema);
end;
$migration$;

create function public.passexam_auth_rate_allowed(
  p_scope text, p_subject text, p_limit integer, p_window interval
)
returns boolean language plpgsql set search_path = '' as $$
declare
  current_time_value timestamptz := clock_timestamp();
  allowed boolean;
begin
  if p_subject is null then return true; end if;

  -- Lock only a bounded set and skip rows being handled by concurrent requests.
  delete from public.passexam_auth_attempts a where (a.scope, a.subject) in (
    select e.scope, e.subject from public.passexam_auth_attempts e
    where e.expires_at <= current_time_value
    order by e.expires_at limit 32 for update skip locked
  );

  insert into public.passexam_auth_attempts as a (scope, subject, attempts, expires_at)
    values (p_scope, p_subject, 1, current_time_value + p_window)
  on conflict (scope, subject) do update set
    attempts = case when a.expires_at <= current_time_value then 1 else a.attempts + 1 end,
    expires_at = case when a.expires_at <= current_time_value then excluded.expires_at else a.expires_at end
    where a.expires_at <= current_time_value or a.attempts < p_limit
  returning true into allowed;
  return coalesce(allowed, false);
end;
$$;

create function public.passexam_auth_register(
  p_email text, p_locale text, p_password_sha256 text, p_token_hash text, p_kind text, p_client_key text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  profile public.passexam_profiles%rowtype;
begin
  if p_password_sha256 is null or p_password_sha256 !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid password data';
  end if;
  if not public.passexam_auth_rate_allowed('register-client', p_client_key, 10, interval '15 minutes') then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  insert into public.passexam_profiles (email, locale) values (p_email, p_locale)
    on conflict (lower(email)) do nothing returning * into profile;
  if not found then return jsonb_build_object('status', 'duplicate'); end if;

  insert into public.passexam_credentials (user_id, password_hash)
    values (profile.id, public.passexam_auth_bcrypt(p_password_sha256));
  insert into public.passexam_credit_transactions (user_id, amount, balance_after, type, reference)
    values (profile.id, profile.credits, profile.credits, 'welcome', 'welcome:' || profile.id::text);
  insert into public.passexam_auth_sessions (token_hash, user_id, kind, expires_at)
    values (p_token_hash, profile.id, p_kind, clock_timestamp() + interval '30 days');
  return jsonb_build_object('status', 'ok', 'userId', profile.id);
end;
$$;

create function public.passexam_auth_login(
  p_email text, p_password_sha256 text, p_token_hash text, p_kind text, p_client_key text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  credential public.passexam_credentials%rowtype;
begin
  if p_password_sha256 is null or p_password_sha256 !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid password data';
  end if;
  if not public.passexam_auth_rate_allowed('login-client', p_client_key, 50, interval '15 minutes') then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  select c.* into credential from public.passexam_profiles p
    join public.passexam_credentials c on c.user_id = p.id
    where lower(p.email) = p_email for update of c;
  if not found then return jsonb_build_object('status', 'email_not_found'); end if;
  if not public.passexam_auth_rate_allowed('login', credential.user_id::text, 10, interval '15 minutes') then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  if public.passexam_auth_bcrypt(p_password_sha256, credential.password_hash) <> credential.password_hash then
    return jsonb_build_object('status', 'invalid_password');
  end if;

  delete from public.passexam_auth_attempts where scope = 'login' and subject = credential.user_id::text;
  delete from public.passexam_auth_sessions where user_id = credential.user_id and expires_at <= clock_timestamp();
  insert into public.passexam_auth_sessions (token_hash, user_id, kind, expires_at)
    values (p_token_hash, credential.user_id, p_kind, clock_timestamp() + interval '30 days');
  return jsonb_build_object('status', 'ok', 'userId', credential.user_id);
end;
$$;

create function public.passexam_auth_get_session(p_token_hash text, p_kind text)
returns uuid language sql stable security definer set search_path = '' as $$
  select s.user_id from public.passexam_auth_sessions s
    where s.token_hash = p_token_hash and s.kind = p_kind and s.expires_at > now();
$$;

create function public.passexam_auth_revoke_session(p_token_hash text, p_kind text)
returns void language sql security definer set search_path = '' as $$
  delete from public.passexam_auth_sessions s where s.token_hash = p_token_hash and s.kind = p_kind;
$$;

create function public.passexam_auth_change_password(
  p_user_id uuid, p_current_password_sha256 text, p_new_password_sha256 text
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  stored_hash text;
begin
  if p_current_password_sha256 is null or p_current_password_sha256 !~ '^[a-f0-9]{64}$'
    or p_new_password_sha256 is null or p_new_password_sha256 !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid password data';
  end if;
  select c.password_hash into stored_hash from public.passexam_credentials c
    where c.user_id = p_user_id for update;
  if not found then return 'invalid_password'; end if;
  if not public.passexam_auth_rate_allowed('change-password', p_user_id::text, 10, interval '15 minutes') then
    return 'rate_limited';
  end if;
  if public.passexam_auth_bcrypt(p_current_password_sha256, stored_hash) <> stored_hash then return 'invalid_password'; end if;

  update public.passexam_credentials set password_hash = public.passexam_auth_bcrypt(p_new_password_sha256)
    where user_id = p_user_id;
  delete from public.passexam_auth_sessions where user_id = p_user_id;
  delete from public.passexam_password_resets where user_id = p_user_id;
  delete from public.passexam_auth_attempts where scope in ('login', 'change-password') and subject = p_user_id::text;
  return 'ok';
end;
$$;

create function public.passexam_auth_begin_reset(p_email text, p_token_hash text, p_client_key text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid;
begin
  if not public.passexam_auth_rate_allowed('reset-client', p_client_key, 10, interval '30 minutes') then return false; end if;
  select c.user_id into owner_id from public.passexam_profiles p
    join public.passexam_credentials c on c.user_id = p.id
    where lower(p.email) = p_email for update of c;
  if not found then return false; end if;
  if not public.passexam_auth_rate_allowed('reset', owner_id::text, 3, interval '30 minutes') then return false; end if;

  insert into public.passexam_password_resets (token_hash, user_id, expires_at)
    values (p_token_hash, owner_id, clock_timestamp() + interval '30 minutes')
    on conflict (user_id) do update set token_hash = excluded.token_hash, expires_at = excluded.expires_at;
  return true;
end;
$$;

create function public.passexam_auth_complete_reset(p_token_hash text, p_new_password_sha256 text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid;
begin
  if p_new_password_sha256 is null or p_new_password_sha256 !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid password data';
  end if;
  select r.user_id into owner_id from public.passexam_password_resets r
    where r.token_hash = p_token_hash and r.expires_at > clock_timestamp();
  if not found then return false; end if;
  perform from public.passexam_credentials c where c.user_id = owner_id for update;
  if not found then return false; end if;
  delete from public.passexam_password_resets r where r.token_hash = p_token_hash
    and r.user_id = owner_id and r.expires_at > clock_timestamp();
  if not found then return false; end if;

  update public.passexam_credentials set password_hash = public.passexam_auth_bcrypt(p_new_password_sha256)
    where user_id = owner_id;
  delete from public.passexam_auth_sessions where user_id = owner_id;
  delete from public.passexam_auth_attempts where scope in ('login', 'change-password') and subject = owner_id::text;
  return true;
end;
$$;

revoke all on function public.passexam_auth_bcrypt(text, text),
  public.passexam_auth_rate_allowed(text, text, integer, interval) from public, anon, authenticated, service_role;
revoke all on function public.passexam_auth_register(text, text, text, text, text, text),
  public.passexam_auth_login(text, text, text, text, text), public.passexam_auth_get_session(text, text),
  public.passexam_auth_revoke_session(text, text), public.passexam_auth_change_password(uuid, text, text),
  public.passexam_auth_begin_reset(text, text, text), public.passexam_auth_complete_reset(text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.passexam_auth_register(text, text, text, text, text, text),
  public.passexam_auth_login(text, text, text, text, text), public.passexam_auth_get_session(text, text),
  public.passexam_auth_revoke_session(text, text), public.passexam_auth_change_password(uuid, text, text),
  public.passexam_auth_begin_reset(text, text, text), public.passexam_auth_complete_reset(text, text)
  to service_role;

commit;
