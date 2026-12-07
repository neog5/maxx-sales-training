-- 027 · More attempts: a review page, an approval email, no double approvals
--
-- 1. The admin emails about attempts ("More attempts requested", "Out of attempts") now open
--    /admin/attempts/<learner>/<course>, a page for that one request, instead of the profile.
--    Button: "Review request".
-- 2. When an admin approves more attempts, the learner is emailed with a button to the test.
-- 3. An admin's approval is refused while the learner still has attempts left, so two admins
--    opening the same email can't both approve. (Anyone else is refused by row-level security
--    as before; service-role writes skip the check.)
--
-- Requires 007, 024, 026. Undo: supabase/migrations/027_attempt_requests.undo.sql

begin;

-- ── Admin emails about attempts ───────────────────────────────────────────
-- As email_admin() (026), with a button to the request page.
create or replace function public.email_admin_attempts(p_title text, p_body text, p_user_id uuid, p_course_id uuid, p_preheader text default null)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select public.email_layout(p_title, p_body, 'Review request',
    public.portal_link('/admin/attempts/' || p_user_id || '/' || p_course_id),
    p_preheader, 'Admin alert from the training portal.');
$$;
revoke all on function public.email_admin_attempts(text, text, uuid, uuid, text) from public, anon, authenticated;

-- As in 026; attempts requests use email_admin_attempts().
create or replace function public.email_help_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person record;
  v_course text;
  v_to jsonb;
  v_subject text;
  v_name text;
  v_title text;
  v_body text;
  v_preheader text;
begin
  select full_name, email into v_person from public.profiles where id = new.user_id;
  select title into v_course from public.courses where id = new.course_id;
  v_name := coalesce(nullif(trim(v_person.full_name), ''), v_person.email, 'Someone');

  if new.kind = 'problem' then
    select jsonb_agg(trim(e)) into v_to
    from unnest(string_to_array(public.alert_setting('support_email'), ',')) e
    where trim(e) <> '';
  end if;
  if v_to is null then
    select jsonb_agg(email) into v_to from (
      select distinct lower(email) as email from public.profiles
      where email is not null and archived_at is null
        and role = any(case when new.kind = 'problem' then array['super_admin'] else array['admin', 'super_admin'] end)
      limit 50
    ) r;
  end if;

  v_subject := case new.kind
    when 'problem' then 'Problem reported: '
    when 'attempts' then 'More attempts requested: '
    else 'Question: ' end
    || v_name || coalesce(' · ' || v_course, '');
  v_title := case new.kind when 'problem' then 'Problem reported' when 'attempts' then 'More attempts requested' else 'New question' end;
  v_preheader := left(coalesce(nullif(trim(new.message), ''), v_name || coalesce(' · ' || v_course, '')), 140);
  v_body := public.email_facts(
        public.email_fact('From', public.email_person(v_person.full_name, v_person.email))
     || public.email_fact('Course', public.alert_html(v_course))
     || public.email_fact('Page', case when new.page is not null then '<a href="'
          || public.alert_html(coalesce(public.portal_link(new.page), new.page)) || '" style="color:#174A7C">'
          || public.alert_html(new.page) || '</a>' end))
    || case when new.kind = 'attempts'
         then public.email_p('They''re out of attempts on this course and are asking for more.')
         else '' end
    || case when length(trim(new.message)) > 0
         then '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px"><tr>'
              || '<td style="padding:12px 16px;border-left:3px solid #F78E1E;background:#FFF8F0;white-space:pre-wrap;color:#112345">'
              || public.alert_html(new.message) || '</td></tr></table>'
         else '' end
    || public.email_p('<span style="color:#4F5B78">Reply to this email to answer ' || public.alert_html(split_part(v_name, ' ', 1))
                      || ' directly.</span>');

  perform public.send_email_batch(jsonb_build_array(jsonb_build_object(
    'to', v_to, 'reply_to', v_person.email, 'subject', v_subject,
    'html', case when new.kind = 'attempts'
              then public.email_admin_attempts(v_title, v_body, new.user_id, new.course_id, v_preheader)
              else public.email_admin(v_title, v_body, new.user_id, v_preheader) end)));
  return null;
