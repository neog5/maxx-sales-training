-- Undo 024 · No course emails, reminders or help requests; invites and other emails are sent
-- one by one again (send_email as in 012, email_invite as in 020); sign-up as in 023.
-- The help_requests and training_reminders tables are dropped with what they hold.
-- Remove the course_emails, support_email and reply_to_email Vault secrets by hand if you added them.

begin;

drop trigger if exists email_on_assignment_insert on public.course_assignments;
drop trigger if exists email_on_assignment_required on public.course_assignments;
drop trigger if exists email_on_group_join on public.group_members;
drop trigger if exists email_on_course_change on public.courses;
drop trigger if exists email_invites on public.invites;

drop function if exists public.email_on_assignment_insert();
drop function if exists public.email_on_assignment_required();
drop function if exists public.email_on_group_join();
drop function if exists public.email_on_course_change();
drop function if exists public.email_invites();
drop function if exists public.email_new_courses(jsonb);
drop function if exists public.had_course(uuid, uuid, uuid[], boolean);
drop function if exists public.send_training_reminders(uuid[]);
drop table if exists public.training_reminders;
drop table if exists public.help_requests;
drop function if exists public.check_help_request();
drop function if exists public.email_help_request();

create or replace function public.send_email(p_to jsonb, p_subject text, p_html text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  api_key text := public.alert_setting('resend_api_key');
begin
  if api_key is null or p_to is null or jsonb_array_length(p_to) = 0 then
    return;
  end if;

  perform net.http_post(
    url := 'https://api.resend.com/emails',
    headers := jsonb_build_object('Authorization', 'Bearer ' || api_key, 'Content-Type', 'application/json'),
    body := jsonb_build_object(
      'from', coalesce(public.alert_setting('alert_from_email'), 'Maxx Training <onboarding@resend.dev>'),
      'to', p_to,
      'subject', coalesce(public.alert_setting('alert_subject_prefix'), '') || p_subject,
      'html', p_html
    )
  );
exception when others then
  raise warning 'Email not sent: %', sqlerrm;
end;
$$;
revoke all on function public.send_email(jsonb, text, text) from public, anon, authenticated;

drop function if exists public.send_email_batch(jsonb);
drop function if exists public.email_page(text, text, text);

create or replace function public.email_invite()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text := public.alert_setting('portal_url');
  v_link text;
begin
  if v_url is null or new.accepted_at is not null then
    return new;
  end if;
  v_link := rtrim(v_url, '/') || '/login?signup=1&email='
    || replace(replace(new.email, '%', '%25'), '+', '%2B');
  perform public.send_email(
    jsonb_build_array(new.email),
    'You''re invited to Maxx Orthopedics Sales Training',
    '<p>You have been invited to the Maxx Orthopedics sales training portal.</p>'
      || '<p><a href="' || public.alert_html(v_link) || '">Create your account</a> with this email address ('
      || public.alert_html(new.email) || ') and choose a password.</p>'
  );
  return new;
end;
$$;
revoke all on function public.email_invite() from public, anon, authenticated;
create trigger email_invite after insert on public.invites
  for each row execute function public.email_invite();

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

commit;

notify pgrst, 'reload schema';
