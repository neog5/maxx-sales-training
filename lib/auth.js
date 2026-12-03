import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { must } from "@/lib/db";
import { isAdmin } from "@/lib/roles";
import { routes } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";

const PROFILE_COLUMNS = "id, full_name, role, archived_at";

async function loadViewer() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { supabase, user: null, profile: null };
  // A failed query is an error (error.js), not "no profile": that would bounce between
  // /login and /courses, since middleware sends signed-in people away from /login.
  const profile = must(await supabase.from("profiles").select(PROFILE_COLUMNS).eq("id", user.id).maybeSingle(), "your profile");
  return { supabase, user, profile };
}

// Loads the signed-in user's profile for a page and, when `allowed` is given, sends anyone
// whose role it rejects back to their courses. Database row-level security is the real guard.
export async function requireViewer(allowed) {
  const viewer = await loadViewer();
  if (!viewer.user) redirect(routes.login);
  // Archived people keep their records but can't use the portal (the database refuses them too).
  // A signed-in account with no profile row can't use it either, and has a sign-out button there.
  if (!viewer.profile || viewer.profile.archived_at) redirect(routes.deactivated);
  if (allowed && !allowed(viewer.profile.role)) redirect(routes.courses);
  return viewer;
}

// For pages about one person: admins see anyone, others only themselves.
export async function requireSelfOrReports(personId) {
  const viewer = await requireViewer();
  if (viewer.profile.id !== personId && !isAdmin(viewer.profile.role)) redirect(routes.profile(viewer.profile.id));
  return viewer;
}

// The same check for route handlers: returns { supabase, profile } or { response } to send.
export async function requireApiViewer(allowed) {
  const viewer = await loadViewer();
  if (!viewer.user || !viewer.profile) return { response: NextResponse.json({ error: "Sign in to continue." }, { status: 401 }) };
  if (viewer.profile.archived_at || (allowed && !allowed(viewer.profile.role))) return { response: NextResponse.json({ error: "You don't have access to this." }, { status: 403 }) };
  return viewer;
}
