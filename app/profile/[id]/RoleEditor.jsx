"use client";

import { useState } from "react";
import useMutation from "@/hooks/useMutation";
import { createClient } from "@/lib/supabase/client";
import { ROLE_LABELS } from "@/lib/roles";

export default function RoleEditor({ profileId, initialRole, roles }) {
  const [role, setRole] = useState(initialRole);
  const [savedRole, setSavedRole] = useState(initialRole);
  const [saved, setSaved] = useState(false);
  const { run, busy, error } = useMutation({ refresh: true });

  async function saveRole() {
    setSaved(false);
    const data = await run("role", async () => {
      const result = await createClient().from("profiles").update({ role }).eq("id", profileId).select("role").maybeSingle();
      // Row-level security turns a change you may not make into "no rows", not an error.
      if (!result.error && !result.data) throw new Error("You can’t change this role.");
      return result;
    }, { fallback: "The role couldn’t be updated. Try again." });
    if (!data) return;
    setRole(data.role);
    setSavedRole(data.role);
    setSaved(true);
  }

  const saving = Boolean(busy);
  return (
    <div>
      <div className="role-editor">
        <select className="tp-input" aria-label="User role" value={role} onChange={(event) => setRole(event.target.value)}>
          {roles.map((value) => <option key={value} value={value}>{ROLE_LABELS[value]}</option>)}
        </select>
        <button type="button" className={`tp-btn tp-btn-primary${!saving && role === savedRole ? " is-unchanged" : ""}`} disabled={saving || role === savedRole} onClick={saveRole}>
          {saving ? "Saving…" : "Save role"}
        </button>
      </div>
      <div className="role-editor__status" role="status">{error || (saved ? "Role updated." : "")}</div>
    </div>
  );
}
