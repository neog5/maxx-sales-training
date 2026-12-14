# Changelog

Versions follow [semantic versioning](https://semver.org): `MAJOR.MINOR.PATCH`.

- **Patch** (1.0.1): fixes, wording, small style changes.
- **Minor** (1.1.0): new features that need no action from learners or admins.
- **Major** (2.0.0): changes that break how people work today, or need a data move.

To release: bump `version` in `package.json` (`npm version patch|minor|major --no-git-tag-version`), add an entry below, merge `dev` into `main`, then tag the merge commit `vX.Y.Z` and push the tag. The version shows at the bottom of the account menu.

## 1.2.0 — acknowledgement, audit export, more attempts

Run migrations 027–031 on the database **before** this deploys (030 and 031 change what the app reads and calls).

- **More attempts**: after the last failed attempt, the results page offers *Ask for more attempts* and *Review course material*; the learner sees "Requested · waiting for an admin", and admins approve on a review page linked from the email. The learner is emailed when approved. Needs migration 027.
- **Remind** stops at the daily email limit: it emails the people reminded longest ago first and holds the rest for the next send, instead of logging everyone as reminded when Resend refused the extra emails. Needs migration 028 on the database.
- **Automatic reminders**: everyone with unfinished required courses is emailed every 3 weeks (weekdays, 9am Eastern), at most 50 a day. Needs migration 029, then `auto_reminders` set to `on` in Vault.
- **Acknowledgement**: reading-only courses end with a tick box, "I have read and understand the information", before the certificate (as the WordPress forms did). The time is recorded and shows on the person's profile. Needs migration 030.
- **Previous portal**: certificates carried over from the previous portal say "previous portal" on the profile and certificate pages. Needs migration 031.
- **Audit CSV** on the dashboard: one line per person per course, with completed date, source, score, acknowledgement and certificate number.

## 1.1.0 — reading page fits the screen

- PDFs open showing a whole page. A zoom slider (100% in the middle), − / + in 10% steps, and the % button switches between fit width and fit page. Zoom out goes as far as a whole page needs.
- The reading page fits laptop and tablet screens without scrolling: one slim row above the reader (back, title, next step) replaces the big title and the bottom bar, and PDFs and videos take the rest of the height. Tablets show what's left as a pill that opens Progress. Phones are unchanged.
- Fixes: the page buttons overshot the page on computers; a stray horizontal scrollbar under the PDF on scaled displays.

## 1.0.2 — migration runner

- `scripts/run-migration.mjs` runs one migration on an existing database in one transaction, with `--dry-run`. No change for learners or admins.

## 1.0.1 — email design

- Every email shares one branded layout (logo band, heading, one button) that holds up in Outlook, with shorter wording. Single-course emails open the course. Needs migration 026 on the database.
- Matching password-reset email template for Supabase Auth.
- Course and progress loaders take the database key from the shell only.

## 1.0.0 — production launch

First production release at training.maxxorthoportal.com, replacing the WordPress training site.

- Courses with PDF and video material, reading checkpoints, minimum reading time, and assessments graded in the database (3 attempts, then admin approval).
- Certificates on the Maxx template.
- Required and optional courses for groups, people, or everyone; courses hidden until given.
- Admin: people, invites, groups, courses, question bank, insights, audit log, sortable tables.
- Emails through Resend: course assignments, reminders, help requests, admin alerts, with a daily-limit warning and *Save without emails*.
- WordPress courses imported; learner progress carried over on sign-up.
- Phone layouts for the reader, assessments and admin pages.
- Security: Next.js 16.4.6 with Cloudflare adapter 1.20.19; `npm audit` clean.
