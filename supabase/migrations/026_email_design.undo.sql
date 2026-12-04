-- Undo 026 · Emails go back to their 009/023/024/025 wording and look.
-- Each function below is copied from the migration named above it. Then the 026 building
-- blocks are dropped.

begin;

-- 024
create or replace function public.email_page(p_name text, p_body text, p_button text default 'Open Sales Training')
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937;max-width:560px">'
    || '<p>Hi ' || public.alert_html(coalesce(nullif(split_part(trim(p_name), ' ', 1), ''), 'there')) || ',</p>'
    || p_body
    || coalesce('<p style="margin:24px 0"><a href="' || public.alert_html(rtrim(public.alert_setting('portal_url'), '/') || '/courses')
         || '" style="background:#D9730D;color:#ffffff;padding:11px 20px;border-radius:10px;text-decoration:none;font-weight:bold">'
         || public.alert_html(p_button) || '</a></p>', '')
    || '<p style="color:#6b7280;font-size:13px">Maxx Orthopedics Sales Training</p></div>';
$$;
revoke all on function public.email_page(text, text, text) from public, anon, authenticated;

-- 024
create or replace function public.email_new_courses(p_pairs jsonb)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emails jsonb;
  v_reply text := public.alert_setting('reply_to_email');
begin
  if lower(coalesce(public.alert_setting('course_emails'), 'on')) = 'off' or p_pairs is null then
    return 0;
  end if;

  with pairs as (
    select (x->>'user_id')::uuid as user_id, (x->>'course_id')::uuid as course_id,
           coalesce((x->>'required')::boolean, true) as required
    from jsonb_array_elements(p_pairs) x
  ), courses as (
    select p.id as user_id, p.email, p.full_name, c.title, bool_or(pr.required) as required
    from pairs pr
    join public.profiles p on p.id = pr.user_id and p.archived_at is null and p.email is not null
    join public.courses c on c.id = pr.course_id and c.is_active and c.archived_at is null
    where not exists (select 1 from public.certificates ce where ce.user_id = p.id and ce.course_id = c.id)
    group by p.id, p.email, p.full_name, c.id, c.title
  ), people as (
    select email, full_name, count(*) as n, bool_or(required) as any_required, min(title) as first_title,
           string_agg('<li>' || public.alert_html(title) || case when required then '' else ' <span style="color:#6b7280">(optional)</span>' end,
                      '' order by required desc, title) as list
    from courses
    group by user_id, email, full_name
  )
  select jsonb_agg(jsonb_build_object(
           'to', jsonb_build_array(email),
           'reply_to', v_reply,
           'subject', case
             when n = 1 and any_required then 'New course: ' || first_title
             when n = 1 then 'New course available: ' || first_title
             else n || ' new courses for you' end,
           'html', public.email_page(full_name,
             '<p>' || case when n = 1 then 'A course has' else 'Courses have' end
               || ' been added for you on Maxx Orthopedics Sales Training:</p><ul>' || list || '</ul>',
             case when n = 1 then 'Start the course' else 'See your courses' end)))
    into v_emails
  from people;

  perform public.send_email_batch(v_emails);
  return coalesce(jsonb_array_length(v_emails), 0);
exception when others then
  raise warning 'Course emails not sent: %', sqlerrm;
  return 0;
end;
$$;
revoke all on function public.email_new_courses(jsonb) from public, anon, authenticated;

-- 025
create or replace function public.email_invites()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text := public.alert_setting('portal_url');
  v_emails jsonb;
begin
  if v_url is null then
    return null;
  end if;
  select jsonb_agg(jsonb_build_object(
           'to', jsonb_build_array(i.email),
           'reply_to', public.alert_setting('reply_to_email'),
           'subject', 'You''re invited to Maxx Orthopedics Sales Training',
           'html', '<p>You have been invited to the Maxx Orthopedics sales training portal.</p>'
             || '<p><a href="' || public.alert_html(rtrim(v_url, '/') || '/login?signup=1&email='
                  || replace(replace(i.email, '%', '%25'), '+', '%2B'))
             || '">Create your account</a> with this email address (' || public.alert_html(i.email)
             || ') and choose a password.</p>'))
    into v_emails
  from added i
  where i.accepted_at is null and i.send_emails;
  perform public.send_email_batch(v_emails);
  return null;
end;
$$;
revoke all on function public.email_invites() from public, anon, authenticated;

