# Data model

The database is the source of truth for permissions. Everything below is the state after `setup.sql`, `requested-changes.sql` and migrations 001–010 have all run. All tables are in `public` with row-level security (RLS) on.

There are no Postgres enum types. Roles, question types and attempt statuses are `text` columns with check constraints.

## Shorthand used below

| Term | Meaning | Database helper |
|---|---|---|
| **admin** | `admin` or `super_admin` | `is_admin()` |
| **reports** | same as admin since migration 016 (the manager role is gone) | `can_view_reports()` |
| **super admin** | `super_admin` only | `is_super_admin()` |
| **own** | the row's `user_id` is the signed-in user | `auth.uid()` |

## Entity overview

```text
auth.users ─1:1─ profiles ─┬─< reading_sessions >─┬─< reading_session_questions
                           ├─< quiz_attempts ─────┼─< attempt_questions
                           ├─< certificates ──────┤
                           ├─< attempt_unlocks ───┤
                           ├─< group_members >── groups
                           ├─< course_assignments (to a group OR a person)
                           └─< view_groups ─< view_group_members
courses ─┬─< course_materials ─< questions (reading)
         ├─< questions (main test)
         └─< course_assignments
audit_log (append-only, written by triggers)
```

## Tables

### People

**`profiles`**: one row per sign-up, created by the `handle_new_user` trigger.

| Column | Notes |
|---|---|
| `id` | = `auth.users.id` (deleted with the auth user) |
| `full_name` | From the sign-up form, or the email if blank |
| `role` | `learner` (default), `admin`, `super_admin` |
| `email` | Copied from `auth.users` and kept in sync by trigger |
| `region`, `created_at` | `region` is unused by the UI |
| `archived_at`, `archived_by` | Set by the `stamp_profile_archive` trigger when an admin archives the person. Archived people lose all access and aren't required to complete anything; see [Security](security.md) |

RLS: read your own, or everyone if reports. Update your own (except `role`), or anyone's if admin. Role changes are checked by the `prevent_profile_privilege_escalation` trigger: only admins may change roles, and only a super admin may grant or remove `super_admin`. The same trigger decides who may archive: admins, but only super admins for an admin, and nobody for themselves. Sessions without a signed-in user (SQL Editor, service role) skip the check.

**`invites`**: email addresses allowed to sign up. `email` (unique, lowercase), optional `group_id` to join on sign-up, `invited_by`, `invited_at`, and `accepted_at` / `accepted_by` once used. Admin-only. Unused invites can be deleted; used ones can't.

