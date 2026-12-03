-- Undo 023 · Sign-up no longer claims WordPress progress (handle_new_user as in 012), the
-- sign-up alert has no switch (as in 009), and the waiting progress is dropped.
-- Training records already made from WordPress progress are kept: they're ordinary records.
-- Remove the signup_alerts Vault secret by hand if you added one.

begin;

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
  return new;
end;
$$;

create or replace function public.alert_new_signup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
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

drop function if exists public.claim_legacy_progress_existing();
drop function if exists public.claim_legacy_progress(uuid);
drop table if exists public.legacy_progress;

notify pgrst, 'reload schema';

commit;