-- 024
create or replace function public.send_training_reminders(p_user_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emails jsonb;
  v_sent int;
  v_recent int;
  v_total int;
begin
  if not (public.is_admin() and public.is_active_user()) then
    raise exception 'Only admins can send reminders';
  end if;
  if coalesce(array_length(p_user_ids, 1), 0) > 1000 then
    raise exception 'Too many people at once (1000 at most)';
  end if;

  select count(distinct u) into v_total from unnest(p_user_ids) u;

  create temporary table reminder_due on commit drop as
    select p.id as user_id, p.email, p.full_name, count(*)::int as n,
           string_agg('<li>' || public.alert_html(c.title) || '</li>', '' order by c.title) as list
    from public.required_courses() rc
    join public.profiles p on p.id = rc.user_id and p.email is not null
    join public.courses c on c.id = rc.course_id
    where rc.user_id = any(p_user_ids)
      and not exists (select 1 from public.certificates ce where ce.user_id = rc.user_id and ce.course_id = rc.course_id)
    group by p.id, p.email, p.full_name;

  select count(*) into v_recent from reminder_due d
  where exists (select 1 from public.training_reminders r where r.user_id = d.user_id and r.sent_at > now() - interval '20 hours');
  delete from reminder_due d
  where exists (select 1 from public.training_reminders r where r.user_id = d.user_id and r.sent_at > now() - interval '20 hours');

  select jsonb_agg(jsonb_build_object(
           'to', jsonb_build_array(email),
           'reply_to', public.alert_setting('reply_to_email'),
           'subject', 'Reminder: ' || case when n = 1 then '1 course' else n || ' courses' end || ' to finish',
           'html', public.email_page(full_name,
             '<p>A reminder that ' || case when n = 1 then 'this required course is' else 'these required courses are' end
               || ' still waiting for you:</p><ul>' || list || '</ul>', 'Continue training'))),
         count(*)
    into v_emails, v_sent
  from reminder_due;

  insert into public.training_reminders (user_id, sent_by, course_count)
  select user_id, (select auth.uid()), n from reminder_due;

  perform public.send_email_batch(v_emails);
  drop table reminder_due;
  return jsonb_build_object('sent', v_sent, 'recent', v_recent, 'done', v_total - v_sent - v_recent);
end;
$$;
revoke all on function public.send_training_reminders(uuid[]) from public, anon;
grant execute on function public.send_training_reminders(uuid[]) to authenticated;

-- 024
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
  v_body text;
begin
  select full_name, email into v_person from public.profiles where id = new.user_id;
  select title into v_course from public.courses where id = new.course_id;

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
    || coalesce(v_person.full_name, v_person.email, 'Someone')
    || coalesce(' · ' || v_course, '');
  v_body := '<p>' || public.alert_html(coalesce(v_person.full_name, 'Someone')) || ' (' || public.alert_html(v_person.email) || ') '
    || case new.kind
         when 'problem' then 'reported a problem'
         when 'attempts' then 'is out of attempts on <strong>' || public.alert_html(coalesce(v_course, 'a course')) || '</strong> and asks for more'
         else 'asked a question' end
    || '.</p>'
    || case when length(trim(new.message)) > 0
         then '<blockquote style="margin:0;padding:8px 14px;border-left:3px solid #D9730D;white-space:pre-wrap">'
              || public.alert_html(new.message) || '</blockquote>' else '' end
    || case when new.page is not null then '<p style="color:#6b7280;font-size:13px">Page: ' || public.alert_html(new.page) || '</p>' else '' end
    || '<p>Reply to this email to answer them.</p>'
    || public.alert_profile_link(new.user_id);

  perform public.send_email_batch(jsonb_build_array(jsonb_build_object(
    'to', v_to, 'reply_to', v_person.email, 'subject', v_subject, 'html', v_body)));
  return null;
end;
$$;
revoke all on function public.email_help_request() from public, anon, authenticated;

-- 023
create or replace function public.alert_new_signup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if lower(coalesce(public.alert_setting('signup_alerts'), 'on')) = 'off' then
    return new;
  end if;
  perform public.send_admin_alert(
    'New sign-up: ' || coalesce(new.full_name, new.email, 'Unknown user'),
    '<p>' || public.alert_html(coalesce(new.full_name, 'Someone')) || ' (' || public.alert_html(new.email)
      || ') just created an account on the training portal.</p>'
      || '<p>They start as a learner. Add them to a training group or change their role if needed.</p>'
      || public.alert_profile_link(new.id)
  );
  return new;
end;
$$;

-- 009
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
    '<p>' || public.alert_html(coalesce(learner.full_name, 'A learner')) || ' (' || public.alert_html(learner.email)
      || ') has failed <strong>' || public.alert_html(coalesce(course_title, 'a course'))
      || '</strong> three times and cannot take the test again until an admin approves more attempts.</p>'
      || '<p>Latest score: ' || coalesce(new.score::text, '?') || '%.</p>'
      || public.alert_profile_link(new.user_id)
  );
  return new;
end;
$$;

drop function if exists public.email_admin(text, text, uuid, text);
drop function if exists public.portal_link(text);
drop function if exists public.email_person(text, text);
drop function if exists public.email_facts(text);
drop function if exists public.email_fact(text, text);
drop function if exists public.email_courses(text);
drop function if exists public.email_course(text, boolean);
drop function if exists public.email_greeting(text);
drop function if exists public.email_p(text);
drop function if exists public.email_layout(text, text, text, text, text, text);

commit;

notify pgrst, 'reload schema';
