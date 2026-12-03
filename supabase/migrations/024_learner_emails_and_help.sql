-- 024 · Emails to learners, reminders, and help requests
--
-- 1. Course emails. A person is emailed when a course becomes theirs:
--      · a course is given to them, or to a group they're in (required or optional);
--      · they join a group that has courses (an admin adds them, or they sign up from a group invite);
--      · an optional course becomes required for them;
--      · a course they're given is switched on, or a course becomes required for everyone.
--    Nobody is emailed for a course they already had (through another group, directly, or open to
--    everyone), already finished (has the certificate), or that is switched off or archived.
--    Each person gets one email per change, listing every new course. Put course_emails = off in
--    Vault to stop them (e.g. while setting up groups before launch):
--      select vault.create_secret('off', 'course_emails');
--
-- 2. Reminders. send_training_reminders(user ids) emails each person the required courses they
--    haven't finished. Admins only. Nobody is reminded twice within 20 hours. Logged in
--    training_reminders.
--
-- 3. Help requests. Anyone signed in can send a message from the account menu:
--      · problem  → support_email in Vault (comma-separated), or every super admin if it's empty
--      · question → every admin
--      · attempts → every admin (asking for more attempts on a course they're locked out of)
--    Replies go straight to the person (reply-to is their email). Limited to 5 an hour per person,
--    and one attempts request per course a day. Kept in help_requests.
--
-- 4. Every email now goes through Resend's batch endpoint (up to 100 emails per request), so
--    inviting 50 people or adding a group of 50 is one request, not 50. Resend allows 10
--    requests a second per team; one-by-one sends could be refused above that.
--
-- Optional Vault setting: reply_to_email, where replies to course emails and reminders go
-- (e.g. a training manager's inbox). Without it they go to the sender address.
--
-- Requires 007, 009, 012, 015, 019, 020, 023. Undo: supabase/migrations/024_learner_emails_and_help.undo.sql

begin;

-- ── Sending ───────────────────────────────────────────────────────────────
-- Sends a list of emails, each {to: [..], subject, html, reply_to?}, 100 per request. Adds the
-- sender and the subject prefix. Never raises: a failed send must not undo the change behind it.
create or replace function public.send_email_batch(p_emails jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := public.alert_setting('resend_api_key');
  v_from text := coalesce(public.alert_setting('alert_from_email'), 'Maxx Training <onboarding@resend.dev>');
  v_prefix text := coalesce(public.alert_setting('alert_subject_prefix'), '');
  v_count int := coalesce(jsonb_array_length(p_emails), 0);
  v_chunk jsonb;
  v_start int := 0;
begin
  if v_key is null or v_count = 0 then
    return;
  end if;
  while v_start < v_count loop
    select jsonb_agg(
             jsonb_strip_nulls(e || jsonb_build_object('from', v_from, 'subject', v_prefix || (e->>'subject')))
             order by i)
      into v_chunk
      from jsonb_array_elements(p_emails) with ordinality as t(e, i)
      where i > v_start and i <= v_start + 100;
    perform net.http_post(
      url := 'https://api.resend.com/emails/batch',
      headers := jsonb_build_object('Authorization', 'Bearer ' || v_key, 'Content-Type', 'application/json'),
      body := v_chunk
    );
    v_start := v_start + 100;
  end loop;
exception when others then
  raise warning 'Emails not sent: %', sqlerrm;
end;
$$;
revoke all on function public.send_email_batch(jsonb) from public, anon, authenticated;

-- One email, through the batch sender. Keeps the old signature for 009–023's callers.
create or replace function public.send_email(p_to jsonb, p_subject text, p_html text)
returns void
language sql
security definer
set search_path = ''
as $$
  select public.send_email_batch(
    case when p_to is null or jsonb_array_length(p_to) = 0 then null
    else jsonb_build_array(jsonb_build_object('to', p_to, 'subject', p_subject, 'html', p_html)) end
  );
$$;
revoke all on function public.send_email(jsonb, text, text) from public, anon, authenticated;

-- The body of a learner email: greeting, message, a button to the portal.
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

-- ── Course emails ─────────────────────────────────────────────────────────
-- True when the person could already open the course before this change: through an assignment
-- not in p_new (the rows this change added or altered), or because it's open to everyone.
-- With p_required, only a REQUIRED existing route counts (an optional course becoming required
-- is news).
create or replace function public.had_course(p_user_id uuid, p_course_id uuid, p_new uuid[], p_required boolean)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
      select 1 from public.course_assignments ca
      where ca.course_id = p_course_id
        and not (ca.id = any(coalesce(p_new, '{}')))
        and (ca.required or not p_required)
        and (ca.user_id = p_user_id
          or ca.group_id in (select gm.group_id from public.group_members gm where gm.user_id = p_user_id))
    )
    or exists (
      select 1 from public.courses c
      where c.id = p_course_id and c.audience = 'everyone' and (c.everyone_required or not p_required)
    );
$$;
revoke all on function public.had_course(uuid, uuid, uuid[], boolean) from public, anon, authenticated;

-- Emails each person their new courses. p_pairs: [{user_id, course_id, required}]. Skips people
-- who are archived or have no email, courses that are off or archived, and finished courses.
-- Returns how many emails were queued.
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

-- Courses given to people or groups.
create or replace function public.email_on_assignment_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new uuid[];
  v_pairs jsonb;
begin
  select array_agg(id) into v_new from added;
  select jsonb_agg(jsonb_build_object('user_id', t.user_id, 'course_id', t.course_id, 'required', t.required))
    into v_pairs
  from (
    select distinct coalesce(a.user_id, gm.user_id) as user_id, a.course_id, a.required
    from added a
    left join public.group_members gm on gm.group_id = a.group_id
    where coalesce(a.user_id, gm.user_id) is not null
  ) t
  where not public.had_course(t.user_id, t.course_id, v_new, t.required);
  perform public.email_new_courses(v_pairs);
  return null;
end;
$$;

drop trigger if exists email_on_assignment_insert on public.course_assignments;
create trigger email_on_assignment_insert after insert on public.course_assignments
  referencing new table as added
  for each statement execute function public.email_on_assignment_insert();

-- An optional course made required.
create or replace function public.email_on_assignment_required()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new uuid[];
  v_pairs jsonb;
begin
  select array_agg(n.id) into v_new
  from changed n join previous o on o.id = n.id
  where n.required and not o.required;
  if v_new is null then
    return null;
  end if;
  select jsonb_agg(jsonb_build_object('user_id', t.user_id, 'course_id', t.course_id, 'required', true))
    into v_pairs
  from (
    select distinct coalesce(a.user_id, gm.user_id) as user_id, a.course_id
    from public.course_assignments a
    left join public.group_members gm on gm.group_id = a.group_id
    where a.id = any(v_new) and coalesce(a.user_id, gm.user_id) is not null
  ) t
  where not public.had_course(t.user_id, t.course_id, v_new, true);
  perform public.email_new_courses(v_pairs);
  return null;
end;
$$;

drop trigger if exists email_on_assignment_required on public.course_assignments;
create trigger email_on_assignment_required after update on public.course_assignments
  referencing new table as changed old table as previous
  for each statement execute function public.email_on_assignment_required();

-- People added to groups: every course given to those groups.
create or replace function public.email_on_group_join()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pairs jsonb;
begin
  select jsonb_agg(jsonb_build_object('user_id', t.user_id, 'course_id', t.course_id, 'required', t.required))
    into v_pairs
  from (
    select j.user_id, ca.course_id, bool_or(ca.required) as required,
           -- Everything reaching them through the groups they just joined is new to them.
           (select array_agg(x.id) from public.course_assignments x
            where x.group_id in (select j2.group_id from joined j2 where j2.user_id = j.user_id)) as new_ids
    from joined j
    join public.course_assignments ca on ca.group_id = j.group_id
    group by j.user_id, ca.course_id
  ) t
  where not public.had_course(t.user_id, t.course_id, t.new_ids, t.required);
  perform public.email_new_courses(v_pairs);
  return null;
end;
$$;

drop trigger if exists email_on_group_join on public.group_members;
create trigger email_on_group_join after insert on public.group_members
  referencing new table as joined
  for each statement execute function public.email_on_group_join();

-- A course switched on (everyone it's given to), or made required for everyone (every active person).
create or replace function public.email_on_course_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pairs jsonb;
begin
  if new.archived_at is not null or not new.is_active then
    return null;
  end if;

  if not old.is_active then
    select jsonb_agg(jsonb_build_object('user_id', t.user_id, 'course_id', new.id, 'required', t.required))
      into v_pairs
    from (
      select coalesce(a.user_id, gm.user_id) as user_id, bool_or(a.required) as required
      from public.course_assignments a
      left join public.group_members gm on gm.group_id = a.group_id
      where a.course_id = new.id and coalesce(a.user_id, gm.user_id) is not null
      group by 1
      union
      select p.id, true from public.profiles p
      where new.audience = 'everyone' and new.everyone_required
    ) t;
  elsif new.audience = 'everyone' and new.everyone_required
        and not (old.audience = 'everyone' and old.everyone_required) then
    select jsonb_agg(jsonb_build_object('user_id', p.id, 'course_id', new.id, 'required', true))
      into v_pairs
    from public.profiles p
    where not exists (
      select 1 from public.course_assignments ca
      where ca.course_id = new.id and ca.required
        and (ca.user_id = p.id or ca.group_id in (select gm.group_id from public.group_members gm where gm.user_id = p.id))
    );
  end if;

  perform public.email_new_courses(v_pairs);
  return null;
end;
$$;

drop trigger if exists email_on_course_change on public.courses;
create trigger email_on_course_change after update of is_active, audience, everyone_required on public.courses
  for each row execute function public.email_on_course_change();

revoke all on function public.email_on_assignment_insert() from public, anon, authenticated;
revoke all on function public.email_on_assignment_required() from public, anon, authenticated;
revoke all on function public.email_on_group_join() from public, anon, authenticated;
revoke all on function public.email_on_course_change() from public, anon, authenticated;

-- ── Invites, in one batch ─────────────────────────────────────────────────
-- As in 020 (same email), but one statement's invites go out in one request.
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
  where i.accepted_at is null;
  perform public.send_email_batch(v_emails);
  return null;
end;
$$;
revoke all on function public.email_invites() from public, anon, authenticated;

drop trigger if exists email_invite on public.invites;
drop function if exists public.email_invite();
drop trigger if exists email_invites on public.invites;
create trigger email_invites after insert on public.invites
  referencing new table as added
  for each statement execute function public.email_invites();

-- ── Sign-up: old progress first, then groups ──────────────────────────────
-- As in 023, but WordPress progress is claimed before the invite's group is joined, so the
-- "new courses" email leaves out courses they already finished on WordPress.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invite public.invites%rowtype;
begin
  select * into v_invite from public.invites where email = lower(trim(new.email));
  -- session_user is the role that connected: Supabase Auth for real sign-ups, postgres for
  -- the SQL Editor, imports and tests. Anything that isn't postgres needs an invite.
  if v_invite.id is null and session_user <> 'postgres' then
    raise exception 'This email address has not been invited to the training portal';
  end if;

  insert into public.profiles (id, full_name, role, email)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', new.email), 'learner', new.email);

  begin
    perform public.claim_legacy_progress(new.id);
  exception when others then
    raise warning 'WordPress progress not claimed: %', sqlerrm;
  end;

  if v_invite.id is not null then
    update public.invites set accepted_at = now(), accepted_by = new.id where id = v_invite.id;
    if v_invite.group_id is not null then
      insert into public.group_members (group_id, user_id, added_by)
      values (v_invite.group_id, new.id, v_invite.invited_by)
      on conflict do nothing;
    end if;
  end if;
  return new;
end;
$$;

-- ── Reminders ─────────────────────────────────────────────────────────────
create table if not exists public.training_reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  sent_by uuid references public.profiles(id) on delete set null,
  sent_at timestamptz not null default now(),
  course_count int not null
);
create index if not exists training_reminders_user_idx on public.training_reminders (user_id, sent_at desc);

alter table public.training_reminders enable row level security;
drop policy if exists "training_reminders_select_admin" on public.training_reminders;
create policy "training_reminders_select_admin" on public.training_reminders for select to authenticated
  using (public.is_admin());
drop policy if exists "active_users_only" on public.training_reminders;
create policy "active_users_only" on public.training_reminders as restrictive for all to authenticated
  using ((select public.is_active_user())) with check ((select public.is_active_user()));
-- No write policies: only send_training_reminders() writes it.

-- Emails each person their unfinished required courses. Returns
-- {sent, recent (reminded in the last 20 hours), done (nothing to remind)}.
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

-- ── Help requests ─────────────────────────────────────────────────────────
create table if not exists public.help_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  kind text not null check (kind in ('problem', 'question', 'attempts')),
  message text not null default '' check (length(message) <= 4000),
  page text check (length(page) <= 500),
  course_id uuid references public.courses(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint help_requests_message_needed check (kind = 'attempts' or length(trim(message)) > 0),
  constraint help_requests_course_needed check (kind <> 'attempts' or course_id is not null)
);
create index if not exists help_requests_user_idx on public.help_requests (user_id, created_at desc);

alter table public.help_requests enable row level security;
drop policy if exists "help_requests_select_own_or_admin" on public.help_requests;
create policy "help_requests_select_own_or_admin" on public.help_requests for select to authenticated
  using (user_id = (select auth.uid()) or public.is_admin());
drop policy if exists "help_requests_insert_own" on public.help_requests;
create policy "help_requests_insert_own" on public.help_requests for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists "active_users_only" on public.help_requests;
create policy "active_users_only" on public.help_requests as restrictive for all to authenticated
  using ((select public.is_active_user())) with check ((select public.is_active_user()));
-- No update or delete: a sent message stays as it was.

-- Before a request is saved: who sent it, and the limits.
create or replace function public.check_help_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null then
    new.user_id := (select auth.uid());
  end if;
  new.created_at := now();
  if (select count(*) from public.help_requests h
      where h.user_id = new.user_id and h.created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many messages. Try again in an hour.';
  end if;
  if new.kind = 'attempts' then
    if public.attempts_remaining(new.user_id, new.course_id) is distinct from 0 then
      raise exception 'You still have attempts left on this course';
    end if;
    if exists (select 1 from public.help_requests h
               where h.user_id = new.user_id and h.kind = 'attempts' and h.course_id = new.course_id
                 and h.created_at > now() - interval '1 day') then
      raise exception 'Already asked today';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists check_help_request on public.help_requests;
create trigger check_help_request before insert on public.help_requests
  for each row execute function public.check_help_request();

-- After: email it, with reply-to set to the person.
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

drop trigger if exists email_help_request on public.help_requests;
create trigger email_help_request after insert on public.help_requests
  for each row execute function public.email_help_request();

revoke all on function public.check_help_request() from public, anon, authenticated;
revoke all on function public.email_help_request() from public, anon, authenticated;
revoke all on function public.email_invites() from public, anon, authenticated;

grant select on public.training_reminders to authenticated;
grant select, insert on public.help_requests to authenticated;

commit;

notify pgrst, 'reload schema';
