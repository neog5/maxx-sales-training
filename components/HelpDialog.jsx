"use client";

import { useEffect, useId, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import Notice from "@/components/Notice";
import Segmented from "@/components/Segmented";
import useMutation from "@/hooks/useMutation";
import { createClient } from "@/lib/supabase/client";

const KINDS = [
  { value: "problem", label: "Report a problem" },
  { value: "question", label: "Ask an admin" },
];

// A message to the people who run the portal (help_requests, migration 024). Problems go to
// support_email (the developer), questions to the admins; replies come back by email.
// Rendered only while open; `onClose` unmounts it.
export default function HelpDialog({ onClose }) {
  const id = useId();
  const pathname = usePathname();
  const dialogRef = useRef(null);
  const messageRef = useRef(null);
  const [kind, setKind] = useState("problem");
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState(false);
  const { run, busy, error } = useMutation();

  useEffect(() => {
    dialogRef.current?.showModal();
    // showModal() focuses the first control (the choice); start in the message instead.
    messageRef.current?.focus();
  }, []);

  async function send(event) {
    event.preventDefault();
    if (!message.trim()) return;
    const saved = await run("help", () => createClient().from("help_requests").insert({ kind, message: message.trim(), page: pathname }));
    if (saved) setSent(true);
  }

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog help-dialog"
      aria-labelledby={`${id}-title`}
      onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      {sent ? (
        <div className="confirm-dialog__box">
          <p id={`${id}-title`}>Sent. You&apos;ll get a reply by email.</p>
          <div className="confirm-dialog__actions">
            <button type="button" className="tp-btn tp-btn-primary" autoFocus onClick={onClose}>Done</button>
          </div>
        </div>
      ) : (
        <form className="confirm-dialog__box" onSubmit={send}>
          <h2 id={`${id}-title`} className="help-dialog__title">Get help</h2>
          <Segmented label="What do you need?" name={`${id}-kind`} options={KINDS} value={kind} onChange={setKind} />
          <textarea
            ref={messageRef}
            className="tp-input help-dialog__message"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder={kind === "problem" ? "What happened?" : "Your question"}
            aria-label="Message"
            maxLength={4000}
            rows={5}
            required
          />
          <Notice tone="error">{error}</Notice>
          <div className="confirm-dialog__actions">
            <button type="button" className="tp-btn tp-btn-ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="tp-btn tp-btn-primary" disabled={Boolean(busy) || !message.trim()}>{busy ? "Sending…" : "Send"}</button>
          </div>
        </form>
      )}
    </dialog>
  );
}
