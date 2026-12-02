"use client";

import Notice from "@/components/Notice";
import { confirmAction } from "@/components/ConfirmDialog";
import useMutation from "@/hooks/useMutation";
import { createClient } from "@/lib/supabase/client";

// Archives or restores a person. An archived person keeps every training record but can't
// use the portal, and no longer counts towards compliance. The database decides who may do
// this and stamps who did it and when (migration 012).
export default function ArchiveEditor({ profileId, name, archived }) {
  const { run, busy, error } = useMutation({ refresh: true });

  async function toggle() {
    const prompt = archived
      ? `Restore ${name}? They can sign in again.`
      : `Archive ${name}? They lose access. Records are kept, and you can restore them.`;
    if (!(await confirmAction(prompt, { confirmLabel: archived ? "Restore" : "Archive", danger: !archived }))) return;
    run("archive", () => createClient()
      .from("profiles")
      .update({ archived_at: archived ? null : new Date().toISOString() })
      .eq("id", profileId)
      .select("id")
      .maybeSingle()
      .then((result) => (result.data || result.error ? result : { error: { message: "The database didn’t allow this change." } })));
  }

  return (
    <div className="archive-editor">
      <button type="button" className="tp-btn tp-btn-ghost" disabled={Boolean(busy)} onClick={toggle}>
        {busy ? "Saving…" : archived ? "Restore person" : "Archive person"}
      </button>
      <Notice tone="error">{error}</Notice>
    </div>
  );
}
