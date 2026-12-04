-- 026 · One look for every email
--
-- Every email the portal sends now shares one branded layout: the white Maxx logo on a blue
-- band, an orange stripe, a white card with a heading, an orange button, and a short footer.
-- Built from tables with inline styles so it holds up in Outlook. Wording is tightened too.
--
--   Learners: invite, new course(s), reminder.
--   Admins:   new sign-up, out of attempts, help request (problem, question, more attempts).
--
-- Subjects stay the same, apart from the reminder ("required" added). Who gets what, and when,
-- is unchanged: only the subject wording and the HTML change.
--
-- The logo is loaded from <portal_url>/maxx-ortho-logo-white.png; without portal_url the band
-- shows the name in text. Single-course emails now open that course.
--
-- Requires 009, 023, 024, 025. Undo: supabase/migrations/026_email_design.undo.sql

begin;

-- ── Building blocks ───────────────────────────────────────────────────────
-- The whole email. p_title is plain text (escaped here); p_body and p_footer are HTML.
-- No button unless both p_button and p_url are given.
create or replace function public.email_layout(
  p_title text,
  p_body text,
  p_button text default null,
  p_url text default null,
  p_preheader text default null,
  p_footer text default null
)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
    || '<meta name="viewport" content="width=device-width,initial-scale=1">'
    || '<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only">'
    || '<title>' || public.alert_html(coalesce(p_title, 'Maxx Orthopedics Sales Training')) || '</title></head>'
    || '<body style="margin:0;padding:0;background:#F5F6F8;-webkit-text-size-adjust:100%">'
    || coalesce('<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">'
         || public.alert_html(p_preheader) || '</div>', '')
    || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F5F6F8" style="background:#F5F6F8">'
    || '<tr><td align="center" style="padding:24px 12px">'
    || '<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px">'
    -- Blue band with the logo.
    -- Outlook blocks images until asked, so the alt text and the label carry it without the logo.
    || '<tr><td bgcolor="#174A7C" style="background:#174A7C;border-radius:12px 12px 0 0;padding:18px 28px">'
    || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td valign="middle">'
    || case when portal is not null
         then '<img src="' || public.alert_html(portal || '/maxx-ortho-logo-white.png') || '" width="92" alt="MAXX"'
              || ' style="display:block;width:92px;height:auto;border:0;outline:none;text-decoration:none;'
              || 'font-family:Arial,Helvetica,sans-serif;font-size:20px;font-weight:bold;letter-spacing:1px;color:#FFFFFF">'
         else '<span style="font-family:Arial,Helvetica,sans-serif;font-size:20px;font-weight:bold;letter-spacing:1px;color:#FFFFFF">MAXX</span>'
       end
    || '</td><td align="right" valign="middle" style="font-family:Arial,Helvetica,sans-serif;font-size:13px;'
    || 'font-weight:bold;letter-spacing:.4px;color:#FFFFFF">Sales Training</td></tr></table>'
    || '</td></tr>'
    || '<tr><td bgcolor="#F78E1E" height="4" style="background:#F78E1E;height:4px;line-height:4px;font-size:4px">&nbsp;</td></tr>'
    -- The card.
    || '<tr><td bgcolor="#FFFFFF" style="background:#FFFFFF;border-radius:0 0 12px 12px;padding:28px;'
    || 'font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#112345">'
    || coalesce('<h1 style="margin:0 0 16px;font-size:21px;line-height:1.3;font-weight:bold;color:#112345">'
         || public.alert_html(p_title) || '</h1>', '')
    || coalesce(p_body, '')
    || case when p_button is not null and p_url is not null
         then '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 4px"><tr>'
              || '<td bgcolor="#D9730D" style="background:#D9730D;border-radius:8px">'
              || '<a href="' || public.alert_html(p_url) || '" style="display:inline-block;padding:12px 24px;'
              || 'font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:bold;line-height:1.2;color:#FFFFFF;'
              || 'text-decoration:none;border-radius:8px">' || public.alert_html(p_button) || '</a></td></tr></table>'
         else '' end
    || '</td></tr>'
    -- Footer.
    || '<tr><td align="center" style="padding:18px 28px 4px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#6E7895">'
    || coalesce(p_footer || '<br>', '')
    || 'Maxx Orthopedics Sales Training</td></tr>'
    || '</table></td></tr></table></body></html>'
  from (select rtrim(public.alert_setting('portal_url'), '/') as portal) s;
