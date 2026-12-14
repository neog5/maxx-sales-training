-- 029 · Automatic reminders every 3 weeks
--
-- Every weekday at 14:00 UTC (9am Eastern, 10am in summer) a pg_cron job emails everyone with
-- unfinished required courses who hasn't had a reminder for 3 weeks. A new learner's first one
-- comes 3 weeks after they sign up. An admin's Remind counts too: it restarts that person's 3 weeks.
--
-- It stays under the daily email limit: at most 50 a day (auto_reminders_per_day), and never more
-- than today's limit leaves (daily_email_limit, migration 025), so course emails and invites still
-- have room. Whoever doesn't fit goes on the next run, longest waiting first.
--
-- Off until switched on in Vault, so dev and prod don't both use the same Resend quota:
--   select vault.create_secret('on', 'auto_reminders');
-- Optional Vault settings: reminder_days (default 21), auto_reminders_per_day (default 50).
--
-- Also: send_training_reminders() (Remind) works as in 028, now through the same sender.
--
-- Requires 024, 025, 026. Undo: supabase/migrations/029_auto_reminders.undo.sql

begin;

create extension if not exists pg_cron;

-- ── Required courses, for everyone ────────────────────────────────────────
-- What required_courses() (019) lists, without the "who's asking" check, for the scheduled job,
-- which runs with nobody signed in. Not callable from the app.
create or replace function public.required_course_pairs()
returns table (user_id uuid, course_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct pairs.user_id, pairs.course_id
  from (
    select ca.user_id, ca.course_id from public.course_assignments ca where ca.user_id is not null and ca.required
    union all
    select gm.user_id, ca.course_id
    from public.course_assignments ca
    join public.group_members gm on gm.group_id = ca.group_id
    where ca.required
    union all
    select everyone.id, required_course.id
    from public.courses required_course
    cross join public.profiles everyone
    where required_course.audience = 'everyone' and required_course.everyone_required
  ) pairs
  join public.courses c on c.id = pairs.course_id
  join public.profiles p on p.id = pairs.user_id
  where c.is_active and c.archived_at is null
    and p.archived_at is null;
$$;
revoke all on function public.required_course_pairs() from public, anon, authenticated;

-- As in 019, through required_course_pairs().
create or replace function public.required_courses()
returns table (user_id uuid, course_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select rc.user_id, rc.course_id
  from public.required_course_pairs() rc
  where public.can_view_reports() or (rc.user_id = (select auth.uid()) and public.is_active_user());
$$;

-- ── Emails left today ─────────────────────────────────────────────────────
-- daily_email_limit minus today's emails; null when there's no limit.
create or replace function public.emails_left_today()
returns int
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit text := lower(coalesce(public.alert_setting('daily_email_limit'), '100'));
begin
  if not (v_limit ~ '^[0-9]+$' and v_limit <> '0') then
    return null;
  end if;
  return greatest(0, v_limit::int
    - coalesce((select emails from public.email_sends where sent_on = (now() at time zone 'utc')::date), 0));
end;
$$;
revoke all on function public.emails_left_today() from public, anon, authenticated;

-- ── The sender ────────────────────────────────────────────────────────────
-- Emails each person their unfinished required courses, skipping anyone reminded in the last
-- 20 hours, at most p_max people (null = no cap), longest since their last reminder first.
-- Logs each email in training_reminders with p_sent_by (null = automatic).
-- Returns {sent, recent, held, done}.
create or replace function public.send_reminders(p_user_ids uuid[], p_sent_by uuid, p_max int)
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
  v_held int := 0;
begin
  select count(distinct u) into v_total from unnest(p_user_ids) u;

  create temporary table reminder_due on commit drop as
    select p.id as user_id, p.email, p.full_name, count(*)::int as n,
           string_agg(public.email_course(c.title), '' order by c.title) as list
    from public.required_course_pairs() rc
    join public.profiles p on p.id = rc.user_id and p.email is not null
    join public.courses c on c.id = rc.course_id
    where rc.user_id = any(p_user_ids)
      and not exists (select 1 from public.certificates ce where ce.user_id = rc.user_id and ce.course_id = rc.course_id)
    group by p.id, p.email, p.full_name;

  select count(*) into v_recent from reminder_due d
  where exists (select 1 from public.training_reminders r where r.user_id = d.user_id and r.sent_at > now() - interval '20 hours');
  delete from reminder_due d
  where exists (select 1 from public.training_reminders r where r.user_id = d.user_id and r.sent_at > now() - interval '20 hours');

  if p_max is not null then
    with ranked as (
      select d.user_id, row_number() over (
               order by (select max(r.sent_at) from public.training_reminders r where r.user_id = d.user_id) asc nulls first,
                        d.user_id) as pos
      from reminder_due d
    )
    delete from reminder_due d using ranked k
    where k.user_id = d.user_id and k.pos > greatest(p_max, 0);
    get diagnostics v_held = row_count;
  end if;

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
  select user_id, p_sent_by, n from reminder_due;

  perform public.send_email_batch(v_emails);
  drop table reminder_due;
  return jsonb_build_object('sent', v_sent, 'recent', v_recent, 'held', v_held,
                            'done', v_total - v_sent - v_recent - v_held);
end;
$$;
revoke all on function public.send_reminders(uuid[], uuid, int) from public, anon, authenticated;

-- ── Remind (admins) ───────────────────────────────────────────────────────
-- As in 028: admins only, at most 1000 people, no more than today's limit leaves.
create or replace function public.send_training_reminders(p_user_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (public.is_admin() and public.is_active_user()) then
    raise exception 'Only admins can send reminders';
  end if;
  if coalesce(array_length(p_user_ids, 1), 0) > 1000 then
    raise exception 'Too many people at once (1000 at most)';
  end if;
  return public.send_reminders(p_user_ids, (select auth.uid()), public.emails_left_today());
end;
$$;
revoke all on function public.send_training_reminders(uuid[]) from public, anon;
grant execute on function public.send_training_reminders(uuid[]) to authenticated;

-- ── Automatic reminders ───────────────────────────────────────────────────
-- Everyone with unfinished required courses whose last reminder (or sign-up, if never reminded)
-- was reminder_days or more ago. p_only limits it to those people (for tests).
create or replace function public.send_scheduled_reminders(p_only uuid[] default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_days text := coalesce(public.alert_setting('reminder_days'), '21');
  v_per_day text := coalesce(public.alert_setting('auto_reminders_per_day'), '50');
  v_left int := public.emails_left_today();
  v_max int;
  v_due uuid[];
begin
  if lower(coalesce(public.alert_setting('auto_reminders'), 'off')) <> 'on' then
    return jsonb_build_object('off', true);
  end if;
  if v_days !~ '^[0-9]+$' then v_days := '21'; end if;
  if v_per_day !~ '^[0-9]+$' then v_per_day := '50'; end if;
  v_max := least(v_per_day::int, coalesce(v_left, v_per_day::int));

  select array_agg(p.id) into v_due
  from public.profiles p
  where p.archived_at is null and p.email is not null
    and (p_only is null or p.id = any(p_only))
    and greatest(p.created_at,
                 coalesce((select max(r.sent_at) from public.training_reminders r where r.user_id = p.id), p.created_at))
        <= now() - make_interval(days => v_days::int)
    and exists (
      select 1 from public.required_course_pairs() rc
      where rc.user_id = p.id
        and not exists (select 1 from public.certificates ce where ce.user_id = p.id and ce.course_id = rc.course_id)
    );

  if v_due is null then
    return jsonb_build_object('sent', 0, 'recent', 0, 'held', 0, 'done', 0);
  end if;
  return public.send_reminders(v_due, null, v_max);
end;
$$;
revoke all on function public.send_scheduled_reminders(uuid[]) from public, anon, authenticated;

-- Weekdays, 14:00 UTC. Rescheduling with the same name replaces it.
select cron.schedule('training-reminders', '0 14 * * 1-5', 'select public.send_scheduled_reminders()');

commit;

notify pgrst, 'reload schema';
