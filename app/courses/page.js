import TopNav from "@/components/TopNav";
import { requireViewer } from "@/lib/auth";
import { attemptAllowance, openRequest } from "@/lib/attempts";
import { passedCoursesByUser } from "@/lib/compliance";
import { must } from "@/lib/db";
import { firstName } from "@/lib/people";
import { fetchAssignmentsForUser } from "@/lib/queries";
import { isAdmin } from "@/lib/roles";
import CourseCatalog from "./CourseCatalog";

// Map<courseId, rows> for rows that carry a course_id.
const groupByCourse = (rows) => Map.groupBy(rows, (row) => row.course_id);

export default async function CoursesPage() {
  const { supabase, user, profile } = await requireViewer();
  const rows = async (query, what) => must(await query, what) || [];
  const [visibleCourses, attempts, readingSessions, requiredRows, certificates, unlocks, attemptRequests] = await Promise.all([
    // can_open (migration 015) leaves out courses someone sees only because of their own
    // history; the database already hides every course not given to them.
    rows(supabase.from("courses").select("id, code, title, description, view_only, audience, can_open").eq("is_active", true).is("archived_at", null).order("code"), "courses"),
    // Newest first, so the first passed attempt in a course's history is the latest pass.
    rows(
      supabase
        .from("quiz_attempts")
        .select("id, user_id, course_id, score, passed, submitted_at")
        .eq("user_id", user.id)
        .eq("status", "completed")
        .order("submitted_at", { ascending: false }),
      "your attempts"
    ),
    rows(supabase.from("reading_sessions").select("course_id, checkpoint_passed").eq("user_id", user.id), "your course progress"),
    // Admins can read everyone's rows, so filter to this person.
    rows(supabase.rpc("required_courses").eq("user_id", user.id), "your required courses"),
    rows(supabase.from("certificates").select("id, user_id, course_id").eq("user_id", user.id), "your certificates"),
    rows(supabase.from("attempt_unlocks").select("course_id, granted_at").eq("user_id", user.id), "your attempt approvals"),
    rows(supabase.from("help_requests").select("course_id, created_at").eq("user_id", user.id).eq("kind", "attempts"), "your requests for more attempts"),
  ]);

  // Admins can open every course, but their own list should be like anyone else's: courses given
  // to them (directly or through a group), open to everyone, or already started.
  let courses = visibleCourses.filter((course) => course.can_open);
  if (isAdmin(profile.role)) {
    const groupIds = (await rows(supabase.from("group_members").select("group_id").eq("user_id", user.id), "your training groups")).map((row) => row.group_id);
    const given = new Set((await fetchAssignmentsForUser(supabase, user.id, groupIds, "course_id")).map((row) => row.course_id));
    const started = new Set([...attempts, ...readingSessions].map((row) => row.course_id));
    courses = courses.filter((course) => course.audience === "everyone" || given.has(course.id) || started.has(course.id));
  }
  const certificateIdByCourse = new Map(certificates.map((certificate) => [certificate.course_id, certificate.id]));
  const attemptsByCourse = groupByCourse(attempts);
  const sessionsByCourse = groupByCourse(readingSessions);
  const unlocksByCourse = groupByCourse(unlocks);
  const requestsByCourse = groupByCourse(attemptRequests);
  const requiredIds = new Set(requiredRows.map((row) => row.course_id));
  const requiredCourses = courses.filter((course) => requiredIds.has(course.id));
  const otherCourses = courses.filter((course) => !requiredIds.has(course.id));
  const passedCourseIds = passedCoursesByUser(attempts, certificates).get(user.id) || new Set();
  const requiredPassed = requiredCourses.filter((course) => passedCourseIds.has(course.id)).length;

  function cardProps(course) {
    const sessions = sessionsByCourse.get(course.id) || [];
    return {
      course,
      enrolled: sessions.length > 0,
      readingComplete: sessions.some((session) => session.checkpoint_passed),
      history: attemptsByCourse.get(course.id) || [],
      certificateId: certificateIdByCourse.get(course.id),
      locked: attemptAllowance(attemptsByCourse.get(course.id) || [], unlocksByCourse.get(course.id) || []).locked,
      askedAt: openRequest(requestsByCourse.get(course.id) || [], unlocksByCourse.get(course.id) || []),
    };
  }

  return (
    <div>
      <TopNav profile={profile} />
      <main className="tp-page courses-page tp-fade-in">
        <section className="courses-hero">
          <div>
            <h1 className="tp-display">Welcome back, {firstName(profile.full_name)}</h1>
          </div>
          {requiredCourses.length > 0 && (
            <div className="courses-hero__summary">
              <span><strong>{requiredPassed} of {requiredCourses.length}</strong> required courses done</span>
              <div className="courses-hero__bar" role="progressbar" aria-label="Required courses done" aria-valuemin={0} aria-valuemax={requiredCourses.length} aria-valuenow={requiredPassed}>
                <span style={{ width: `${(requiredPassed / requiredCourses.length) * 100}%` }} />
              </div>
            </div>
          )}
        </section>

        <CourseCatalog
          requiredCards={requiredCourses.map(cardProps)}
          otherCards={otherCourses.map(cardProps)}
        />
      </main>
    </div>
  );
}
