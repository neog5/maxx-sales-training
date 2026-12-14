"use client";

import Notice from "@/components/Notice";
import useMutation from "@/hooks/useMutation";
import { MAX_ATTEMPTS } from "@/lib/attempts";
import { createClient } from "@/lib/supabase/client";

// Gives a fresh set of attempts. The page reloads its data after, so it then shows "left".
// The database refuses a second approval while attempts are left (migration 027).
export default function ApproveAttempts({ personId, courseId, viewerId }) {
  const { run, busy, error } = useMutation({ refresh: true });

  function approve() {
    run("approve", () => createClient().from("attempt_unlocks").insert({ user_id: personId, course_id: courseId, granted_by: viewerId }));
  }

  return (
    <>
      <button type="button" className="tp-btn tp-btn-primary attempt-request__approve" disabled={Boolean(busy)} onClick={approve}>
        {busy ? "Approving…" : `Allow ${MAX_ATTEMPTS} more attempts`}
      </button>
      <Notice tone="error">{error && `Couldn’t approve: ${error}`}</Notice>
    </>
  );
}
