# Changelog

Versions follow [semantic versioning](https://semver.org): `MAJOR.MINOR.PATCH`.

- **Patch** (1.0.1): fixes, wording, small style changes.
- **Minor** (1.1.0): new features that need no action from learners or admins.
- **Major** (2.0.0): changes that break how people work today, or need a data move.

To release: bump `version` in `package.json` (`npm version patch|minor|major --no-git-tag-version`), add an entry below, merge `dev` into `main`, then tag the merge commit `vX.Y.Z` and push the tag. The version shows at the bottom of the account menu.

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
