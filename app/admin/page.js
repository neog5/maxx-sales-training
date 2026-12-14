import { requireViewer } from "@/lib/auth";
import { COMPLIANCE_STATUSES, buildComplianceReport } from "@/lib/compliance";
import { fetchAll, must } from "@/lib/db";
import { fetchPeople } from "@/lib/queries";
import { isAdmin } from "@/lib/roles";
import AdminPage from "./AdminPage";
import ComplianceDashboardClient from "./ComplianceDashboardClient";

export default async function AdminDashboardPage({ searchParams }) {
  const { group, status } = await searchParams;
  const { supabase, profile } = await requireViewer(isAdmin);

  // Who must complete what comes from required_courses(), which expands groups in the
  // database. The cards filter by training group. (Watchlists were removed from the app on
  // 2026-11-27; their tables are unused.)
  const [people, requiredPairs, courses, attempts, groups, memberships, certificates] = await Promise.all([
    fetchPeople(supabase),
    fetchAll(() => supabase.rpc("required_courses").order("user_id").order("course_id"), "required courses"),
    supabase.from("courses").select("id, code, title, is_active, archived_at").then((result) => must(result, "courses")),
    fetchAll(
      () => supabase.from("quiz_attempts").select("user_id, course_id, passed").eq("status", "completed").eq("passed", true).order("id"),
      "passed attempts"
    ),
    supabase.from("groups").select("id, name").order("name").then((result) => must(result, "training groups")),
    fetchAll(() => supabase.from("group_members").select("group_id, user_id").order("group_id").order("user_id"), "training group members"),
    fetchAll(() => supabase.from("certificates").select("user_id, course_id").order("id"), "certificates"),
  ]);

  const { rows, groupSummaries } = buildComplianceReport({
    people,
    groups,
    memberships,
    requiredPairs,
    courses,
    attempts,
    certificates,
  });
  const courseLabels = Object.fromEntries(courses.map((course) => [course.id, `${course.code} · ${course.title}`]));
  const courseInfo = Object.fromEntries(courses.map((course) => [course.id, { code: course.code, title: course.title }]));

  return (
    <AdminPage profile={profile}>
      <ComplianceDashboardClient
        rows={rows}
        groupSummaries={groupSummaries}
        courseLabels={courseLabels}
        courseInfo={courseInfo}
        initialGroup={groupSummaries.some((summary) => summary.id === group) ? group : "all"}
        initialStatus={COMPLIANCE_STATUSES.includes(status) ? status : "all"}
      />
    </AdminPage>
  );
}
