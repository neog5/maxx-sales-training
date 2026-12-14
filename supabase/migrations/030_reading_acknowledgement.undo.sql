-- Undo 030 · No acknowledgement. finish_reading() as in 018, claim_legacy_progress() as in 023.
-- Drops the acknowledged_at columns and the dates in them.

begin;

drop function if exists public.finish_reading(uuid, boolean);

-- 018
create or replace function public.finish_reading(p_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := public.current_learner();
  v_session public.reading_sessions%rowtype;
  v_course public.courses%rowtype;
begin
  select * into v_session from public.reading_sessions
  where id = p_session_id and user_id = v_user
  for update;
  if not found then
    raise exception 'Reading session not found';
  end if;
  v_course := public.open_course(v_session.course_id);

  if not v_session.checkpoint_passed then
    if exists (
      select 1 from public.reading_session_questions rsq
      join public.questions q on q.id = rsq.question_id
      where rsq.session_id = p_session_id and q.is_active and rsq.answered_at is null
    ) then
      raise exception 'Answer every reading question first';
    end if;
    if exists (
      select 1 from public.course_materials m
      where m.course_id = v_course.id and m.kind = 'video'
        and not exists (
          select 1 from public.reading_session_videos rsv
          where rsv.session_id = p_session_id and rsv.material_id = m.id
        )
    ) then
      raise exception 'Watch every video to the end first';
    end if;
    -- Videos have no minimum time, so a video-only course skips this check.
    -- A few seconds' grace: the reader's timer starts just before the session is saved.
    if exists (select 1 from public.course_materials m where m.course_id = v_course.id and m.kind = 'pdf')
      and now() + interval '5 seconds' < v_session.started_at + make_interval(secs => public.course_min_reading_seconds(v_course.id)) then
      raise exception 'The minimum reading time for this course is not complete yet';
    end if;
    update public.reading_sessions
    set checkpoint_passed = true, completed_at = now()
    where id = p_session_id;
  end if;

  return jsonb_build_object('certificate_id',
    (select id from public.certificates where user_id = v_user and course_id = v_course.id));
end;
$$;

revoke all on function public.finish_reading(uuid) from public, anon;
grant execute on function public.finish_reading(uuid) to authenticated;

-- 023
create or replace function public.claim_legacy_progress(p_user_id uuid)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_row public.legacy_progress%rowtype;
  v_course public.courses%rowtype;
  v_session uuid;
  v_claimed int := 0;
  v_result text;
begin
  select lower(trim(email)) into v_email from public.profiles where id = p_user_id;
  if v_email is null then
    return 0;
  end if;

  for v_row in
    select * from public.legacy_progress
    where email = v_email and claimed_at is null
    order by completed_at
  loop
    v_result := null;
    select * into v_course from public.courses where code = v_row.course_code;

    if v_row.course_code is null then
      v_result := 'kept: course not in this app';
    elsif v_course.id is null then
      continue;  -- course not loaded yet: try again on a later claim
    elsif v_course.archived_at is not null then
      v_result := 'skipped: course archived';
    elsif exists (select 1 from public.certificates where user_id = p_user_id and course_id = v_course.id) then
      v_result := 'skipped: already has a certificate';
    elsif not v_course.view_only and v_row.score is null then
      v_result := 'skipped: no WordPress score';
    else
      begin
        -- Inserted unfinished, so the reading-certificate trigger doesn't issue today's date.
        insert into public.reading_sessions (user_id, course_id, started_at, checkpoint_passed)
        values (p_user_id, v_course.id, v_row.completed_at, false)
        returning id into v_session;

        if v_course.view_only then
          insert into public.certificates (certificate_number, user_id, course_id, reading_session_id,
                                           recipient_name, course_title, course_code, issued_at)
          select 'MXO-' || to_char(v_row.completed_at, 'YYYY') || '-' || lpad(nextval('public.certificate_number_seq')::text, 6, '0'),
                 p_user_id, v_course.id, v_session, p.full_name, v_course.title, v_course.code, v_row.completed_at
          from public.profiles p where p.id = p_user_id;
        else
          -- issue_certificate_on_pass issues the certificate, dated submitted_at.
          insert into public.quiz_attempts (user_id, course_id, started_at, submitted_at, score, passed, status)
          values (p_user_id, v_course.id, v_row.completed_at, v_row.completed_at, v_row.score, true, 'completed');
        end if;

        update public.reading_sessions
        set checkpoint_passed = true, completed_at = v_row.completed_at
        where id = v_session;

        v_result := 'claimed';
        v_claimed := v_claimed + 1;
      exception when others then
        -- Everything for this row is rolled back; it stays waiting with the reason.
        update public.legacy_progress set result = 'failed: ' || sqlerrm where id = v_row.id;
        continue;
      end;
    end if;

    update public.legacy_progress
    set claimed_at = now(), claimed_by = p_user_id, result = v_result
    where id = v_row.id;
  end loop;

  return v_claimed;
end;
$$;
revoke all on function public.claim_legacy_progress(uuid) from public, anon, authenticated;

alter table public.reading_sessions drop column if exists acknowledged_at;
alter table public.legacy_progress drop column if exists acknowledged_at;

commit;
