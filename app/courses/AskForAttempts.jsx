"use client";

import { useState } from "react";
import LocalDate from "@/components/LocalDate";
import useMutation from "@/hooks/useMutation";
import { ASK_AGAIN_AFTER_MS } from "@/lib/attempts";
import { createClient } from "@/lib/supabase/client";

// On a course the learner is locked out of: emails the admins (help_requests, kind attempts).
// askedAt: their open request (openRequest() in lib/attempts), so a reload still shows it.
// The database allows one request per course a day, so "Ask again" shows only after that.
// primary: the main button on the page (results), not a secondary one (course card).
export default function AskForAttempts({ courseId, askedAt: initialAskedAt = null, primary = false }) {
  const { run, busy, error } = useMutation();
  const [askedAt, setAskedAt] = useState(initialAskedAt);
  // Read once: Date.now() in render would differ between server and browser.
  const [now] = useState(() => Date.now());

  async function ask() {
    const saved = await run("ask", () => createClient().from("help_requests").insert({ kind: "attempts", course_id: courseId }));
    if (saved) setAskedAt(new Date().toISOString());
  }

  const already = /already asked/i.test(error);
  const canAskAgain = askedAt && !already && now - new Date(askedAt).getTime() > ASK_AGAIN_AFTER_MS;

  if (askedAt || already) {
    return (
      <div className="ask-attempts__asked">
        <p className="course-card__asked">
          {askedAt ? <>Requested <LocalDate value={askedAt} /></> : "Requested"} · waiting for an admin
        </p>
        {canAskAgain && (
          <button type="button" className="ask-attempts__again" disabled={Boolean(busy)} onClick={ask}>
            {busy ? "Sending…" : "Ask again"}
          </button>
        )}
        {error && !already && <p className="course-card__locked">{error}</p>}
      </div>
    );
  }
  return (
    <>
      <button type="button" className={`tp-btn ${primary ? "tp-btn-primary" : "tp-btn-ghost"} course-card__action`} disabled={Boolean(busy)} onClick={ask}>
        {busy ? "Sending…" : "Ask for more attempts"}
      </button>
      {error && <p className="course-card__locked">{error}</p>}
    </>
  );
}
