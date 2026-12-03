# Handover guide

Start here if you're taking over the Maxx Orthopedics Sales Training portal, or handing it over. It says what the app is, which outside services it depends on, where every secret lives, what to transfer, and where the detailed docs are.

Fill in the blanks marked *(fill in)* before handing over.

## What it is

A training portal for Maxx Orthopedics sales reps and distributors at https://training.maxxorthoportal.com. Learners read course PDFs and videos with reading questions along the way, pass an assessment and get a certificate. Admins build courses, give them to training groups or people, and track who is compliant. It replaced the old WordPress (LearnDash) site; finished WordPress courses carry over when people sign up ([WordPress import](wordpress-import.md)).

- **Code:** https://github.com/neog5/maxx-sales-training. `main` is production, `dev` is the dev site. Each push deploys.
- **Stack:** Next.js 16 on Cloudflare Workers, Supabase (Postgres, Auth, Storage), Resend for email, OpenRouter for AI question suggestions. Plain JavaScript and CSS. See [Architecture](developer/architecture.md).
- **The important idea:** the database is the real access control and does all the grading, record keeping and emailing (row-level security, functions and triggers in `supabase/migrations/`). The pages mostly display things and call it. Read [Data model](developer/data-model.md) and [Security](developer/security.md) before changing anything that touches training records.

## Accounts and services

Everything the portal needs to keep running. Each should belong to a company account or a company email, not a person's private one.

| Service | Used for | Where | Account owner |
|---|---|---|---|
| GitHub | Code; Cloudflare builds from it | `neog5/maxx-sales-training` | *(fill in)* |
| Cloudflare | Hosting (Workers `maxx-sales-training`, `maxx-sales-training-dev`), the `maxxorthoportal.com` DNS zone, Access for the dev site, email routing for replies | dash.cloudflare.com | *(fill in)* |
| Supabase, production | Database, sign-in, files (Pro plan) | business account project | *(fill in)* |
| Supabase, dev | Test database for the dev site | current project | *(fill in)* |
| Resend | Sending every email; SMTP for sign-in emails | resend.com, domain `maxxorthoportal.com` | *(fill in)* |
| OpenRouter | AI question suggestions (paid key on production) | openrouter.ai | *(fill in)* |
| Domain registrar | `maxxorthoportal.com` registration and renewal | *(fill in)* | *(fill in)* |

Monthly costs and renewal dates: *(fill in)*.

## Where the secrets are

Nothing secret is in the repository. `.env.local` is only on a developer's machine and is never committed.

| Secret | Lives in | Used by |
|---|---|---|
| Supabase URL and anon key | Cloudflare Worker build variables | The app (public by design; row-level security protects the data) |
| `OPENROUTER_API_KEY` | Cloudflare Worker runtime secret | The AI suggestions API route |
| Resend API key, sender, portal URL, support address | Supabase Vault (Project Settings → Vault) | Database emails; see [all Vault settings](developer/operations.md#emails) |
| Resend SMTP password | Supabase → Authentication → SMTP | Password reset emails (sign-up confirmation is off in production) |
| Supabase service-role key, database password | Supabase dashboard only | Never used by the app. Only for one-off scripts run from a shell (WordPress import), never saved to a file |

## Who can do what in the app

- **Learner**: takes courses. Everyone starts as a learner.
- **Admin**: everything about courses, groups, people and reminders, except deleting courses and managing other admins.
- **Super admin**: also deletes courses with no records, archives admins and makes super admins. Keep two, so one can always fix the other's account.

Sign-up is invite-only. The very first super admin is made with SQL ([Operations](developer/operations.md#the-first-super-admin)).

There's deliberately **no master login** (one shared account, or a way to sign in as someone else). Admins can already see any person's courses, attempts with their answers, and certificates from the profile page, and every change is logged under the admin who made it. A shared login would break that audit trail, and "sign in as" would let anyone with it take assessments in someone's name. To see the learner's view, invite a test account (e.g. `you+test@maxxortho.com`) and give it the same groups. If a password is lost, the person uses **Forgot password?**; if their email changed, update it in Supabase → Authentication → Users.

## Handover checklist

When the person maintaining the app changes:

1. **Accounts.** Transfer ownership (or add the new maintainer as owner, then remove the old one) on GitHub, Cloudflare, both Supabase projects, Resend and OpenRouter. Update the table above.
2. **Keys.** Rotate what the old maintainer had: a new Resend API key (Vault `resend_api_key` and the Supabase SMTP password), a new OpenRouter key (Cloudflare secret), the Supabase database password. Delete the old keys.
3. **Problem reports.** Point `support_email` in the production Vault at the new maintainer ([Operations](developer/operations.md#emails)):

   ```sql
   select vault.update_secret((select id from vault.secrets where name = 'support_email'), 'new.person@maxxortho.com');
   ```

4. **Super admin.** Make the new maintainer a super admin in the app (or with SQL), then archive the old maintainer's account, or set it to Learner if they keep training.
5. **Dev site access.** Update the Cloudflare Access group `Training portal – dev testers`.
6. **Walk through** [Deployment](developer/deployment.md) (how a release goes out) and [Operations](developer/operations.md) (routine jobs) together once.

## Routine jobs

| Job | Where |
|---|---|
| Release a change | Merge into `dev`, check the dev site, then merge `dev` into `main`. [Before every release](developer/deployment.md#before-every-release) |
| Change the database | New numbered migration with an undo file, tested with `npm run test:db`, run on dev then production before the code. [Database changes](developer/operations.md#database-changes) |
| Someone can't get in, is out of attempts, changed their name, left the company | [Common admin requests](developer/operations.md#common-admin-requests) |
| A problem report arrives | It's an email to `support_email`, with the page the person was on; reply to it to reach them. All reports: `select * from help_requests where kind = 'problem' order by created_at desc;` |
| An email didn't arrive | [Common admin requests](developer/operations.md#common-admin-requests), then Resend → Emails |
| Change the certificate design | [Changing the certificate template](developer/operations.md#changing-the-certificate-template) |
| Back up | Supabase Pro takes daily backups (Database → Backups, kept 7 days). Before a risky change, also take a `pg_dump` |
| Watch for errors | Cloudflare → Workers → `maxx-sales-training` → Logs (observability is on); Supabase → Logs; Resend → Emails |

## Known limits and what's next

- **Open security points** accepted for launch: [Security → Still open](developer/security.md#still-open).
- **Agreed for after launch:** [Post-launch features](post-launch-features.md) (phone slide viewer, moving AI suggestions off OpenRouter).
- **No in-app inbox.** *Get help* messages and reminders are email only; there's no screen listing them.
- **Removing a person** with training records isn't possible: archive them instead.
- **Free Cloudflare plan:** 10 ms of CPU per request. Error 1102 in the logs means it's time for the Paid plan ([limits](developer/deployment.md#platform-limits-to-keep-in-mind)).

## All documentation

| For | Read |
|---|---|
| Learners | [Learner guide](user-guide/learners.md) |
| Admins | [Admin guide](user-guide/admins.md) |
| A new developer | [Local setup](developer/setup.md), then [Architecture](developer/architecture.md), [Data model](developer/data-model.md), [How the features work](developer/features.md) |
| Running it | [Deployment](developer/deployment.md), [Operations](developer/operations.md), [Security](developer/security.md) |
| Testing | [Testing](TESTING.md) |
