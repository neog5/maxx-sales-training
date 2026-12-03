-- 023 · WordPress progress carries over, and sign-up alerts can be switched off
--
-- WordPress progress: scripts/wp-import/load-progress.mjs loads each person's finished
-- WordPress (LearnDash) courses into legacy_progress, keyed by email. Nothing is emailed and
-- no account is made. When that email signs up, handle_new_user() turns the rows into real
-- training records with the WordPress date:
--   · reading-only course: a finished reading session and its certificate
--   · course with an assessment: a finished reading session and a passed attempt with the
--     WordPress score, which issues the certificate (dated when the attempt was submitted)
-- People who already have an account are caught up with claim_legacy_progress_existing(),
-- which the loader calls. A row whose course isn't in this app (yet) stays waiting; claiming
-- again later picks it up. A failure never blocks the sign-up.
--
-- Sign-up alerts: put signup_alerts = off in Vault to stop the "New sign-up" email to admins
-- (for invite day); delete it or set it to on to restart. Invites and "Out of attempts"
-- emails are not affected.
--   select vault.create_secret('off', 'signup_alerts');
--
-- Requires 008, 009, 012. Undo: supabase/migrations/023_wordpress_progress.undo.sql

begin;

-- ── Progress waiting to be claimed ────────────────────────────────────────
create table if not exists public.legacy_progress (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email = lower(trim(email)) and email like '%_@_%'),
  full_name text,
  wp_user_id bigint,
  wp_course_id int not null,
  course_code text,                 -- null when the WordPress course isn't in this app
  completed_at timestamptz not null,
  score int check (score between 0 and 100),
  imported_at timestamptz not null default now(),
  claimed_at timestamptz,
  claimed_by uuid references public.profiles(id) on delete set null,
  result text,                      -- what claiming did, or why it couldn't
  unique (email, wp_course_id)
);
create index if not exists legacy_progress_unclaimed_idx on public.legacy_progress (email) where claimed_at is null;

alter table public.legacy_progress enable row level security;
drop policy if exists "legacy_progress_select_admin" on public.legacy_progress;
create policy "legacy_progress_select_admin" on public.legacy_progress for select to authenticated
  using (public.is_admin());
drop policy if exists "active_users_only" on public.legacy_progress;
create policy "active_users_only" on public.legacy_progress as restrictive for all to authenticated
  using ((select public.is_active_user())) with check ((select public.is_active_user()));
-- No write policies: only the loader (service role) and the functions below write it.

-- Turns one person's waiting rows into training records. Returns how many became records.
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

-- Catches up everyone who already has an account. Returns how many rows became records.
create or replace function public.claim_legacy_progress_existing()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_total int := 0;
begin
  for v_user in
    select distinct p.id from public.profiles p
    join public.legacy_progress lp on lp.email = lower(trim(p.email)) and lp.claimed_at is null
  loop
    v_total := v_total + public.claim_legacy_progress(v_user);
  end loop;
  return v_total;
end;
$$;
revoke all on function public.claim_legacy_progress_existing() from public, anon, authenticated;
grant execute on function public.claim_legacy_progress_existing() to service_role;

-- As in 012, plus: claims the person's WordPress progress.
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

  if v_invite.id is not null then
    update public.invites set accepted_at = now(), accepted_by = new.id where id = v_invite.id;
    if v_invite.group_id is not null then
      insert into public.group_members (group_id, user_id, added_by)
      values (v_invite.group_id, new.id, v_invite.invited_by)
      on conflict do nothing;
    end if;
  end if;

  begin
    perform public.claim_legacy_progress(new.id);
  exception when others then
    raise warning 'WordPress progress not claimed: %', sqlerrm;
  end;
  return new;
end;
$$;

-- ── Sign-up alert switch ──────────────────────────────────────────────────
-- As in 009, but does nothing while signup_alerts is off in Vault.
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

notify pgrst, 'reload schema';

commit;
