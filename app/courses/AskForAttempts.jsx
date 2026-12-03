"use client";

import { useState } from "react";
import useMutation from "@/hooks/useMutation";
import { createClient } from "@/lib/supabase/client";

// On a course the learner is locked out of: emails the admins (help_requests, kind attempts).
// The database allows one request per course a day and says so if they ask again.
export default function AskForAttempts({ courseId }) {
  const { run, busy, error } = useMutation();
  const [asked, setAsked] = useState(false);

  async function ask() {
    const saved = await run("ask", () => createClient().from("help_requests").insert({ kind: "attempts", course_id: courseId }));
    if (saved) setAsked(true);
  }

  const already = /already asked/i.test(error);
  if (asked || already) return <p className="course-card__asked">Admins notified</p>;
  return (
    <>
      <button type="button" className="tp-btn tp-btn-ghost course-card__action" disabled={Boolean(busy)} onClick={ask}>
        {busy ? "Sending…" : "Ask for more attempts"}
      </button>
      {error && <p className="course-card__locked">{error}</p>}
    </>
  );
}
