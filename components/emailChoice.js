"use client";

import { confirmAction } from "@/components/ConfirmDialog";
import { plural } from "@/lib/format";

// Before a change that emails people: if it would take today's emails over the daily limit
// (Resend's free plan: 100), offer to save it without emailing (email_preview, migration 025).
// `preview` is email_preview's arguments; `extra` adds emails the preview can't know about
// (invites). Resolves true to email as normal, false to save without emails, null to cancel.
// Write the answer as `send_emails` with the change.
export async function emailChoice(supabase, preview = {}, extra = 0) {
  const { data, error } = await supabase.rpc("email_preview", preview);
  // If the check itself fails, don't block the change; it emails as before.
  if (error || !data) return true;
  const people = data.people + extra;
  const limit = data.daily_limit;
  if (!limit || people === 0 || data.sent_today + people <= limit) return true;
  const left = Math.max(0, limit - data.sent_today);
  const save = await confirmAction(
    `This would email ${plural(people, "person", "people")}, but only ${left} more ${left === 1 ? "email" : "emails"} can go out today. Save it without emails and let them know yourself?`,
    { confirmLabel: "Save without emails" }
  );
  return save ? false : null;
}
