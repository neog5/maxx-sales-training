# Operations

Running jobs that come up after the app is live.

## The first super admin

Sign-up is invite-only, so first invite yourself in the Supabase SQL Editor:

```sql
insert into public.invites (email) values ('you@maxxortho.com');
```

Sign up through the app with that email, then back in the SQL Editor:

```sql
update public.profiles set role = 'super_admin'
where id = (select id from auth.users where email = 'you@maxxortho.com');
```

The SQL Editor can change roles because it runs without a signed-in user. After that, change everyone else's role from their profile page. The app only offers Learner and Admin, and shows super admins as "Admin". To make another super admin, use the same SQL with their email.

## Database changes

- Schema changes go in a new numbered pair: `supabase/migrations/NNN_name.sql` and `NNN_name.undo.sql`.
- Run migrations in number order in the SQL Editor. Run them on dev first, then production, and always **before** deploying code that needs them. Four exceptions, where the old app breaks once the migration has run, so run it and deploy the matching code together: 011 (the old app can't save reading or attempts), 013 (the old app can't open course PDFs) 017 (the old app can't show certificates) and 030 (the old app can't finish a reading-only course). 014 is safe to run first: the old app ignores the new columns, but can't show videos.
- Test a migration before running it with `TEST_MIGRATIONS=supabase/migrations/NNN_name.sql npm run test:db` (see [TESTING.md](../TESTING.md)).
- Back up first (Supabase → Database → Backups, or `pg_dump` with `SUPABASE_DB_URL`).
- `requested-changes.sql` is safe to rerun. `setup.sql` is for empty projects only.
- Add tests for any new permission rule to `supabase/tests/access-rules.mjs` and run `npm run test:db`. The tests create their own users and data inside a transaction and roll it back.
- Add the migration to the list in [setup.md](setup.md).

## Emails