end;
$$;
revoke all on function public.email_help_request() from public, anon, authenticated;

-- As in 026, with the button to the request page.
create or replace function public.alert_attempts_exhausted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  learner record;
  course_title text;
begin
  if public.attempts_remaining(new.user_id, new.course_id) is distinct from 0 then
    return new;
  end if;

  select full_name, email into learner from public.profiles where id = new.user_id;
  select title into course_title from public.courses where id = new.course_id;

  perform public.send_admin_alert(
    'Out of attempts: ' || coalesce(learner.full_name, learner.email, 'A learner') || ' · ' || coalesce(course_title, 'a course'),
    public.email_admin_attempts('Out of attempts',
      public.email_facts(
           public.email_fact('Learner', public.email_person(learner.full_name, learner.email))
        || public.email_fact('Course', public.alert_html(coalesce(course_title, 'a course')))
        || public.email_fact('Last score', coalesce(new.score::text || '%', '–')))
        || public.email_p('They''ve failed the test three times and can''t retake it until an admin gives more attempts.'),
      new.user_id, new.course_id,
      coalesce(learner.full_name, learner.email, 'A learner') || ' can''t retake ' || coalesce(course_title, 'a course') || '.')
  );
  return new;
end;
$$;
revoke all on function public.alert_attempts_exhausted() from public, anon, authenticated;

-- ── No approval while attempts are left ───────────────────────────────────
create or replace function public.check_attempt_unlock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Runs before row-level security: non-admins are left to its refusal.
  if (select auth.uid()) is not null and public.is_admin()
     and public.attempts_remaining(new.user_id, new.course_id) is distinct from 0 then
    raise exception 'They still have attempts left on this course';
  end if;
  return new;
end;
$$;
revoke all on function public.check_attempt_unlock() from public, anon, authenticated;

drop trigger if exists check_attempt_unlock on public.attempt_unlocks;
create trigger check_attempt_unlock before insert on public.attempt_unlocks
  for each row execute function public.check_attempt_unlock();

-- ── Tell the learner ──────────────────────────────────────────────────────
-- A failed email must not undo the approval, so errors only warn.
create or replace function public.email_attempts_unlocked()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person record;
  v_course record;
begin
  select full_name, email, archived_at into v_person from public.profiles where id = new.user_id;
  select id, title into v_course from public.courses where id = new.course_id;
  if v_person.email is null or v_person.archived_at is not null then
    return null;
  end if;

  perform public.send_email_batch(jsonb_build_array(jsonb_build_object(
    'to', jsonb_build_array(v_person.email),
    'reply_to', public.alert_setting('reply_to_email'),
    'subject', 'More attempts: ' || coalesce(v_course.title, 'your course'),
    'html', public.email_layout(
      'You have 3 more attempts',
      public.email_greeting(v_person.full_name)
        || public.email_p('An admin gave you 3 more attempts at the test for <strong>'
                          || public.alert_html(coalesce(v_course.title, 'your course')) || '</strong>.'),
      'Take the test',
      public.portal_link('/courses/' || new.course_id || '/quiz'),
      'You can take the test for ' || coalesce(v_course.title, 'your course') || ' again.',
      'Need a hand? Use <strong>Get help</strong> in the portal''s account menu.'))));
  return null;
exception when others then
  raise warning 'More attempts email not sent: %', sqlerrm;
  return null;
end;
$$;
revoke all on function public.email_attempts_unlocked() from public, anon, authenticated;

drop trigger if exists email_attempts_unlocked on public.attempt_unlocks;
create trigger email_attempts_unlocked after insert on public.attempt_unlocks
  for each row execute function public.email_attempts_unlocked();

commit;
