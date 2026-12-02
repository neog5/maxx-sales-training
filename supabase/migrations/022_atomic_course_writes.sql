-- 022 · Course writes that touch several rows happen in one transaction.
--
-- Creating a course (the course row plus its PDFs) and reordering a course's material used
-- to be several separate requests from the browser. A failure part-way left a half-made
-- course (which a plain admin can't delete, so the code was stuck) or a half-applied order.
-- Both functions run as the caller (security invoker), so the usual row-level security
-- policies still decide what is allowed.

begin;

-- Inserts a course and its PDFs (in the given order) and returns the new course's id.
--   p_course:    { code, title, description, pass_threshold, read_seconds, view_only,
--                  is_active, audience, everyone_required }
--   p_materials: [{ title, pdf_url }, ...]
create or replace function public.create_course(p_course jsonb, p_materials jsonb default '[]'::jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_course_id uuid;
begin
  insert into public.courses (code, title, description, pass_threshold, read_seconds, view_only, is_active, audience, everyone_required)
  values (
    p_course->>'code',
    p_course->>'title',
    nullif(p_course->>'description', ''),
    (p_course->>'pass_threshold')::int,
    (p_course->>'read_seconds')::int,
    coalesce((p_course->>'view_only')::boolean, false),
    coalesce((p_course->>'is_active')::boolean, true),
    coalesce(p_course->>'audience', 'assigned'),
    coalesce((p_course->>'everyone_required')::boolean, false)
  )
  returning id into v_course_id;

  insert into public.course_materials (course_id, position, title, pdf_url)
  select v_course_id, m.ordinality, m.value->>'title', m.value->>'pdf_url'
  from jsonb_array_elements(coalesce(p_materials, '[]'::jsonb)) with ordinality as m;

  return v_course_id;
end;
$$;

-- Sets a course's material order: p_ids lists every material of the course, first to last.
create or replace function public.reorder_course_materials(p_course_id uuid, p_ids uuid[])
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if (select count(*) from public.course_materials where course_id = p_course_id) <> coalesce(cardinality(p_ids), 0)
    or exists (
      select 1 from unnest(p_ids) as i(id)
      where not exists (select 1 from public.course_materials m where m.id = i.id and m.course_id = p_course_id)
    ) then
    raise exception 'The course material changed. Reload and try again.' using errcode = 'P0001';
  end if;

  update public.course_materials m
  set position = o.ordinality
  from unnest(p_ids) with ordinality as o(id, ordinality)
  where m.id = o.id and m.position is distinct from o.ordinality;
end;
$$;

revoke all on function public.create_course(jsonb, jsonb) from public, anon;
revoke all on function public.reorder_course_materials(uuid, uuid[]) from public, anon;
grant execute on function public.create_course(jsonb, jsonb) to authenticated;
grant execute on function public.reorder_course_materials(uuid, uuid[]) to authenticated;

commit;
