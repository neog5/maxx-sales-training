"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

// "Are you sure?" inside the app, instead of the browser's window.confirm() / prompt(): those
// popups look out of place on phones and some browsers (like the in-app browser) never show
// them, so the action silently didn't happen. A centred box on bigger screens, a bottom sheet
// on phones.
//
//   if (!(await confirmAction("Remove this PDF?", { confirmLabel: "Remove", danger: true }))) return;
//
// `typeToConfirm` adds a box the person must type that text into (case-insensitive) before the
// action button works, for things that can't be undone. Resolves true for the action button,
// false for Cancel, Esc or a tap outside.
export function confirmAction(message, { confirmLabel = "OK", cancelLabel = "Cancel", danger = false, typeToConfirm = "" } = {}) {
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const opener = document.activeElement;
    let done = false;
    function close(answer) {
      if (done) return;
      done = true;
      root.unmount();
      host.remove();
      opener?.focus?.();
      resolve(answer);
    }
    root.render(<ConfirmDialog message={message} confirmLabel={confirmLabel} cancelLabel={cancelLabel} danger={danger} typeToConfirm={typeToConfirm} onClose={close} />);
  });
}

// A native modal <dialog>: top layer, inert page behind, focus kept inside, Esc fires `cancel`.
function ConfirmDialog({ message, confirmLabel, cancelLabel, danger, typeToConfirm, onClose }) {
  const id = useId();
  const dialogRef = useRef(null);
  const confirmRef = useRef(null);
  const inputRef = useRef(null);
  const [typed, setTyped] = useState("");
  const ready = !typeToConfirm || typed.trim().toUpperCase() === typeToConfirm.toUpperCase();

  useEffect(() => {
    dialogRef.current?.showModal();
    (inputRef.current || confirmRef.current)?.focus();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      role="alertdialog"
      aria-labelledby={`${id}-action`}
      aria-describedby={`${id}-message`}
      onCancel={(event) => { event.preventDefault(); onClose(false); }}
      // Browsers may close on Esc without a cancelable `cancel`; still answer false.
      onClose={() => onClose(false)}
      // The dialog fills the screen; a tap on it (not the box) is a tap outside.
      onClick={(event) => { if (event.target === event.currentTarget) onClose(false); }}
    >
      <form className="confirm-dialog__box" onSubmit={(event) => { event.preventDefault(); if (ready) onClose(true); }}>
        <p id={`${id}-message`}>{message}</p>
        {typeToConfirm && (
          <input ref={inputRef} className="tp-input confirm-dialog__input" value={typed} onChange={(event) => setTyped(event.target.value)}
            placeholder={typeToConfirm} aria-label={`Type ${typeToConfirm} to confirm`} autoComplete="off" spellCheck={false} />
        )}
        <div className="confirm-dialog__actions">
          <button type="button" className="tp-btn tp-btn-ghost" onClick={() => onClose(false)}>{cancelLabel}</button>
          <button ref={confirmRef} id={`${id}-action`} type="submit" className={`tp-btn ${danger ? "tp-btn-danger-solid" : "tp-btn-primary"}`} disabled={!ready}>{confirmLabel}</button>
        </div>
      </form>
    </dialog>
  );
}
