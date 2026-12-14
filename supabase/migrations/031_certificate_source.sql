-- 031 · Certificates say where they came from
--
-- certificates.source is 'app' for a certificate earned here, or 'previous_portal' for one
-- carried over from the previous portal (WordPress/LearnDash) by claim_legacy_progress().
-- The app shows the second as "previous portal" on profiles, certificates and the audit export.
-- Existing carried-over certificates are found through their claimed legacy_progress row.
--
-- Requires 030. Undo: supabase/migrations/031_certificate_source.undo.sql

begin;

alter table public.certificates add column if not exists source text not null default 'app';
alter table public.certificates drop constraint if exists certificates_source_check;
alter table public.certificates add constraint certificates_source_check
  check (source in ('app', 'previous_portal'));
comment on column public.certificates.source is
  'app: earned in this app. previous_portal: carried over from the previous portal (legacy_progress).';

update public.certificates c
set source = 'previous_portal'
from public.legacy_progress lp
where lp.claimed_by = c.user_id
  and lp.course_code = c.course_code
  and lp.result = 'claimed'
  and lp.completed_at = c.issued_at
  and c.source <> 'previous_portal';

-- As in 030, plus: the certificate it creates is marked as carried over.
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

        update public.certificates set source = 'previous_portal'
        where user_id = p_user_id and course_id = v_course.id;

        update public.reading_sessions
        set checkpoint_passed = true, completed_at = v_row.completed_at,
            acknowledged_at = case when v_course.view_only then v_row.acknowledged_at end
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

commit;
