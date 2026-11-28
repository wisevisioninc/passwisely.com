begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create or replace function public.passexam_finish_question(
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
  return public.passexam_json_result(question);
end;
$$;

create function public.passexam_list_results_page(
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
    select coalesce(jsonb_agg(public.passexam_json_result(q) order by q.created_at desc, q.id desc), '[]'::jsonb)
    from (
      (select *
        from public.passexam_questions
        where user_id = p_user_id and answer_markdown is not null and p_before_created_at is null
        order by created_at desc, id desc
        limit 31)
      union all
      (select *
        from public.passexam_questions
        where user_id = p_user_id and answer_markdown is not null and p_before_created_at is not null
          and (created_at, id) < (p_before_created_at, p_before_id)
        order by created_at desc, id desc
        limit 31)
    ) q
  );
end;
$$;

revoke all on function public.passexam_list_results_page(uuid, timestamptz, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.passexam_list_results_page(uuid, timestamptz, uuid)
  to service_role;

commit;
