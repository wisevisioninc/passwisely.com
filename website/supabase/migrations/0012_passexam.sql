begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Store only extracted text, generated answers, and hashes of accepted images.
create table public.passexam_questions (
  user_id uuid not null references auth.users(id) on delete cascade,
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

create index passexam_questions_ready_idx
  on public.passexam_questions (user_id, created_at desc, id desc)
  where answer_markdown is not null;
create index passexam_questions_pending_idx
  on public.passexam_questions (user_id, lease_expires_at)
  where answer_markdown is null;

create table public.passexam_image_cache (
  user_id uuid not null references auth.users(id) on delete cascade,
  image_hash text not null check (image_hash ~ '^[0-9a-f]{64}$'),
  result_id uuid,
  cached_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (user_id, image_hash),
  foreign key (user_id, result_id)
    references public.passexam_questions (user_id, id) on delete cascade
);

create index passexam_image_cache_recent_idx
  on public.passexam_image_cache (user_id, cached_at desc, image_hash desc);
create index passexam_image_cache_result_idx
  on public.passexam_image_cache (user_id, result_id)
  where result_id is not null;

alter table public.passexam_questions enable row level security;
alter table public.passexam_image_cache enable row level security;
revoke all on public.passexam_questions, public.passexam_image_cache from public, anon, authenticated, service_role;

create function public.passexam_json_result(question public.passexam_questions)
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

create function public.passexam_lookup_image(p_user_id uuid, p_image_hash text)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object('result', public.passexam_json_result(q))
  from public.passexam_image_cache i
  left join public.passexam_questions q on q.user_id = i.user_id and q.id = i.result_id
  where i.user_id = p_user_id and i.image_hash = p_image_hash and i.expires_at > now();
$$;

create function public.passexam_claim_question(
  p_user_id uuid,
  p_question_hash text,
  p_question_markdown text
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  question public.passexam_questions%rowtype;
begin
  -- This account-level lock is held only during database mutations. Model
  -- generation runs outside the transaction under the per-question lease.
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 120012));
  delete from public.passexam_questions
    where user_id = p_user_id and answer_markdown is null
      and lease_expires_at < now() - interval '1 day';

  insert into public.passexam_questions as q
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
    from public.passexam_questions q
    where q.user_id = p_user_id and q.question_hash = p_question_hash;
  if question.answer_markdown is not null then
    return jsonb_build_object('state', 'ready', 'result', public.passexam_json_result(question));
  end if;
  return jsonb_build_object('state', 'busy');
end;
$$;

create function public.passexam_finish_question(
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
  question public.passexam_questions%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 120012));
  update public.passexam_questions q
    set answer_markdown = p_answer_markdown, claim_token = null, lease_expires_at = null,
      created_at = clock_timestamp()
    where q.user_id = p_user_id and q.id = p_result_id and q.claim_token = p_claim_token
    returning q.* into question;
  if not found then return null; end if;

  -- Keep the newest completed results per account. An image referring to a
  -- pruned result is removed by the composite foreign key.
  delete from public.passexam_questions q
    where q.user_id = p_user_id and q.id in (
      select older.id from public.passexam_questions older
      where older.user_id = p_user_id and older.answer_markdown is not null
      order by older.created_at desc, older.id desc offset 300
    );
  return public.passexam_json_result(question);
end;
$$;

create function public.passexam_release_question(
  p_user_id uuid,
  p_result_id uuid,
  p_claim_token uuid
)
returns void
language sql security definer
set search_path = ''
as $$
  delete from public.passexam_questions q
    where q.user_id = p_user_id and q.id = p_result_id and q.claim_token = p_claim_token;
$$;

create function public.passexam_remember_image(
  p_user_id uuid,
  p_image_hash text,
  p_result_id uuid
)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 120012));
  if p_result_id is not null and not exists (
    select from public.passexam_questions q
    where q.user_id = p_user_id and q.id = p_result_id and q.answer_markdown is not null
  ) then
    raise exception 'PassExam result is unavailable';
  end if;

  delete from public.passexam_image_cache
    where user_id = p_user_id and expires_at <= now();

  insert into public.passexam_image_cache as i
    (user_id, image_hash, result_id, expires_at)
    values (p_user_id, p_image_hash, p_result_id,
      now() + case when p_result_id is null then interval '1 day' else interval '30 days' end)
    on conflict (user_id, image_hash) do update set
      result_id = excluded.result_id,
      cached_at = excluded.cached_at,
      expires_at = excluded.expires_at
    where i.result_id is null and excluded.result_id is not null;

  delete from public.passexam_image_cache i
    where i.user_id = p_user_id and i.image_hash in (
      select older.image_hash from public.passexam_image_cache older
      where older.user_id = p_user_id
      order by older.cached_at desc, older.image_hash desc offset 1000
    );
end;
$$;

create function public.passexam_list_results(p_user_id uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(public.passexam_json_result(q) order by q.created_at desc, q.id desc), '[]'::jsonb)
  from (
    select *
    from public.passexam_questions
    where user_id = p_user_id and answer_markdown is not null
    order by created_at desc, id desc
    limit 30
  ) q;
$$;

revoke all on function public.passexam_json_result(public.passexam_questions) from public, anon, authenticated, service_role;
revoke all on function public.passexam_lookup_image(uuid, text),
  public.passexam_claim_question(uuid, text, text),
  public.passexam_finish_question(uuid, uuid, uuid, text),
  public.passexam_release_question(uuid, uuid, uuid),
  public.passexam_remember_image(uuid, text, uuid),
  public.passexam_list_results(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.passexam_lookup_image(uuid, text),
  public.passexam_claim_question(uuid, text, text),
  public.passexam_finish_question(uuid, uuid, uuid, text),
  public.passexam_release_question(uuid, uuid, uuid),
  public.passexam_remember_image(uuid, text, uuid),
  public.passexam_list_results(uuid)
  to service_role;

commit;
