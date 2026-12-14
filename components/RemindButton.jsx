"use client";

import { useState } from "react";
import { confirmAction } from "@/components/ConfirmDialog";
import Notice from "@/components/Notice";
import useMutation from "@/hooks/useMutation";
import { plural } from "@/lib/format";
import { createClient } from "@/lib/supabase/client";

// Emails each person the required courses they haven't finished (send_training_reminders in
// migrations 024, 028). Nobody gets a second reminder within 20 hours, and a send stops at today's
// email limit; the result says who was skipped or held.
export default function RemindButton({ personIds, label = "Remind", className = "" }) {
  const { run, busy, error } = useMutation();
  const [result, setResult] = useState("");
  const count = personIds.length;

  async function remind() {
    setResult("");
    const supabase = createClient();
    const who = count === 1 ? "this person" : plural(count, "person", "people");
    // Say up front if today's email limit (migration 025) won't cover everyone.
    let note = "";
    const { data: today } = await supabase.rpc("email_preview");
    if (today?.daily_limit) {
      const left = Math.max(0, today.daily_limit - today.sent_today);
      if (count > left) note = ` Only ${left} more ${left === 1 ? "email" : "emails"} can go out today; press Remind again on the next days for the rest.`;
    }
    if (!(await confirmAction(`Email ${who} their unfinished courses?${note}`, { confirmLabel: "Send" }))) return;
    const data = await run("remind", () => supabase.rpc("send_training_reminders", { p_user_ids: personIds }));
    if (!data) return;
    const parts = [`Sent ${data.sent}.`];
    if (data.recent) parts.push(`${data.recent} already reminded today.`);
    if (data.held) parts.push(`${data.held} not sent yet (daily email limit). Press Remind again tomorrow to send the next batch.`);
    setResult(parts.join(" "));
  }

  return (
    <span className={`remind-button ${className}`.trim()}>
      <button type="button" className="tp-btn tp-btn-ghost" disabled={count === 0 || Boolean(busy)} onClick={remind}>
        {busy ? "Sending…" : label}
      </button>
      <Notice tone="error">{error}</Notice>
      <Notice tone="success">{result}</Notice>
    </span>
  );
}
