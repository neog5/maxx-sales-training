"use client";
import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { friendlyDbError } from "@/lib/db";

// Runs one change at a time and keeps its busy and error state.
//   const { run, busy, error } = useMutation();
//   await run("save", () => supabase.from("x").update(...), { duplicate: "Name taken." });
// The action returns a Supabase result; `run` resolves to its data, or null on failure.
// Pass { refresh: true } to re-render the server component after a successful change (only
// when the page reads that data from props rather than local state), or { refresh: "always" }
// to refresh after a failure too, for changes that can be partly saved.
export default function useMutation({ refresh = false } = {}) {
  const router = useRouter();
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState("");

  const run = useCallback(async (label, action, messages) => {
    setBusy(label);
    setError("");
    let succeeded = false;
    try {
      const { data, error: actionError } = (await action()) || {};
      if (actionError) {
        setError(friendlyDbError(actionError, messages));
        return null;
      }
      succeeded = true;
      return data ?? true;
    } catch (thrown) {
      if (thrown?.name !== "AbortError") setError(thrown?.message || "Something went wrong. Please try again.");
      return null;
    } finally {
      setBusy(null);
      if (refresh === "always" || (refresh && succeeded)) router.refresh();
    }
  }, [refresh, router]);

  return { run, busy, error, setError };
}
