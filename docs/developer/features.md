# How the features work

How each part of the portal behaves and where its code lives. For what users see step by step, read the [user guides](../user-guide/README.md).

## Sign-up and sign-in

- `app/login/page.js` uses Supabase email and password auth. Sign-up sends `full_name` as user metadata. The `handle_new_user` trigger creates the profile as a `learner` and emails the admins.
- **Sign-up is invite-only** (migration 012). The trigger refuses emails that aren't in `invites`; Supabase then answers "Database error saving new user", which `signUpErrorMessage` (`lib/invites.js`) turns into "hasn't been invited yet". A used invite is marked `accepted_at`, and adds the person to the invite's training group if it names one.
- **Archived people** are sent to `/deactivated` by `requireViewer` (`lib/auth.js`), where they can only sign out.
- If Supabase returns no session (email confirmation is on), the page says "Check your email to confirm your account, then sign in."
- **Forgot password**: the sign-in page calls `resetPasswordForEmail` with `redirectTo` set to `/reset-password`. The browser client exchanges the link's code as it starts (PKCE, so the link works only in the browser that asked for it), and `app/reset-password/page.js` calls `updateUser({ password })`. Each Supabase project needs the redirect URL and its own SMTP server: see [Sign-in emails](operations.md#sign-in-emails-smtp).
- Sign-out is in the avatar menu (`components/TopNav.jsx`).
- Route protection is described in [Architecture](architecture.md#how-a-request-flows).

## Course list (`/courses`)

`app/courses/page.js` loads the active, unarchived courses the database lets the person open (`can_open`, migration 015), the person's completed attempts, reading sessions, certificates and `required_courses()`.

- **Required courses** are those in `required_courses()` for the person. Everything else they can open (optional assignments and courses open to everyone) is under **Other courses**, marked optional. Courses they haven't been given never reach the page: the database hides them.
- **Admins** can open every course, so for them the page also filters: only courses given to them (directly or through a group), open to everyone, or already started. Every course is still under Admin → Courses.
- `CourseCatalog.jsx` shows the tiles and filters them in the browser by code, title and description (every typed word must match).
- **Tile badge** (`app/courses/CourseCard.jsx`), first match wins: *Completed* (passed, or reading-only with certificate; also a big green tick), *Locked* (every attempt used, see [Attempt limit](#attempt-limit)), *Not passed yet*, *In progress* (has a reading session), *Not started*. The cover strip uses the same status colour: grey, orange, red or green.
- The tile's checklist shows *Read the course* → *Pass the assessment* → *Get your certificate*, ticked as each is done. Reading-only courses skip the assessment.
- One button goes to the next step: *Start course* / *Continue course* (reading page, which creates or resumes the reading session), *Take assessment* / *Retake assessment*, *View certificate*. Once the material is done, a second button, *Review course material*, keeps it one click away.
- A **locked** course (attempts used up; `attemptAllowance` with the person's `attempt_unlocks`) says "Out of attempts. Ask your admin for more." and its button opens the material instead of the assessment.
- **Phones** (`max-width: 680px`) get one compact row per course instead of the tile (both are rendered; CSS shows one). A status icon shows where it stands (empty circle, half circle, retry arrow, tick). While only the material is left the whole row opens it; once it's done the row shows **Material** plus **Assessment** or **Certificate** pills.

## Reading (`/courses/[id]/read`)

`ReadingGateClient.jsx` runs the reading step. `PdfReader.jsx` draws the PDF, `CheckpointCard.jsx` asks the questions, and `ReadingProgressCard.jsx` shows progress.

The database decides everything that counts (migration 011): the browser never sees the right answers.

1. On load `start_reading` reuses the person's unfinished reading session or starts one (the database sets `started_at`), and returns its checkpoint questions without answers: up to 3, picked at random the first time and kept for that session.
2. **Materials** (PDF decks and videos) are shown in `position` order, with tabs when there is more than one.
3. **PDF reader**: pdf.js renders every page; zoom up to 300%, down to 50% or further if that's what fits a whole page on screen (less any bar marked `data-covers-pdf`); a Word-style slider (100% in the middle) and − / + in 10% steps; a PDF opens at fit page (and stays there through resizes until the learner zooms); the % button switches between fit width (100%) and fit page; page buttons, drag-to-pan when zoomed, *Open PDF ↗*. The page nearest the middle of the view is the current page.
4. **Checkpoints**: once the reader reaches a checkpoint's page in its deck, the question appears and the timer pauses until it's answered correctly. *Check answer* calls `answer_reading_question`, which says right or wrong and gives the explanation, without revealing the right option. Wrong answers can be retried without limit. Options are shuffled.
5. **Videos** (`VideoReader.jsx`): the browser's own player with signed links, speed buttons (1×–2×), and skipping allowed both ways. Opening a video (its tab, or the first material when the page loads) calls `mark_video_watched`, and that's all a video needs: it doesn't have to be played. Videos have no checkpoints and no minimum time.
6. **Timer**: counts up to the course's `read_seconds` (paused during checkpoints; it keeps running in a background tab). It only applies when the course has at least one PDF; video-only courses have no timer.
7. **Unlock**: the button turns into *Start assessment →* (or *Finish and get certificate →*) once the time is up, every checkpoint is answered, and every deck and video has been **opened**. Decks don't have to be scrolled to the end; only the checkpoints force scrolling.
8. **Finish** calls `finish_reading`, which refuses until every checkpoint is answered, every video is opened and (with a PDF) the minimum time has passed since the session started. Then:
   - normal course: go to the quiz;
   - reading-only course: the learner first ticks "I have read and understand the information" (the database refuses without it and records when, migration 030); then the database issues the certificate, and the app opens it. A person's profile shows "acknowledged <date>" on that certificate.

Answered checkpoints and opened videos are saved, so reloading the page keeps them. The on-screen timer and the opened decks are kept only in the browser and start again on reload. The database's time check is wall-clock time since the session started.

## Assessment (`/courses/[id]/quiz`)

`quiz/page.js` sends people back to the reader unless they have a finished reading session, and sends reading-only courses to the reader. `QuizClient.jsx` runs the test and `QuizResults.jsx` shows the result.

The database picks, stores and grades every attempt (migration 011); the browser only sends the chosen options.

- **Questions**: `start_attempt` (refused without a finished reading or with no attempts left) stores a new attempt with every mandatory question plus random others: at least 5 in total, aiming for roughly 60% mandatory and 40% other. It returns them without answers. Reloading resumes the same attempt and questions; every retake draws a fresh set. Options are shuffled in the browser.
- **Answering**: every question must be answered before *Submit assessment* is enabled.
- **Grading** (`submit_attempt`): score = correct ÷ total, rounded. **Pass** = score ≥ the course's passing score **and** every mandatory question correct. It saves the answers and result in one step, stamps the submission time and, on a pass, the certificate is issued. `attemptResult` in `lib/assessment.js` turns the reply into what the results screen shows.
- **Results**: score dial, Passed or Not passed, mandatory summary, and a review of every question with the right answer and explanation. *View certificate* on a pass, *Retake assessment* while attempts remain; after the last one, *Ask for more attempts* and *Review course material*.

### Attempt limit

`MAX_ATTEMPTS = 3` (`lib/attempts.js`, database `attempts_remaining()`, migration 007).

- Failed attempts are counted from the later of the person's last **pass** and their last **admin approval**.
- After 3 failures the assessment is locked ("Assessment locked … Ask an admin to approve more attempts"), and every admin gets an email.
- The learner can press *Ask for more attempts* (`app/courses/AskForAttempts.jsx`, a `help_requests` row of kind `attempts`, one a day per course). Until an admin approves, the course card and the locked test page show *Requested · waiting for an admin* (`openRequest` in `lib/attempts.js`: the latest request after the last approval), with *Ask again* after a day.
- Both admin emails about it (out of attempts, request) open `/admin/attempts/[userId]/[courseId]` (migration 027): status, *Allow 3 more attempts*, and a history of attempts, requests and approvals. Admins only; not in the menus. The profile's *Locked assessments* does the same.
- Approving inserts an `attempt_unlocks` row. The database refuses it while the person still has attempts left (so two admins can't both approve), and emails the learner *More attempts: …* with a link to the test.
- Passing also resets the count, so people can retake a passed course.

## Certificates (`/certificates/[id]`)

- Issued by the database the **first** time someone passes a course, or finishes the reading of a reading-only course. Retakes don't issue another. See [Data model](data-model.md#training-records).
- The page shows the certificate and offers **Download PDF** and **Open to print**. The PDF is built in the browser: `lib/certificate-pdf.js` draws the name, course title and completion date onto `public/certificates/template.pdf` using the layout in `CERTIFICATE_TEMPLATE` (`lib/certificates.js`). Text shrinks to fit its area: names down to 16pt (about 51 characters fit), course titles down to 14pt (about 80 characters). The date uses the viewer's time zone.
- To change the design, see [Operations](operations.md#changing-the-certificate-template).

## Compliance (`lib/compliance.js`)

- A person's **required courses** are their required direct assignments plus their groups' required assignments, counting only active, unarchived courses. Optional assignments only make a course visible.
- A required course is **done** when the person has a passed attempt **or** a certificate for it (certificates cover reading-only courses).
- **Status**: *Nothing assigned* (no required courses), *Compliant* (all done), *Not compliant* (anything outstanding).
- Completion never expires. Archiving or hiding a course removes it from everyone's requirements immediately.

The People page uses a different, simpler measure (`lib/attempt-stats.js`): *On track*, *Needs attention* or *Not started*, based only on the person's most recent attempt in any course.

## Admin: courses

### Creating a course (`/admin/courses/new`, `CourseFormClient.jsx`)

- Fields: code (upper-cased), title, description, training PDFs (several, up to 50 MB each), *Reading only*, passing score (default 80), minimum reading time (default 60 s), *Make this course available to learners* (default on).
- With a PDF and not reading-only, you also choose how many questions to suggest: 3–10 reading and 5–30 main test (defaults 5 and 10). Suggestions use the first PDF, which must be 5 MiB or less with the free PDF parser.
- Save order: upload PDFs → insert course → insert decks. If anything fails, the course and uploads are removed again.
- You then land on the course's Questions tab, where suggestions start automatically.

### Course Overview (`/admin/courses/[id]`)

- **Course details**: title, description, passing score (a short inline field, hidden for no-assessment courses), no assessment. The course-wide `read_seconds` is no longer edited here: it is the default for PDFs without their own time, and each material row shows the time that applies (own or default). Title and minute edits on materials are saved together with **Save changes**.
- **Who can see this course** (`CourseAccessPanel.jsx`, `CourseAccessChoice.jsx`, `lib/course-access.js`): three choices in a segmented control (`components/Segmented.jsx`) that save straight away. *Groups & people* (`is_active`, `audience = 'assigned'`), *Everyone* (`audience = 'everyone'`, asks to confirm), *Draft* (`is_active = false`). Below it, **Given to** lists training groups and individual people (search or paste emails), each Required or Optional (`AssignmentControls.jsx`). New courses start as *Only the groups and people you give it to*.
- **Reading materials** (`CourseMaterialsClient.jsx`): add PDFs or an MP4 video (up to 2 GB, resumable upload with a progress bar), rename, reorder by dragging the ⠿ handle (pointer events, so mouse and touch; arrow keys on the handle; the new order shows at once while it saves), remove (which also deletes the file, and a deck's reading questions). Videos can't have reading questions, and AI suggestions only use PDF decks; a video-only course shows a note on its Questions tab.
- **Archive / Restore**: archiving hides the course from learners, stops new reading and attempts, removes it from compliance, and keeps every record. Everything on an archived course is read-only.
- **Delete** (super admin only): only when there are no training records. You must type the course code. Stored PDFs and question images are removed too.
- **History**: the last 50 audit entries for the course, its decks, assignments and attempt approvals.

### Question bank (`/admin/courses/[id]/questions`)

- `QuestionBankClient.jsx` lists questions; `QuestionEditor.jsx` edits one.
- **Main test** questions make up the assessment. **Reading test** questions are checkpoints, tied to a deck and page.
- Each question: text, optional image (5 MB, JPEG/PNG/WebP/GIF), 2+ options with one correct, explanation, and *Mandatory* (main test only).
- A notice warns when there aren't enough optional questions for the 60/40 mix: the course needs `max(5, round(mandatory ÷ 0.6))` main-test questions in total.
- Images that are replaced or removed are deleted from storage, unless a past attempt or another question still uses them.

### AI question suggestions

UI: `SuggestionLauncher.jsx` and `SuggestionPanel.jsx`. Server: `app/api/admin/question-suggestions/route.js` and `lib/question-suggestions.js`.

1. An admin picks a deck and how many reading (0–10) and main (0–30) questions to suggest.
2. The route checks the caller is an admin, the deck belongs to the course, and the PDF URL is a public `course-pdfs` URL on our Supabase project. It then sends a HEAD request to check the size: 5 MiB at most with the free parser, 50 MB otherwise.
3. It asks OpenRouter with the `file-parser` plugin, passing the PDF **by URL**, so the Worker never downloads it. Model and engine come from `OPENROUTER_MODEL` / `OPENROUTER_PDF_ENGINE`.
4. The response must be JSON with exactly the requested counts. Each question is multiple choice (exactly 4 distinct options) or True/False, with an explanation. Reading questions also need a page number. Between 1 and 2 True/False questions are required when 5 or more are asked for. If the answer doesn't parse, the route asks the model once to repair it. Any invalid question rejects the whole set.
5. Limits: 180 s per model call, about 285 s in total (`maxDuration = 300`). One retry on a network error. Error codes: 413 PDF too large, 499 cancelled, 502 model failure, 503 not configured, 504 timed out.
6. The admin reviews the suggestions, unticks any they don't want, and adds the rest. Added questions aren't mandatory and have no image.

## Admin: people and groups

- **Training groups** (`/admin/training-groups`, `GroupsClient.jsx`): create, rename, delete groups; add or remove members (search or paste emails); give courses to the whole group, each Required or Optional. *View compliance* opens the Dashboard filtered to that group.
- **Dashboard** (`/admin`, `ComplianceDashboardClient.jsx`): a card for everyone plus one per training group (the cards are the group filter), then a table of each person's completed/required courses and status. Filter by search and status; sort by any column. `?group=` and `?status=` preselect them. **Export CSV** downloads the filtered rows: Name, Role, Training groups, Completed, Assigned, Status. **Audit CSV** reads certificates and passed attempts on click and downloads one line per person per course (required ones, plus any other course they hold a certificate for): Name, Email, Training groups, Course code, Course, Required, Completed (YYYY-MM-DD, UTC), Source (This site / Previous portal), Score (best passed), Acknowledged, Certificate (`auditCsv` in `lib/compliance.js`). Carried-over certificates also show "previous portal" on the profile and certificate pages (migration 031). **Remind {n} not compliant** emails the not-compliant people in the filtered list (see [Reminders and help](#reminders-and-help)). (Watchlists were removed on 27 Nov 2026; their tables are unused.)
- **Sorting**: every admin table (Dashboard, People, Courses, the Insights attempt log, a person's attempts) sorts by clicking a column title, again to reverse, via `components/SortableTable.jsx`. Text sorts A→Z, numbers and dates largest first; rows without a value stay at the bottom.
- **People** (`/admin/people`): everyone with search, role and status filters and sortable columns, attempts, average score and pass rate (required courses only). Archived people show only under the *Archived* status. **Invites** (`InvitePanel.jsx`): paste email addresses, optionally pick a training group, and withdraw invites nobody has used. The database emails each invite if Resend and `portal_url` are set up.
- **Insights** (`/admin/insights`): totals, the people with the lowest pass rate, and accuracy by question type (mandatory, image-based…), all counting required courses only; then the full attempt log, optional attempts marked, with links to each attempt review.
- **Profile** (`/profile/[id]`): role editor (admins), **Archive person / Restore person** (`ArchiveEditor.jsx`; admins for learners, super admins for admins), required and optional courses with reasons, Required/Optional and Remove for direct assignments, training groups, locked assessments with *Allow 3 more attempts*, certificates, stats and every attempt. **Attempt review** (`/profile/[id]/attempts/[attemptId]`) shows the frozen questions with the person's answers.

## Emails

The database sends every email itself through Resend, from triggers and functions, so emails go out whatever happens in the browser. A sending failure only logs a warning and never blocks the change behind it. Since migration 024 everything goes through Resend's batch endpoint (100 emails per request), so a bulk change is one request; Resend allows 10 requests a second per team. Setup is in [Operations](operations.md#emails).

Every email shares one look (migration 026): the Maxx logo on a blue band, a heading, short text, one orange button. The password-reset email (sent by Supabase Auth) uses the same look from [email-templates/reset-password.html](email-templates/reset-password.html).

**To admins** (every admin and super admin who isn't archived, at most 50):

- **New sign-up: {name}**, when a profile is created (switch: `signup_alerts`).
- **Out of attempts: {name} · {course}**, on the failed attempt that uses someone's third try, with their latest score and a link to their profile.
- **Question: {name}** and **More attempts requested: {name} · {course}**, from *Get help* and *Ask for more attempts*. Reply-to is the person, so replying answers them.

**To the developer**: **Problem reported: {name}**, from *Get help* → *Report a problem*, to `support_email` in Vault (or every super admin if it's empty), with the page they were on.

**To learners** (migration 024):

- **Invites**: *Create your account* link (one batch per invite list).
- **New course: {title}** (button opens the course) / **New course available: {title}** (optional) / **{n} new courses for you**: when a course becomes theirs, given to them or their group, when they join a group with courses (including signing up from a group invite), when an optional course becomes required, when a course they're given is switched on, or when a course becomes required for everyone. Not sent for a course they could already open, already finished, or that is off or archived. Switch: `course_emails`.
- **Reminder: {n} required courses to finish**: sent automatically every 3 weeks, or by an admin (below).

**Staying under the daily limit** (migration 025). Resend's free plan sends 100 emails a day and refuses the rest. `email_sends` counts what went out today. Before a change that emails people (giving courses to people or groups, an optional course made required, adding people to a group with courses, switching a course on, making it required for everyone, sending invites), `components/emailChoice.js` calls `email_preview()`. If the change would go over the day's limit it asks *Save it without emails and let them know yourself?*; **Save without emails** writes `send_emails = false` with the change. The invite form also has an **Email invites** tick box: unticked, invites are saved as "not emailed" and the success message gives the sign-up link to send yourself. Reminders aren't checked (they're for the 30–40 people behind, well under the limit). Set `daily_email_limit` = `none` in Vault on a paid plan.

## Reminders and help

- **Automatic reminders** (migration 029): a pg_cron job (`training-reminders`, weekdays 14:00 UTC) runs `send_scheduled_reminders()`, which reminds everyone with unfinished required courses whose last reminder, or sign-up if never reminded, was `reminder_days` (default 21) or more ago. At most `auto_reminders_per_day` (default 50) a run and never past today's email limit; whoever doesn't fit goes next run, longest waiting first. Off unless Vault `auto_reminders` is `on`. Logged in `training_reminders` with `sent_by` empty.
- **Remind** (`components/RemindButton.jsx`): the Dashboard's **Remind {n} not compliant** emails everyone *Not compliant* in the current list (group, search and status filters apply); a profile's **Remind** emails that one person. Both call `send_training_reminders()`, which lists each person's unfinished required courses and skips anyone reminded in the last 20 hours. It also stops at today's email limit (migration 028), emailing the people reminded longest ago first and holding the rest for the next send. The result says how many were sent, skipped and held.
- **Get help** (`components/HelpDialog.jsx`, account menu): *Report a problem* or *Ask an admin*, with a message. Saved in `help_requests` with the page they were on, then emailed (above). 5 messages an hour per person.
- **Ask for more attempts** (`app/courses/AskForAttempts.jsx`): on a locked course tile and the locked assessment page. Emails the admins once per course a day; after that it shows *Admins notified*. Admins still approve on the person's profile (*Allow 3 more attempts*).

There's no in-app inbox: messages are answered by email. Admins can list them with `select * from help_requests order by created_at desc;`.

## WordPress import

Courses from the old LearnDash portal are being brought in with `scripts/wp-import/`. See [wordpress-import.md](../wordpress-import.md).
