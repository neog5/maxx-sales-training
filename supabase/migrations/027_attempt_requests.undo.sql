-- Undo 027 · Attempt emails open the profile again, no approval email, no approval check.
-- The two functions below are copied from 026.

begin;

drop trigger if exists email_attempts_unlocked on public.attempt_unlocks;
drop function if exists public.email_attempts_unlocked();
drop trigger if exists check_attempt_unlock on public.attempt_unlocks;
drop function if exists public.check_attempt_unlock();

-- 026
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
  v_body text;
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
  v_body := public.email_facts(
        public.email_fact('From', public.email_person(v_person.full_name, v_person.email))
     || public.email_fact('Course', public.alert_html(v_course))
     || public.email_fact('Page', case when new.page is not null then '<a href="'
          || public.alert_html(coalesce(public.portal_link(new.page), new.page)) || '" style="color:#174A7C">'
          || public.alert_html(new.page) || '</a>' end))
    || case when new.kind = 'attempts'
         then public.email_p('They''re out of attempts on this course and are asking for more. '
                             || 'Give more attempts on their profile.')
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
    'html', public.email_admin(
      case new.kind when 'problem' then 'Problem reported' when 'attempts' then 'More attempts requested' else 'New question' end,
      v_body, new.user_id, left(coalesce(nullif(trim(new.message), ''), v_name || coalesce(' · ' || v_course, '')), 140)))));
  return null;
end;
$$;
revoke all on function public.email_help_request() from public, anon, authenticated;

-- 026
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
    public.email_admin('Out of attempts',
      public.email_facts(
           public.email_fact('Learner', public.email_person(learner.full_name, learner.email))
        || public.email_fact('Course', public.alert_html(coalesce(course_title, 'a course')))
        || public.email_fact('Last score', coalesce(new.score::text || '%', '–')))
        || public.email_p('They''ve failed the test three times and can''t retake it until an admin gives more attempts.'),
      new.user_id,
      coalesce(learner.full_name, learner.email, 'A learner') || ' can''t retake ' || coalesce(course_title, 'a course') || '.')
  );
  return new;
end;
$$;

revoke all on function public.alert_attempts_exhausted() from public, anon, authenticated;

drop function if exists public.email_admin_attempts(text, text, uuid, uuid, text);

commit;