The database sends every email itself through [Resend](https://resend.com), using triggers and the `pg_net` extension (migrations 009, 012, 020, 023, 024): invites, course emails and reminders to learners, alerts and messages to admins, and problem reports to the developer. The full list of what goes to whom is in [Features → Emails](features.md#emails). A failure never blocks the change that triggered it.

Setup, once per Supabase project:

1. In Resend, verify the sending domain (for example `maxxorthoportal.com`) and create an API key with sending access.
2. In the SQL Editor, store the settings in Vault:

   ```sql
   select vault.create_secret('re_your_api_key', 'resend_api_key');
   select vault.create_secret('Maxx Ortho Sales Training <sales-training-alerts@maxxorthoportal.com>', 'alert_from_email');
   select vault.create_secret('https://training.maxxorthoportal.com', 'portal_url');  -- for the profile link
   select vault.create_secret('[DEV] ', 'alert_subject_prefix');                      -- dev project only
   ```

   Change one later with `vault.update_secret` or Project Settings → Vault.

3. Optional settings (migration 024):

   ```sql
   select vault.create_secret('you@maxxortho.com', 'support_email');            -- where "Report a problem" goes; comma-separate several. Empty = every super admin
   select vault.create_secret('training@maxxortho.com', 'reply_to_email');      -- where replies to invites, course emails and reminders go. Empty = the sender address
   ```

   Change `support_email` at handover to whoever maintains the app.

**All Vault settings**

| Name | Needed | What it does |
|---|---|---|
| `resend_api_key` | Yes | No email at all without it |
| `alert_from_email` | Yes | The sender, e.g. `Maxx Ortho Sales Training <sales-training-alerts@maxxorthoportal.com>` |
| `portal_url` | Yes | Links in emails (invites need it) |
| `alert_subject_prefix` | Dev only | `[DEV] ` in front of every subject |
| `support_email` | Recommended | Who gets *Report a problem* |
| `reply_to_email` | Recommended | Where learners' replies go |
| `signup_alerts` | Optional | `off` stops "New sign-up" emails |
| `course_emails` | Optional | `off` stops "New course" emails to learners |
| `auto_reminders` | Prod | `on` sends the automatic reminders every 3 weeks (migration 029). Off by default; leave it off on dev if dev and prod share a Resend account, so they don't share the daily quota |
| `reminder_days` | Optional | Days between automatic reminders (default `21`) |
| `auto_reminders_per_day` | Optional | Most automatic reminders a run (default `50`), leaving room for course emails and invites |
| `daily_email_limit` | Optional | Emails a day before the app warns (default `100`, Resend's free plan). `none` on a paid plan |

**The daily limit.** Resend's free plan sends 100 emails a day and refuses the rest. The app counts today's emails (`email_sends`) and, before a change that would go over, offers **Save without emails** (migration 025), so an admin doesn't need these switches for a one-off big change. **Remind** stops at the limit too (migration 028): it emails the people reminded longest ago first and holds the rest, who aren't logged as reminded, so sending again the next day reaches them. With about 500 learners, a full round of reminders takes several days on the free plan. Moving to a paid plan or another sender is in [Post-launch features](../post-launch-features.md#more-emails-a-day). Today's count: `select * from email_sends order by sent_on desc limit 7;`. After moving to a paid plan:

```sql
select vault.create_secret('none', 'daily_email_limit');
```

**Switching off course emails** (for example for invite week, or while moving many existing people between groups): set `course_emails` to `off`, make the changes, then set it back to `on`. Nothing is sent later for changes made while it was off.

```sql
select vault.create_secret('off', 'course_emails');                                           -- stop (first time)
select vault.update_secret((select id from vault.secrets where name = 'course_emails'), 'on'); -- restart
```

**Switching off sign-up alerts** (for an invite day): with `signup_alerts` set to `off` in Vault, nobody is emailed "New sign-up"; invites and "Out of attempts" emails still go out (migration 023). Accepted invites show who has joined.

```sql
select vault.create_secret('off', 'signup_alerts');                                           -- stop
select vault.update_secret((select id from vault.secrets where name = 'signup_alerts'), 'on'); -- restart
```

No emails are sent until `resend_api_key` is set. To check what Resend said about recent emails (kept about 6 hours):

```sql
select status_code, content from net._http_response order by created desc limit 10;
```

### The sender address

Emails come from `Maxx Ortho Sales Training <sales-training-alerts@maxxorthoportal.com>` (agreed 2 Dec 2026). `maxxorthoportal.com` is already verified in Resend, so any address on it works without DNS changes. Set it per project:

```sql
select vault.update_secret((select id from vault.secrets where name = 'alert_from_email'),
  'Maxx Ortho Sales Training <sales-training-alerts@maxxorthoportal.com>');
```

**Replies** go to the From address, so `sales-training-alerts@maxxorthoportal.com` must receive mail, or replies bounce. Resend only sends; it doesn't forward replies. Set it up once, after the launch (decided 2 Dec 2026; step 25 of the launch plan):

- If `maxxorthoportal.com` has no mailboxes yet: Cloudflare → `maxxorthoportal.com` → **Email** → **Email Routing** → enable it (Cloudflare adds its MX and SPF records), then add the custom address `sales-training-alerts` forwarding to the inbox that should get replies, and confirm that inbox from the email Cloudflare sends.
- If the domain already has mail hosting (its root has MX records for Microsoft 365, Google Workspace or similar): create `sales-training-alerts` there as a mailbox or an alias to that inbox instead. Don't turn on Email Routing, which would replace those MX records.

Resend's own records sit on `send.maxxorthoportal.com`, so either way they're unaffected. Test by replying to an invite.

## Sign-in emails (SMTP)

Supabase Auth sends the forgot-password emails itself (and sign-up confirmations, but **Confirm email** is off in production, decided 3 Dec 2026), separately from the admin alerts above. Its built-in sender only delivers to members of the Supabase organisation and only a few emails an hour, so every project that real people use needs its own SMTP server. Use Resend.

Setup, once per Supabase project:

1. **Authentication → Emails → SMTP Settings**: turn on **Custom SMTP** and enter:

   | Field | Value |
   |---|---|
   | Host | `smtp.resend.com` |
   | Port | `465` |
   | Username | `resend` |
   | Password | a Resend API key with sending access (the alerts key works, or create a separate one) |
   | Sender email | an address on the verified domain, e.g. `no-reply@maxxorthoportal.com` |
   | Sender name | `Maxx Sales Training` (dev: `[DEV] Maxx Sales Training`) |

2. **Authentication → Rate Limits**: raise *Rate limit for sending emails* if needed; Supabase starts custom SMTP at 30 an hour.
3. **Authentication → URL Configuration**: Site URL is the portal address, and Redirect URLs include `<portal>/reset-password` (dev also `http://localhost:3000/reset-password`). A missing redirect sends people to the home page instead of the reset form.
4. **Authentication → Emails → Templates → Reset Password**: subject `Reset your Maxx Sales Training password`; body: paste [email-templates/reset-password.html](email-templates/reset-password.html), which matches the portal's other emails. It uses `{{ .ConfirmationURL }}` and `{{ .SiteURL }}` (for the logo), so the Site URL in step 3 must be right.

To test, use **Forgot password?** on the sign-in page and open the emailed link in the same browser. Failed sends show under **Logs → Auth**.

## Changing the certificate template

1. Design the certificate in Canva: one template for every course, with the name, course and date areas left blank.
2. Download → **PDF Print**, and save it as `public/certificates/template.pdf`.
3. Adjust `CERTIFICATE_TEMPLATE` in `lib/certificates.js` until the text sits right. For each field it sets:
   - position as a fraction of the page from the top-left (`y` is the text baseline);
   - maximum width;
   - font size and the minimum it may shrink to;
   - font and colour.
4. Fonts can be any `.ttf` in `public/certificates/fonts/` or a built-in PDF font. The current fonts, free Google Fonts with their licences beside them, are:
   - Archivo Black for the name;
   - Alice for the course;
   - Montserrat SemiBold for the date.
5. Check a few long names and course titles, then run `npm test` (the certificate tests render the template and check fitting and positions).

Existing certificates are drawn fresh from the template each time they're opened, so a new design applies to old certificates too. The text on them (name, course, date, number) never changes.

## Common admin requests

| Request | How |
|---|---|
| Someone is out of attempts | Their profile → *Locked assessments* → **Allow 3 more attempts** (admins). They can also press *Ask for more attempts*, which emails the admins |
| Chase people who haven't finished | Dashboard → pick a group or filter → **Remind {n} not compliant**, or a profile → **Remind**. Once per person per 20 hours, and no more than today's email limit; send again the next day for anyone held |
| See messages sent from *Get help* | They arrive by email; all of them: `select h.created_at, p.full_name, h.kind, h.message, h.page from help_requests h join profiles p on p.id = h.user_id order by h.created_at desc;` |
| See who was reminded | `select r.sent_at, p.full_name, r.course_count, r.sent_by is null as automatic from training_reminders r join profiles p on p.id = r.user_id order by r.sent_at desc;` |
| Check the automatic reminders ran | `select start_time, status, return_message from cron.job_run_details where jobid = (select jobid from cron.job where jobname = 'training-reminders') order by start_time desc limit 10;` |
| An email didn't arrive | `select created, status_code, content from net._http_response order by created desc limit 20;` (kept about 6 hours), then Resend → Emails |
| Retire a course | Course Overview → **Archive**. Records are kept; it leaves everyone's requirements. |
| Delete a course created by mistake | Super admin, course Overview → **Delete** (only if nobody has started it) |
| Make someone an admin | Their profile → role → Admin → **Save role** |
| Show a course to one distributor group only | Course Overview → *Only the groups and people you give it to* → add the group under **Given to** (Required or Optional) |
| Someone changed their name | They can't edit it in the app yet; update `profiles.full_name` in the SQL Editor. Existing certificates keep the old name. |
| Remove a person | Not possible in the app. In Supabase it only works if they have no training records. Otherwise leave the account; removing them from groups and assignments takes them out of compliance. |
| See who changed group memberships or roles | `select * from audit_log where entity_type in ('group','group_member','profile') order by created_at desc;` |
| A PDF is too large for AI suggestions | Compress it to under 5 MiB, or set `OPENROUTER_PDF_ENGINE=mistral-ocr` (paid) |
| Find unused files in storage | Migration 010 has a commented-out query for orphaned files |
