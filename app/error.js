"use client";

import { startTransition } from "react";
import { useRouter } from "next/navigation";

// Shown when a page fails to load its data (see lib/db.js `must`). In production Next.js
// replaces server error messages with a generic one, so the text here is fixed; the digest
// matches the server log entry. Trying again re-fetches the page's data from the server.
export default function ErrorPage({ error, reset }) {
  const router = useRouter();

  function retry() {
    startTransition(() => {
      router.refresh();
      reset();
    });
  }

  return (
    <main className="tp-page tp-page-narrow error-page">
      <div className="tp-card error-page__card" role="alert">
        <h1 className="tp-display">We couldn’t load this page.</h1>
        <p>Please try again in a moment.{error?.digest && <small> Reference: {error.digest}</small>}</p>
        <button type="button" className="tp-btn tp-btn-primary" onClick={retry}>Try again</button>
      </div>
    </main>
  );
}
