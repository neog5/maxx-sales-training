-- Undo 022 · Removes create_course and reorder_course_materials. The app before 022 wrote
-- these rows with separate requests and doesn't call either function.

begin;

drop function if exists public.create_course(jsonb, jsonb);
drop function if exists public.reorder_course_materials(uuid, uuid[]);

commit;