$$;

-- A paragraph of HTML.
create or replace function public.email_p(p_html text)
returns text
language sql
immutable
set search_path = ''
as $$
  select '<p style="margin:0 0 14px">' || coalesce(p_html, '') || '</p>';
$$;

-- "Hi Sam," from a full name, or "Hi there,".
create or replace function public.email_greeting(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select public.email_p('Hi ' || public.alert_html(coalesce(nullif(split_part(trim(p_name), ' ', 1), ''), 'there')) || ',');
$$;

-- One course in a list: title, and "Required" or "Optional" under it (p_required null: no tag).
create or replace function public.email_course(p_title text, p_required boolean default null)
returns text
language sql
immutable
set search_path = ''
as $$
  select '<tr><td style="padding:12px 16px;background:#F2F4F7;border-left:3px solid '
    || case when p_required is false then '#9FB0C4' else '#F78E1E' end || ';border-radius:0 8px 8px 0">'
    || '<strong style="color:#112345">' || public.alert_html(p_title) || '</strong>'
    || case when p_required is null then ''
         else '<br><span style="font-size:12px;font-weight:bold;letter-spacing:.3px;color:'
              || case when p_required then '#D9730D">REQUIRED' else '#4F5B78">OPTIONAL' end || '</span>' end
    || '</td></tr><tr><td height="8" style="height:8px;line-height:8px;font-size:8px">&nbsp;</td></tr>';
$$;

-- Wraps email_course() rows.
create or replace function public.email_courses(p_rows text)
returns text
language sql
immutable
set search_path = ''
as $$
  select '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 6px">'
    || coalesce(p_rows, '') || '</table>';
$$;

-- One "Label  value" line in an admin email. p_value is HTML.
create or replace function public.email_fact(p_label text, p_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when nullif(p_value, '') is null then '' else
    '<tr><td valign="top" style="padding:6px 16px 6px 0;width:96px;font-size:13px;color:#6E7895;white-space:nowrap">'
    || public.alert_html(p_label) || '</td><td valign="top" style="padding:6px 0;font-size:14px;color:#112345">'
    || p_value || '</td></tr>' end;
$$;

-- Wraps email_fact() rows in a light box.
create or replace function public.email_facts(p_rows text)
returns text
language sql
immutable
set search_path = ''
as $$
  select '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F2F4F7"'
    || ' style="background:#F2F4F7;border-radius:8px;margin:0 0 16px"><tr><td style="padding:8px 16px">'
    || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">' || coalesce(p_rows, '')
    || '</table></td></tr></table>';
$$;

-- "Name (email)", escaped, with the email as a mailto link.
create or replace function public.email_person(p_name text, p_email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select '<strong>' || public.alert_html(coalesce(nullif(trim(p_name), ''), p_email, 'Someone')) || '</strong>'
    || case when p_email is null or p_name is null or trim(p_name) = p_email then ''
         else '<br><a href="mailto:' || public.alert_html(p_email) || '" style="color:#174A7C">'
              || public.alert_html(p_email) || '</a>' end;
$$;

-- A link into the portal (path starts with /), or null without portal_url.
create or replace function public.portal_link(p_path text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select rtrim(public.alert_setting('portal_url'), '/') || p_path;
$$;

-- Admin alerts: no greeting, a profile button, an admin footer.
create or replace function public.email_admin(p_title text, p_body text, p_user_id uuid, p_preheader text default null)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select public.email_layout(p_title, p_body, 'Open their profile', public.portal_link('/profile/' || p_user_id),
    p_preheader, 'Admin alert from the training portal.');
$$;

-- As in 024, in the new layout (kept for anything still calling it).
create or replace function public.email_page(p_name text, p_body text, p_button text default 'Open Sales Training')
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select public.email_layout(null, public.email_greeting(p_name) || p_body, p_button, public.portal_link('/courses'));
$$;

revoke all on function public.email_layout(text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.email_p(text) from public, anon, authenticated;
revoke all on function public.email_greeting(text) from public, anon, authenticated;
revoke all on function public.email_course(text, boolean) from public, anon, authenticated;
revoke all on function public.email_courses(text) from public, anon, authenticated;
revoke all on function public.email_fact(text, text) from public, anon, authenticated;
revoke all on function public.email_facts(text) from public, anon, authenticated;
revoke all on function public.email_person(text, text) from public, anon, authenticated;
revoke all on function public.portal_link(text) from public, anon, authenticated;
revoke all on function public.email_admin(text, text, uuid, text) from public, anon, authenticated;
revoke all on function public.email_page(text, text, text) from public, anon, authenticated;

-- ── New courses (as in 024) ───────────────────────────────────────────────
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
    select p.id as user_id, p.email, p.full_name, c.id as course_id, c.title, bool_or(pr.required) as required
    from pairs pr
    join public.profiles p on p.id = pr.user_id and p.archived_at is null and p.email is not null
    join public.courses c on c.id = pr.course_id and c.is_active and c.archived_at is null
    where not exists (select 1 from public.certificates ce where ce.user_id = p.id and ce.course_id = c.id)
    group by p.id, p.email, p.full_name, c.id, c.title
  ), people as (
    select email, full_name, count(*) as n, bool_or(required) as any_required,
           min(title) as first_title, (array_agg(course_id))[1] as first_id,
           string_agg(public.email_course(title, required), '' order by required desc, title) as list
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
           'html', public.email_layout(
             case when n = 1 and any_required then 'You have a new course'
                  when n = 1 then 'A new course is available'
                  else 'You have ' || n || ' new courses' end,
             public.email_greeting(full_name)
               || public.email_p(case when n = 1 then 'This course has' else 'These courses have' end
                                 || ' been added to your training:')
               || public.email_courses(list),
             case when n = 1 then 'Start the course' else 'See your courses' end,
             case when n = 1 then public.portal_link('/courses/' || first_id || '/read') else public.portal_link('/courses') end,
             case when n = 1 then first_title else n || ' courses are waiting for you.' end,
             'Need a hand? Use <strong>Get help</strong> in the portal''s account menu.')))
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

-- ── Invites (as in 025) ───────────────────────────────────────────────────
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
           'html', public.email_layout(
             'You''re invited',
             public.email_greeting(null)
               || public.email_p('You''ve been invited to <strong>Maxx Orthopedics Sales Training</strong>, '
                                 || 'where you''ll take your courses and earn your certificates.')
               || public.email_p('Create your account with <strong>' || public.alert_html(i.email)
                                 || '</strong> and choose a password.'),
             'Create your account',
             rtrim(v_url, '/') || '/login?signup=1&email=' || replace(replace(i.email, '%', '%25'), '+', '%2B'),
             'Create your account to start your training.',
             'Not expecting this? You can ignore this email.')))
    into v_emails
  from added i
  where i.accepted_at is null and i.send_emails;
  perform public.send_email_batch(v_emails);
  return null;
end;
$$;
revoke all on function public.email_invites() from public, anon, authenticated;

-- ── Reminders (as in 024) ─────────────────────────────────────────────────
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
           string_agg(public.email_course(c.title), '' order by c.title) as list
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
           'subject', 'Reminder: ' || case when n = 1 then '1 required course' else n || ' required courses' end || ' to finish',
           'html', public.email_layout(
             'Your training is waiting',
             public.email_greeting(full_name)
               || public.email_p('You still have ' || case when n = 1 then 'this required course' else n || ' required courses' end
                                 || ' to finish:')
               || public.email_courses(list),
             'Continue training',
             public.portal_link('/courses'),
             case when n = 1 then '1 required course' else n || ' required courses' end || ' left to finish.',
             'Need a hand? Use <strong>Get help</strong> in the portal''s account menu.'))),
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

-- ── Help requests (as in 024) ─────────────────────────────────────────────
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

-- ── Admin alerts: sign-up (as in 023) and out of attempts (as in 009) ────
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
    public.email_admin('New sign-up',
      public.email_facts(public.email_fact('Name', public.email_person(new.full_name, new.email)))
        || public.email_p('They start as a learner. Add them to a group or change their role if needed.'),
      new.id,
      coalesce(new.full_name, new.email) || ' created an account.')
  );
  return new;
end;
$$;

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

revoke all on function public.alert_new_signup() from public, anon, authenticated;
revoke all on function public.alert_attempts_exhausted() from public, anon, authenticated;

commit;

notify pgrst, 'reload schema';
