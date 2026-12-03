-- Undo 025 · Every change emails again (no send_emails flag), no daily count or preview.
-- The email functions go back to 024 by rerunning the parts of 024 they come from: run
-- supabase/migrations/024_learner_emails_and_help.sql again after this file (it is safe to rerun).
-- Remove the daily_email_limit Vault secret by hand if you added one.

begin;

drop trigger if exists take_send_emails on public.course_assignments;
drop trigger if exists take_send_emails on public.group_members;
drop trigger if exists take_send_emails on public.courses;
drop function if exists public.take_send_emails();
drop function if exists public.email_preview(uuid[], uuid[], uuid[], boolean, boolean, boolean);
drop table if exists public.email_sends;

-- The 024 versions of these call emails_skipped() no more once 024 is rerun; keep a harmless
-- stand-in until then so nothing breaks in between.
create or replace function public.emails_skipped()
returns boolean
language sql
set search_path = ''
as $$ select false; $$;

alter table public.course_assignments drop column if exists send_emails;
alter table public.group_members drop column if exists send_emails;
alter table public.courses drop column if exists send_emails;
alter table public.invites drop column if exists send_emails;

commit;
