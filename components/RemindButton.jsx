"use client";

import { useState } from "react";
import { confirmAction } from "@/components/ConfirmDialog";
import Notice from "@/components/Notice";
import useMutation from "@/hooks/useMutation";
import { plural } from "@/lib/format";
import { createClient } from "@/lib/supabase/client";

// Emails each person the required courses they haven't finished (send_training_reminders in
// migration 024). Nobody gets a second reminder within 20 hours; the result says so.
export default function RemindButton({ personIds, label = "Remind", className = "" }) {
  const { run, busy, error } = useMutation();
  const [result, setResult] = useState("");
  const count = personIds.length;

  async function remind() {
    setResult("");
    const who = count === 1 ? "this person" : plural(count, "person", "people");
    if (!(await confirmAction(`Email ${who} their unfinished courses?`, { confirmLabel: "Send" }))) return;
    const data = await run("remind", () => createClient().rpc("send_training_reminders", { p_user_ids: personIds }));
    if (!data) return;
    const parts = [`Sent ${data.sent}.`];
    if (data.recent) parts.push(`${data.recent} already reminded today.`);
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
