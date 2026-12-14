# Testing

How the training portal is tested: what runs automatically, and the manual test cases to walk through before a release.

## Automated tests

| Command | What it checks | Needs |
|---|---|---|
| `npm test` | Logic tests: compliance status, attempt limit, role permissions, certificates, question-suggestion validation, CSV export | Nothing |
| `npm run test:db` | Database access rules, reading checks and grading, run as real signed-in learner / admin / super admin users | `SUPABASE_DB_URL` in `.env.local` |
| `npm run build` | The app compiles | `.env.local` |
| `npm run check` | `npm run lint` + `npm test` + `npm run build` | `.env.local` |

`npm run test:db` creates its own test users and courses inside one database transaction and always rolls it back, so it leaves nothing behind. It covers:

- New sign-ups become learners, with their email copied to the profile.
- Only admins change roles; only super admins grant or remove super admin.
- Learners see only themselves and can't edit anything; admins read everyone's records. The old manager role can't be given.
- Archiving stamps the real actor (it can't be forged), blocks new reading sessions and quiz attempts, and is written to the audit log.
- Admins can't delete courses; super admins can, but only courses with no training records. People with records can't be deleted.
- The audit log is append-only and readable only by admins.
- Training groups and assignments are admin-only; each assignment targets exactly one group or person; the actor is stamped.
- `required_courses()` gives admins everyone's required courses, expanded through groups, and learners only their own.
- Watchlists are private to their creator; nobody else, not even a super admin, can see or change them.
- Reading checkpoints come without answers, are checked by the database, and keep the same set when the reading is reopened. The reading can't finish until every checkpoint is right and the minimum time has passed. Learners can't create, backdate or finish reading sessions themselves.
- Assessments need a finished reading and come without answers. The database grades them: a wrong mandatory question fails, and every question needs a valid answer. Nobody can read an unsubmitted attempt's questions, edit an attempt, or submit someone else's. Passing issues the certificate, dated by the server.
- The attempt limit: three failed attempts, then an admin approves more; passing resets it.
- Reading-only courses issue one certificate, only after the reading time.
- Invites are admin-only; signing up uses the invite and joins its training group; used invites can't be withdrawn. (Refusing an uninvited sign-up is manual case A8: the test user can't act as Supabase Auth.)
- Archived people see nothing but their own profile row, can't read or take courses, aren't required to complete anything, and hold no role; only admins archive, only super admins archive admins, nobody archives themselves; restoring gives it all back.
- Course files are private: only people who can open the course can read its PDF or video; archived people can't.
- Who can see a course: new courses are hidden from everyone but admins and can't be opened; giving one to a group as optional shows it to the members without making it required; switching it to required counts it and is logged; learners can't change who sees a course or give it to themselves; taking it away leaves only the title for someone with history; *everyone* shows it to all unless it's a draft.

To test a migration **before** it's on the database, apply it inside the test transaction; it's rolled back with everything else:

```bash
TEST_MIGRATIONS=supabase/migrations/011_server_side_grading.sql npm run test:db
```

This briefly locks the tables the migration changes, so the dev site may pause for the minute the tests take.

## Manual test cases

Run against the dev site or `npm run dev`. You need four accounts: **super admin**, **admin**, and two **learners** in different training groups (for example Titan Distributors and Normal Distributors). Set roles from each person's profile page (signed in as the super admin).

Result key: ✅ pass · ❌ fail · ⏭ not run.

### A. Sign-in and roles

| ID | As | Steps | Expected |
|---|---|---|---|
| A1 | New user | Sign up with a new email | Lands on Courses; profile menu shows "Learner" |
| A2 | Learner | Open `/admin` | Redirected to Courses; no Admin link in the top bar |
| A4 | Admin | Open Admin | Tabs: Dashboard, People, Training groups, Courses, Insights |
| A5 | Admin | Open a learner's profile → role options | Learner and Admin only; "Super admin" and "Manager" aren't offered |
| A6 | Super admin | Open an admin's profile → role options | "Super admin" is offered |
| A7 | Any | Open your own profile | No role editor for yourself |
| A8 | Visitor | Create an account with an email nobody invited | Refused: "This email address hasn't been invited yet" |
| A9 | Admin | People → Invite people → paste a new email, one that already has an account, and "abc" → pick a training group → Send invites | The new email is listed as waiting; the other two are reported and skipped |
| A10 | Visitor | Create an account with the invited email | Account created; the person is in the chosen training group; the invite is no longer listed |
| A11 | Admin | Invite an email, then Withdraw it | Gone from the list; that email can't sign up |
| A12 | Admin | A learner's profile → Archive person → confirm | "Archived <date> by <you>" notice; the person is gone from the Dashboard and pickers, and is on People only under the Archived status |
| A13 | Archived person | Sign in | "Your account is deactivated" page with Sign out; `/courses` and `/profile/<id>` lead back to it |
| A14 | Admin | The archived profile → Restore person | They can sign in again and count towards compliance |
| A15 | Admin | Open another admin's profile | No Archive button (super admins see it) |

