-- 025 · Choosing not to email, and staying under the daily email limit
--
-- Resend's free plan sends at most 100 emails a day; anything over that is refused. So:
--
-- 1. Any change that would email people can be saved WITHOUT emailing: write send_emails = false
--    with it. Works on giving courses (course_assignments insert, or optional → required),
--    adding people to groups (group_members insert), and switching a course on or making it
--    required for everyone (courses update). The flag only affects that one change: a trigger
--    turns it back to true before the row is saved.
--    Invites keep it (invites.send_emails): an invite saved with false is never emailed, so
--    admins can load a list and send the link themselves.
--
-- 2. email_sends counts the emails sent each day (UTC), and email_preview() tells the app how
--    many people a change would email, how many emails went out today and the daily limit. The
--    app warns before a change that would go over it and offers to save without emailing.
--    The limit is daily_email_limit in Vault (default 100). On a paid Resend plan set it to none:
--      select vault.create_secret('none', 'daily_email_limit');
--
-- Requires 024. Undo: supabase/migrations/025_email_choice.undo.sql

begin;

-- ── The flag ──────────────────────────────────────────────────────────────
alter table public.course_assignments add column if not exists send_emails boolean not null default true;
alter table public.group_members add column if not exists send_emails boolean not null default true;
alter table public.courses add column if not exists send_emails boolean not null default true;
alter table public.invites add column if not exists send_emails boolean not null default true;

comment on column public.course_assignments.send_emails is 'Write false to save this change without emailing anyone. Always reads true.';
comment on column public.group_members.send_emails is 'Write false to save this change without emailing anyone. Always reads true.';
comment on column public.courses.send_emails is 'Write false to save this change without emailing anyone. Always reads true.';
comment on column public.invites.send_emails is 'False: the invite was saved without emailing it.';

-- Before the row is saved: remember "don't email" for the rest of this change, and keep the
-- column true so the next change emails as normal.
create or replace function public.take_send_emails()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not new.send_emails then
    perform set_config('app.send_emails', 'off', true);
    new.send_emails := true;
  end if;
  return new;
end;
$$;

drop trigger if exists take_send_emails on public.course_assignments;
create trigger take_send_emails before insert or update on public.course_assignments
  for each row execute function public.take_send_emails();
drop trigger if exists take_send_emails on public.group_members;
create trigger take_send_emails before insert on public.group_members
  for each row execute function public.take_send_emails();
drop trigger if exists take_send_emails on public.courses;
create trigger take_send_emails before update on public.courses
  for each row execute function public.take_send_emails();

-- True when the current change asked not to email. Clears it, so it covers one change only.
create or replace function public.emails_skipped()
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_skip boolean := coalesce(current_setting('app.send_emails', true), '') = 'off';
begin
  perform set_config('app.send_emails', '', true);
  return v_skip;
end;
$$;
revoke all on function public.emails_skipped() from public, anon, authenticated;

-- ── Daily count ───────────────────────────────────────────────────────────
create table if not exists public.email_sends (
  sent_on date primary key,
  emails int not null default 0
);
alter table public.email_sends enable row level security;
drop policy if exists "email_sends_select_admin" on public.email_sends;
create policy "email_sends_select_admin" on public.email_sends for select to authenticated
  using (public.is_admin());
-- No write policies: only send_email_batch() writes it.

-- As in 024, plus counting what was sent today.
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
  insert into public.email_sends (sent_on, emails) values ((now() at time zone 'utc')::date, v_count)
  on conflict (sent_on) do update set emails = public.email_sends.emails + excluded.emails;
exception when others then
  raise warning 'Emails not sent: %', sqlerrm;
end;
$$;
revoke all on function public.send_email_batch(jsonb) from public, anon, authenticated;

-- ── Email triggers: as in 024, but a change saved with send_emails = false sends nothing ──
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
  if public.emails_skipped() then
    return null;
  end if;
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
  if public.emails_skipped() then
    return null;
  end if;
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

