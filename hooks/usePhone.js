"use client";
import { useSyncExternalStore } from "react";

// Matches the phone breakpoint in learner.css (max-width: 680px). False while rendering on the
// server, so phone-only layouts switch in right after the page loads.
const QUERY = "(max-width: 680px)";

function subscribe(onChange) {
  const media = window.matchMedia(QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export default function usePhone() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => false);
}
