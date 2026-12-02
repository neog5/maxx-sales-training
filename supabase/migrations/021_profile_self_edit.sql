-- 021 · People can no longer edit their own profile row.
--
-- profiles_update_own let anyone change every column of their own row except role and
-- archived_at (which a trigger guards), including full_name, which is copied onto a
-- certificate when it is issued. The app never used it: names, emails and regions are only
-- changed by admins. Admin changes to those columns are now written to the audit log as
-- profile.update.

begin;

drop policy if exists "profiles_update_own" on public.profiles;

create or replace function public.audit_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_old jsonb := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
  v_entity text := case tg_table_name
    when 'courses' then 'course'
    when 'profiles' then 'profile'
    when 'groups' then 'group'
    when 'group_members' then 'group_member'
    when 'course_assignments' then 'course_assignment'
    when 'invites' then 'invite'
    else tg_table_name end;
  v_action text := v_entity || '.' || lower(tg_op);
  v_entity_id uuid := (v_row->>'id')::uuid;
  v_details jsonb;
begin
  if tg_op = 'UPDATE' then
    select coalesce(jsonb_object_agg(key, jsonb_build_object('from', v_old->key, 'to', value)), '{}'::jsonb)
      into v_details
      from jsonb_each(v_row)
      where v_old->key is distinct from value;
    if v_details = '{}'::jsonb then
      return new;
    end if;
    if tg_table_name = 'courses' and v_details ? 'archived_at' then
      v_action := case when new.archived_at is null then 'course.unarchived' else 'course.archived' end;
    elsif tg_table_name = 'profiles' then
      if v_details ? 'archived_at' then
        v_action := case when new.archived_at is null then 'profile.unarchived' else 'profile.archived' end;
      elsif v_details ? 'role' then
        v_action := 'profile.role_changed';
      elsif v_details ?| array['full_name', 'email', 'region'] then
        v_details := (select jsonb_object_agg(key, value) from jsonb_each(v_details) where key in ('full_name', 'email', 'region'));
      else
        return new;
      end if;
    elsif tg_table_name = 'course_assignments' then
      v_details := v_details || jsonb_build_object('course_id', new.course_id, 'group_id', new.group_id, 'user_id', new.user_id);
    end if;
  else
    v_details := v_row;
  end if;

  if tg_table_name = 'group_members' then
    v_entity_id := (v_row->>'group_id')::uuid;
  end if;

  insert into public.audit_log (actor_id, actor_name, action, entity_type, entity_id, details)
  values (
    v_actor,
    (select full_name from public.profiles where id = v_actor),
    v_action,
    v_entity,
    v_entity_id,
    v_details
  );
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

commit;