create or replace function public.email_on_group_join()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pairs jsonb;
begin
  if public.emails_skipped() then
    return null;
  end if;
  select jsonb_agg(jsonb_build_object('user_id', t.user_id, 'course_id', t.course_id, 'required', t.required))
    into v_pairs
  from (
    select j.user_id, ca.course_id, bool_or(ca.required) as required,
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

create or replace function public.email_on_course_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pairs jsonb;
begin
  if public.emails_skipped() or new.archived_at is not null or not new.is_active then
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

-- Invites saved with send_emails = false aren't emailed.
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

revoke all on function public.take_send_emails() from public, anon, authenticated;
revoke all on function public.email_on_assignment_insert() from public, anon, authenticated;
revoke all on function public.email_on_assignment_required() from public, anon, authenticated;
revoke all on function public.email_on_group_join() from public, anon, authenticated;
revoke all on function public.email_on_course_change() from public, anon, authenticated;
revoke all on function public.email_invites() from public, anon, authenticated;

-- ── Preview ───────────────────────────────────────────────────────────────
-- How many people a change would email, for the app to warn before it goes over the day's
-- limit. Admins only. Returns { people, sent_today, daily_limit } (daily_limit null = none).
--   Giving courses, or adding people to groups:
--     p_course_ids: the courses; p_user_ids / p_group_ids: who gets them;
--     p_everyone: every active person (a course made required for everyone);
--     p_required: whether they get them as required (an optional one becoming required: true).
--   Switching a course on (p_switch_on): everyone it's given to.
-- Courses that are switched off or archived, finished courses, and courses people can already
-- open aren't counted, as in the emails themselves. Nothing is counted while course_emails is off.
create or replace function public.email_preview(
  p_course_ids uuid[] default '{}',
  p_user_ids uuid[] default '{}',
  p_group_ids uuid[] default '{}',
  p_everyone boolean default false,
  p_required boolean default true,
  p_switch_on boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_people int := 0;
  v_limit text := lower(coalesce(public.alert_setting('daily_email_limit'), '100'));
begin
  if not (public.is_admin() and public.is_active_user()) then
    raise exception 'Only admins can preview emails';
  end if;

  if lower(coalesce(public.alert_setting('course_emails'), 'on')) <> 'off' then
    if p_switch_on then
      select count(distinct p.id) into v_people
      from unnest(p_course_ids) cid
      join public.courses c on c.id = cid and c.archived_at is null
      join public.profiles p on p.archived_at is null and p.email is not null
      where (
          exists (select 1 from public.course_assignments a
                  where a.course_id = c.id
                    and (a.user_id = p.id or a.group_id in (select gm.group_id from public.group_members gm where gm.user_id = p.id)))
          or (c.audience = 'everyone' and c.everyone_required)
        )
        and not exists (select 1 from public.certificates ce where ce.user_id = p.id and ce.course_id = c.id);
    else
      select count(distinct p.id) into v_people
      from unnest(p_course_ids) cid
      join public.courses c on c.id = cid and c.is_active and c.archived_at is null
      join public.profiles p on p.archived_at is null and p.email is not null
      where (
          p.id = any(p_user_ids)
          or p.id in (select gm.user_id from public.group_members gm where gm.group_id = any(p_group_ids))
          or p_everyone
        )
        and not exists (select 1 from public.certificates ce where ce.user_id = p.id and ce.course_id = c.id)
        and not public.had_course(p.id, c.id, '{}', p_required);
    end if;
  end if;

  return jsonb_build_object(
    'people', v_people,
    'sent_today', coalesce((select emails from public.email_sends where sent_on = (now() at time zone 'utc')::date), 0),
    'daily_limit', case when v_limit ~ '^[0-9]+$' and v_limit <> '0' then v_limit::int end
  );
end;
$$;
revoke all on function public.email_preview(uuid[], uuid[], uuid[], boolean, boolean, boolean) from public, anon;
grant execute on function public.email_preview(uuid[], uuid[], uuid[], boolean, boolean, boolean) to authenticated;

grant select on public.email_sends to authenticated;

commit;

notify pgrst, 'reload schema';