### B. Courses

| ID | As | Steps | Expected |
|---|---|---|---|
| B1 | Admin | Courses → Add course; attach a PDF; set suggestions to 2 reading / 4 main | Blocked: a new course needs 3–10 reading and 5–30 main |
| B2 | Admin | Same with 3 reading / 5 main | Course created; lands on the course's Questions tab and suggestions start |
| B3 | Admin | Questions tab → "Generate" with 0 reading / 2 main | Allowed; 2 suggestions appear (no True/False required) |
| B4 | Admin | Questions tab → set both counts to 0 | Generate button is disabled |
| B5 | Admin | Overview → edit title and passing score → Save | Saved; History shows "Updated title, passing score" |
| B5a | Admin | Add a course | "Who can see this course" starts on *Only the groups and people you give it to*; the Courses list shows it as "Nobody yet" |
| B5b | Admin | Course Overview → *Everyone with an account* | Asks to confirm; Courses list shows "Everyone"; History shows "Updated who can see it" |
| B5c | Admin | Course Overview → *Nobody yet (draft)* | Courses list shows "Draft"; learners it's given to no longer see it |
| B6 | Admin | Overview → Archive course → confirm | Course moves to "Archived courses" with "by <you>" and date; History shows "Archived the course" |
| B7 | Admin | Open the archived course | Details, assignments and Questions are read-only; Restore is offered |
| B8 | Learner | Open the archived course's read/quiz URL directly | "This course has been archived" page; past results still on profile |
| B9 | Admin | Restore the course | Back under current courses; learners see it again |
| B10 | Admin | Look for "Delete course" | Not shown (super admin only) |
| B11 | Super admin | Delete a course with attempts | Button disabled: "has training records… archive it instead" |
| B12 | Super admin | Delete a brand-new course with no records; type the code | Deleted; gone from the list |
| B13 | Admin | Old link `/admin/questions?course=<id>` | Redirects to that course's Questions tab |

### C. Training groups and assignments

| ID | As | Steps | Expected |
|---|---|---|---|
| C1 | Admin | Training groups → create "Test group" | Appears in the list, selected |
| C2 | Admin | Add people: type part of a name | Matching people listed with emails |
| C3 | Admin | Tick 3 people → "Add 3" | All three appear under Members |
| C4 | Admin | "Or paste a list of emails" → paste 2 real emails + 1 fake | The 2 are selected; the fake is reported as not found |
| C5 | Admin | Search for a word that matches many people → "Select all N" | All matches selected |
| C6 | Admin | Remove one member | Removed from the list |
| C7 | Admin | Add 2 courses to the group, one Required and one Optional | Both listed with their setting; the group card on the Dashboard counts only the required one |
| C8 | Admin | Course Overview → add a training group and one individual person | Both show under "Given to" with a Required / Optional menu |
| C9 | Admin | Profile of a member → Required training | Lists the group's courses (labelled "Test group") and the individual one (labelled "Assigned individually") |
| C10 | Admin | Profile → "Add new ones as: Optional" → give a course | Listed under "Optional courses"; switching it to Required moves it to the required list |
| C10a | Titan learner / Normal learner | Courses page, after giving a hidden course to Titan Distributors only | The Titan learner sees it; the Normal learner doesn't, and its read URL says it isn't available |
| C11 | Admin | Delete "Test group" | Gone; its members no longer need its courses |

### D. Dashboard