**`legacy_progress`**: finished courses from the old WordPress portal, waiting by email (migration 023). `email`, `full_name`, `wp_user_id`, `wp_course_id`, `course_code` (null when the course isn't in this app), `completed_at`, `score` (courses with an assessment), `acknowledged_at` (the WordPress Cognito acknowledgement, if loaded; claiming copies it to reading-only courses' sessions, migration 030), and `claimed_at` / `claimed_by` / `result` once claimed. Admins read it; only the loader (service role) and the claim functions write it. See [WordPress import](../wordpress-import.md#carrying-over-learner-progress).

### Courses and content

**`courses`**

| Column | Notes |
|---|---|
| `code` | Unique, stored upper-case, e.g. `DEMO-101` |
| `title`, `description` | |
| `pass_threshold` | 0–100, default 80 |
| `read_seconds` | Minimum reading time, default 60 |
| `is_active` | Off = draft: only admins see it, whatever its audience |
| `audience` | `assigned` (default): only admins and the groups and people it's given to; `everyone`: every signed-in person |
| `view_only` | "Reading only": no test; finishing the reading issues the certificate |
| `archived_at`, `archived_by` | Set by the `stamp_course_archive` trigger. The app only sends `archived_at`; the database overwrites it with `now()` and the real user. |

RLS (migration 015): a course row is readable by anyone `can_see_course()` allows: admins, people who can open it, and people with their own history in it (a reading session, attempt or certificate), so their profile keeps the title. Opening it (decks, files, reading, assessments) needs `can_open_course()`. Admins insert and update. Only super admins delete. Archived courses are **not** hidden by RLS (the app filters `archived_at` itself), but the database blocks new reading sessions and attempts on them.

**`course_materials`**: a course's reading materials, PDF "decks" and videos, in `position` order. Columns: `course_id`, `position`, `title`, `kind` (`pdf` or `video`), `pdf_url` (PDFs only), `video_path` (videos only: the path in `course-videos`), `duration_seconds` (videos, optional, for display). A check constraint keeps each row's fields matching its kind. Readable by anyone who can open the course (`can_open_course()`); admin-only writes. Deleting a deck deletes its reading questions.

**`reading_session_videos`**: which videos a reading session has opened (`session_id`, `material_id`, `watched_at`). (The database names still say "watched": since 25 Nov 2026 the app records a video when it's opened.) No policies: only `mark_video_watched`, `reading_session_payload` and `finish_reading` use it (migration 014).

**`questions`**: the question bank.

| Column | Notes |
|---|---|
| `question_type` | `main_test` (the assessment) or `reading_test` (a checkpoint inside the reader) |
| `material_id`, `page_number` | Reading questions must have both (the page is within that deck, which must be a PDF); main-test questions must have neither |
| `question_text`, `image_url` | Image optional |
| `options`, `correct_index` | `options` is a JSON array of at least 2 strings |
| `explanation` | Shown after answering |
| `is_mandatory` | Main test only: always included, and must be answered correctly to pass |
| `is_active` | Inactive questions are never served |

RLS: **admins only**. Learners never read this table. They get questions, without answers, through `start_reading` and `start_attempt`.

### Training records

These are compliance records. Their foreign keys to `profiles` and `courses` use `ON DELETE RESTRICT`, so the database refuses to delete a course or person that has any.

Learners can **read** their own records (reports roles read everyone's) but never write them directly. Only the [database functions](#database-functions) create and change them.

**`reading_sessions`**: one row each time someone starts reading a course, made by `start_reading`. `started_at` is set by the server (`protect_reading_started_at`); `checkpoint_passed`, `completed_at` and, for reading-only courses, `acknowledged_at` (when the learner ticked "I have read and understand the information"; migration 030) are set by `finish_reading`. A person can have several per course, but only one unfinished at a time.

**`reading_session_questions`**: the (up to 3) checkpoint questions picked for a session, with `answered_at` once answered correctly. No one reads it directly.

**`quiz_attempts`**: one row per assessment attempt. `status` is `in_progress` from `start_attempt` until `submit_attempt` sets it to `completed` with `score` (0–100), `passed` and `submitted_at`. Every screen and report counts only completed attempts.

**`attempt_questions`**: a frozen copy of each question in an attempt (text, image, options, correct answer, explanation, mandatory flag), made when the attempt starts. `selected_index` and `is_correct` are filled in on submit. Editing or deleting a question later never changes past attempts. Readable only once the attempt is completed, because the rows contain the correct answers.

**`certificates`**: issued by the database, never by the app.

| Column | Notes |
|---|---|
| `certificate_number` | `MXO-<year>-<6 digits>`, from a global sequence that never resets |
| `recipient_name`, `course_title`, `course_code` | Copied at issue time, so later renames don't change the certificate |
| `attempt_id` or `reading_session_id` | What earned it |
| `issued_at` | When it was issued. Certificates don't expire. |
| `source` | `app` (earned here) or `previous_portal` (carried over from the old WordPress portal by `claim_legacy_progress`; migration 031). Shown to people as "previous portal", never "WordPress". |

One certificate per person per course (unique). Read your own (reports read all). No one can insert, edit or delete through the API.

**`attempt_unlocks`**: an admin's approval for three more attempts (`user_id`, `course_id`, `granted_by`, `granted_at`). Admins insert; read your own (reports read all).

### Groups and assignments

**`groups`**: central training groups such as *Titan Distributors*. Unique `name`, `description`, `created_by`. Readable by admins and by the group's members. Admin-only writes.

**`group_members`**: (`group_id`, `user_id`), with `added_by`. A person can be in many groups. Members can see their own memberships; admins see all.

**`course_assignments`**: gives a course to a group or a person, which lets them see and open it. `required` (default true) makes it count toward their requirements; false makes it optional. Exactly one of `group_id` or `user_id` is set. Unique per course and target. Admin-only writes; people can see assignments that apply to them.

**`view_groups`** and **`view_group_members`**: private watchlists, **unused since 27 Nov 2026** (removed from the app; the tables stay so nothing breaks). Only the owner can see or change them (not even a super admin can see someone else's), and only admins can create them. They never affect what anyone must complete.

### Messages

**`help_requests`**: messages sent from **Get help** and **Ask for more attempts** (migration 024). `user_id` (always the sender, set by trigger), `kind` (`problem`, `question` or `attempts`), `message` (up to 4000 characters; may be empty only for `attempts`), `page` (where they were), `course_id` (needed for `attempts`), `created_at`. Insert your own; read your own, admins read all. Nobody updates or deletes. `check_help_request` allows 5 an hour per person, and an `attempts` request only when the person has no attempts left and hasn't asked about that course in the last day.

**`training_reminders`**: one row per reminder email (`user_id`, `sent_by`, `sent_at`, `course_count`), written only by `send_reminders()`, for Remind and the automatic reminders (`sent_by` empty; migration 029). Admins read it.

**`email_sends`**: how many emails went out each day (`sent_on`, UTC date; `emails`), counted by `send_email_batch()` (migration 025). Admins read it. Used to warn before going over Resend's daily limit.

**`send_emails`** (migration 025) on `course_assignments`, `group_members` and `courses`: write `false` with a change to make that one change email nobody. The `take_send_emails` trigger notes it for the rest of the change and saves the column as `true` again, so it always reads `true`. On `invites` it's kept: `false` means the invite was saved without emailing it.

### Audit

**`audit_log`**: append-only (`prevent_audit_log_changes` raises on update and delete). Written only by triggers. Only admins can read it.

| Logged | Action names |
|---|---|
| Courses created, changed, deleted, archived, restored | `course.insert`, `course.update` (with a from/to diff of changed columns), `course.delete`, `course.archived`, `course.unarchived` |
| Decks or videos added or removed | `course_materials.insert`, `course_materials.delete` |
| Training groups, members, assignments | `group.*`, `group_member.*`, `course_assignment.*` |
| Role changes; people archived or restored | `profile.role_changed`, `profile.archived`, `profile.unarchived` |
| Invites sent or withdrawn | `invite.insert`, `invite.delete` |
| Attempts approved | `attempt_unlocks.insert` |

Not logged: question edits, deck renames and reorders, certificates, watchlists, sign-ups and non-role profile edits. Each row stores `actor_id` and `actor_name` at the time.

Only course History (on the course Overview page, last 50 entries) shows the log in the app. Group, membership and role entries are recorded but no screen shows them yet; query the table directly.

## Database functions

Called by the app with `.rpc()`:

| Function | Returns | Used by |
|---|---|---|
| `start_reading(p_course_id)` | Reuses the person's unfinished reading session or starts one, and picks up to 3 random checkpoint questions for it the first time. Returns `{ session_id, questions, watched_videos }`: the questions **without answers**, each with `answered`, and in `watched_videos` the ids of videos already opened. | Course card, Reader |
| `mark_video_watched(p_session_id, p_material_id)` | Records that the person opened one of the course's videos in their unfinished session; the reader calls it when a video tab opens. Returns the same payload as `start_reading`. | Reader |
| `answer_reading_question(p_session_id, p_question_id, p_selected_index)` | `{ correct, explanation }`. Records a correct answer. Doesn't reveal the right option. | Reader |
| `finish_reading(p_session_id, p_acknowledged)` | Marks the reading finished, once every checkpoint is answered, every video has been opened and, if the course has a PDF, `read_seconds` have passed since `started_at` (5 s grace). Video-only courses have no minimum time. Reading-only courses also need `p_acknowledged` = true, and record `acknowledged_at` (migration 030). Returns `{ certificate_id }` (reading-only courses get one). | Reader |
| `start_attempt(p_course_id)` | Needs a finished reading and an attempt left. Resumes the in-progress attempt, or starts one. The set is every active mandatory main-test question, topped up with random optional ones to `max(5, round(mandatory ÷ 0.6))`, in random order. Returns `{ attempt_id, attempts_left, questions }`, the questions **without answers** (`attempt_id` is null when the course has no questions). | Quiz |
| `submit_attempt(p_attempt_id, p_answers)` | `p_answers` maps each attempt question id to the chosen option index, and every question needs a valid answer. Grades, completes the attempt and returns the score, pass/fail, counts, `attempts_left`, `certificate_id` and the questions with correct answers and explanations. | Quiz |
| `required_courses()` | `(user_id, course_id)` pairs everyone must complete: required direct and group assignments combined (optional ones don't count), active unarchived courses only. Admins get everyone; others get only their own rows. | Courses, Dashboard, Profile |
| `create_course(p_course, p_materials)` | Inserts a course and its PDFs (`[{ title, pdf_url }]`, in order) in one transaction and returns the course id (migration 022). Runs as the caller, so the usual policies apply. | Add a course |
| `reorder_course_materials(p_course_id, p_ids)` | Sets the order of a course's material in one transaction. `p_ids` must list every material of the course; otherwise it fails with "The course material changed" (migration 022). Runs as the caller. | Course material |
| `email_preview(p_course_ids, p_user_ids, p_group_ids, p_everyone, p_required, p_switch_on)` | Admins only. How many people a change would email (same rules as the emails), plus `sent_today` and `daily_limit` (Vault `daily_email_limit`, default 100; null when `none`). Returns `{ people, sent_today, daily_limit }` (migration 025). | Course access, Training groups, Invites (`components/emailChoice.js`) |
| `send_training_reminders(p_user_ids)` | Admins only. Emails each person the required courses they haven't finished, skipping anyone reminded in the last 20 hours, and logs each email in `training_reminders`. Also called by the automatic reminders, `send_scheduled_reminders()` (migration 029). Sends no more than today's email limit allows (`daily_email_limit`), people reminded longest ago first; the rest are held and not logged (migration 028). Returns `{ sent, recent, held, done }` (`done`: nothing left to remind about). At most 1000 people per call (migration 024). | Dashboard, Profile |

Used inside the database:

| Function | Does |
|---|---|
| `attempts_remaining(user, course)` | `3 − failed attempts` since the later of the last pass and the last admin approval (never below 0). Used by `start_attempt`, `submit_attempt` and the out-of-attempts email. `lib/attempts.js` mirrors it for the UI. |
| `issue_certificate(attempt)` | Issues a certificate for a passed, completed attempt unless one exists |
| `current_learner()`, `open_course(course)`, `reading_session_payload(session)` | Helpers for the reading and assessment functions: the signed-in user, the course if it can be worked on (visible, or an admin previewing, and not archived), and a session's questions without answers |
| `is_admin()`, `is_super_admin()`, `can_view_reports()` | Role checks for policies. Always false for an archived person |
| `is_active_user()` | The signed-in user has a profile that isn't archived. Used by the `active_users_only` restrictive policy on every table |
| `claim_legacy_progress(user)`, `claim_legacy_progress_existing()` | Turn a person's waiting WordPress progress into a finished reading session and, for courses with an assessment, a passed attempt with the WordPress score; the certificate is dated when they finished on WordPress. The first runs on sign-up; the second (service role only) catches up existing accounts |
| `send_email_batch(emails)`, `send_email(to, subject, html)` | Queue emails through Resend's batch endpoint, 100 per request, adding the sender and subject prefix (migration 024). Never raise |
| `email_layout(title, body, button, url, preheader, footer)` | The one layout every email uses (migration 026): logo band, heading, body, orange button, footer. Built from tables with inline styles for Outlook. Pieces for the body: `email_greeting`, `email_p`, `email_course`/`email_courses` (course list), `email_fact`/`email_facts` (label and value box), `email_person`; `email_admin` adds the profile button and admin footer; `portal_link(path)` makes portal URLs. `email_page(name, body, button)` (024) now wraps `email_layout` |
| `email_new_courses(pairs)`, `had_course(user, course, new_ids, required)` | Course emails: one email per person listing their new courses, leaving out finished, switched-off and archived courses, and courses they could already open. Off while `course_emails` = `off` in Vault |
| `alert_setting`, `send_admin_alert`, `alert_profile_link`, `alert_html` | Admin email alerts; see [Operations](operations.md#emails) |

The reading and assessment functions are `security definer`: they run with the owner's rights, which is how they write records learners can't write themselves. Each one checks who is calling and that the session or attempt is theirs. See [Security](security.md).

## Triggers

| Table | Trigger | Does |
|---|---|---|
| `auth.users` | `on_auth_user_created` | Refuses emails without an invite; creates the profile as `learner`; claims the person's WordPress progress; then marks the invite used and adds its training group (after the claim, so the course email leaves out courses they finished on WordPress) |
| `auth.users` | `on_auth_user_email_changed` | Copies the new email to the profile |
| `profiles` | `prevent_profile_privilege_escalation` | Enforces who may change roles and who may archive |
| `profiles` | `stamp_profile_archive` | Sets `archived_at`/`archived_by` from the server and real user |
| `profiles` | `audit_profiles` | Logs role changes, archiving and restoring |
| `invites` | `stamp_invite`, `email_invites`, `audit_invites` | Real inviter and time; emails the invites (one batch per statement); writes `audit_log` |
| `course_assignments` | `email_on_assignment_insert`, `email_on_assignment_required` | Course emails when a course is given to people or groups, or an optional one becomes required (statement-level, so a bulk add is one batch) |
| `group_members` | `email_on_group_join` | Course emails to people added to a group, for the group's courses |
| `courses` | `email_on_course_change` | Course emails when a course is switched on (to everyone it's given to) or becomes required for everyone |
| `course_assignments`, `group_members`, `courses` | `take_send_emails` | A change written with `send_emails = false` sends no course email; the column is saved as `true` (migration 025) |
| `help_requests` | `check_help_request`, `email_help_request` | Sets the sender and applies the limits; emails the message with reply-to set to the sender |
| `profiles` | `alert_new_signup` | Emails admins "New sign-up: <name>" |
| `courses` | `stamp_course_archive` | Sets `archived_at`/`archived_by` from the server and real user |
| `courses`, `course_materials`, `groups`, `group_members`, `course_assignments`, `attempt_unlocks` | `audit_*` | Writes `audit_log` |
| `groups`, `group_members`, `course_assignments` | `stamp_actor` | Forces `created_by` / `added_by` / `assigned_by` to the real user |
| `questions` | `check_question_material` | A reading question's deck must belong to the same course and be a PDF, not a video |
| `quiz_attempts` | `issue_certificate_on_pass` | Issues the certificate on a passed, completed attempt |
| `quiz_attempts` | `alert_attempts_exhausted_on_submit` (and `alert_attempts_exhausted` for directly inserted attempts) | Emails admins "Out of attempts: <name> · <course>" when a failed attempt uses the last one |
| `reading_sessions` | `protect_reading_started_at` | Server-set start time that can't be changed later |
| `reading_sessions` | `issue_reading_certificate` | Reading-only courses: when the reading is marked finished, checks the course isn't archived and, if the course has a PDF, that `read_seconds` have passed since `started_at` (5 s grace), then issues the certificate |
| `audit_log` | `prevent_audit_log_changes` | Refuses updates and deletes |

## What deletes do

- **Course** (super admin only): removes its decks, questions and assignments. Refused if it has any reading sessions, attempts, certificates or attempt approvals: archive it instead.
- **Person** (only possible from Supabase, not the app): refused if they have any training records, or ever archived a course.
- **Training group**: removes its memberships and group assignments. Nobody's records are touched.
- **Deck**: removes its reading questions. Past attempts are unaffected.
- **Question**: past attempts keep their snapshot copy.

## Storage

| Bucket | Public | Limit | Types | Path |
|---|---|---|---|---|
| `course-pdfs` | No | 50 MB | PDF | `{course code lowercase}/{uuid}-{file name}` |
| `course-videos` | No | 2 GB | MP4 | `{course code lowercase}/{uuid}-{file name}` |
| `question-images` | Yes | 5 MB | JPEG, PNG, WebP, GIF | `{course id}/{uuid}.{ext}` |

Course PDFs need a sign-in (migration 013): any signed-in person who isn't archived can read them, and the app opens them through signed links that expire (`withSignedMaterialUrls` in `lib/course-materials.js`). Videos work the same way (migration 014); admins upload them with resumable uploads (`lib/video-upload.js`), and the bucket limit only applies once the project's global upload limit is at least 2 GB. `course_materials.pdf_url` still holds the file's old public address; it is only used to work out the file's path in the bucket. Anyone with a question image's URL can see it. Only admins can upload, list or delete through the API.

## Changing the schema

Add a numbered migration `supabase/migrations/NNN_name.sql` with a matching `NNN_name.undo.sql`, update the list in [setup.md](setup.md), and add access-rule tests in `supabase/tests/access-rules.mjs` for any new policy. See [Operations](operations.md#database-changes).