| ID | As | Steps | Expected |
|---|---|---|---|
| D1 | Admin | Open Dashboard | Cards: Everyone + each training group with compliant/assessed counts; table shows completed/assigned per person |
| D2 | Admin | Click a training-group card | Table filters to that group; counts on the status buttons update |
| D3 | Admin | Status buttons: Not compliant / Compliant / Nothing assigned | Table filters correctly |
| D4 | Admin | Search by name, then by email | Both find the person |
| D5 | Admin | Export CSV | File downloads with Name, Role, Training groups, Completed, Assigned, Status for the filtered rows |
| D5a | Admin | Audit CSV | File downloads one line per person per course for the filtered rows, with Completed, Source, Score, Acknowledged, Certificate |
| D6 | Admin | Click each column title on the Dashboard, then again | Sorts by that column, then reverses; people with no value stay at the bottom |
| D7 | Admin | Same on Courses, the Insights attempt log and a profile's attempts | Each sorts the same way |
| D8 | Admin (with no courses given to them) | Open Courses (the learner page) | Only courses open to everyone or already started show, not every course |
| D9 | Learner with 3 failed attempts on a course | Open Courses | That course shows **Locked**, "Out of attempts", **Ask for more attempts**, and its main button opens the material |

### E. Learner experience

| ID | As | Steps | Expected |
|---|---|---|---|
| E1 | Learner | Courses page | "Required courses" lists required courses; optional ones and courses open to everyone under "Other courses"; nothing else |
| E2 | Learner | Start a required course → read → pass checkpoints → pass the quiz | Course shows Passed; Dashboard shows them compliant once all required courses are passed |
| E3 | Learner | Own profile | Required training with ✓ for passed courses; own training groups listed |
| E4 | Learner | Open a course's reading | The PDF loads (through a signed link) |
| E5 | Visitor | Open a deck's old public address (`…/object/public/course-pdfs/…`) in a private window | Refused |
| E6 | Admin | Course Overview → a deck's **Open** button; Questions → Generate | The PDF opens in a new tab; suggestions are generated |

### G. Emails, reminders and help (migration 024)

Use real inboxes you can read. Check Resend → Emails if something doesn't arrive.

| ID | As | Steps | Expected |
|---|---|---|---|
| G1 | Admin | Give a hidden course to a person who doesn't have it | They get **New course: <title>** with a *Start the course* button that opens Courses |
| G2 | Admin | Add a person to a group that has 2 courses they don't have | One email, **2 new courses for you**, listing both |
| G3 | Admin | Give a course to a group where one member already passed it and one already had it directly | Neither of them is emailed; the others are |
| G4 | Admin | Switch a person's optional course to Required | **New course: <title>** |
| G5 | Admin | Set the course to Draft, give it to someone, then switch it back on | No email while it's a draft; one email when it's switched on |
| G6 | Admin | Invite 3 addresses at once | 3 invite emails; one request in `net._http_response` |
| G7 | Admin | Dashboard → Not compliant → **Remind N not compliant** → Send | Each gets **Reminder: N courses to finish** listing only unfinished required courses; "Sent N." |
| G8 | Admin | Send the same reminder again | "Sent 0. N already reminded today."; no emails |
| G8c | Developer | Vault `auto_reminders` = `on`, `reminder_days` = `0`, then `select public.send_scheduled_reminders();` | Everyone with unfinished required courses (up to 50) gets **Reminder: …**; running it again sends nothing. Remove both secrets afterwards (migration 029) |
| G8b | Admin | Set `daily_email_limit` to `1` in Vault, then remind 2 people who haven't been reminded today | The confirm says only 1 more email can go out today; then "Sent 1. 1 not sent yet (daily email limit)…"; one email. Remove the secret afterwards (migration 028) |
| G9 | Learner | Initials → **Get help** → Report a problem → Send | "Sent." The `support_email` inbox gets **Problem reported**; replying reaches the learner |
| G10 | Learner | **Get help** → Ask an admin | Admins get **Question: <name>** |
| G11 | Learner out of attempts | Locked course → **Ask for more attempts**, then again after reloading | Admins get **More attempts requested**; the second time shows "Admins notified" and sends nothing |
| G12 | Learner | Send 6 *Get help* messages within an hour | The 6th says "Too many messages. Try again in an hour." |
| G13 | Admin | Invite people with **Email invites** unticked | "Added N people without emailing" with the sign-up link; listed as "not emailed"; no email arrives; they can still sign up |
| G14 | Admin | With `daily_email_limit` set to `1` in Vault, give a course to a group of 3 new people | Asked first; **Save without emails** gives the course and sends nothing; **Cancel** changes nothing. Remove the setting afterwards |
| G15 | Admin | Same limit, add 3 people to a group that has courses | Same question before they're added |

### F. Layout

| ID | As | Steps | Expected |
|---|---|---|---|
| F1 | Admin | Dashboard, a course page and Training groups at phone width | No sideways scrolling; group cards two per row; pickers usable |

## Results

See [TEST-RESULTS.md](TEST-RESULTS.md) for the latest run.
