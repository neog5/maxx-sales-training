import Link from "next/link";
import LocalDate from "@/components/LocalDate";
import { requireViewer } from "@/lib/auth";
import { courseAccess } from "@/lib/course-access";
import { fetchAll, must } from "@/lib/db";
import { isAdmin } from "@/lib/roles";
import { routes } from "@/lib/routes";
import AdminPage from "../AdminPage";

function countBy(rows, key) {
  const counts = new Map();
  for (const row of rows) counts.set(row[key], (counts.get(row[key]) || 0) + 1);
  return counts;
}

// Every row of a table's course_id column, to count per course.
function fetchCourseIds(supabase, table, what, filter = (query) => query) {
  return fetchAll(() => filter(supabase.from(table).select("course_id")).order("id"), what);
}

function CourseStatus({ course, assignmentCount }) {
  if (course.archived_at) {
    return (
      <span className="course-status course-status--archived">
        <span>Archived <LocalDate value={course.archived_at} /></span>
        {course.archiver?.full_name && <small>by {course.archiver.full_name}</small>}
      </span>
    );
  }
  // One short badge; the longer meaning is on hover.
  const access = courseAccess(course);
  const [label, tone, meaning] = access === "hidden" ? ["Draft", "hidden", "Only admins can see it"]
    : access === "everyone" ? [course.everyone_required ? "Everyone · Required" : "Everyone · Optional", "everyone", course.everyone_required ? "Required for everyone" : "Optional for everyone"]
    : assignmentCount ? ["Groups & people", "live", "Only the groups and people it’s given to"]
    : ["Nobody yet", "hidden", "Not given to anyone yet"];
  return <span className={`course-badge course-badge--${tone}`} title={meaning}>{label}</span>;
}

function CourseRows({ rows, counts, empty }) {
  return (
    <div className="tp-card course-admin-table data-table">
      <div className="course-admin-table__head data-table__head">
        <div>Course</div><div>Who can see it</div><div>Questions</div><div>Given to</div><div>Attempts</div><div></div>
      </div>
      {rows.map((course) => (
        <div className="course-admin-table__row data-table__row" key={course.id}>
          <div className="cell-main">
            <Link className="profile-link" href={routes.adminCourse(course.id)}>{course.title}</Link>
            <small className="tp-mono">{course.code}</small>
          </div>
          <div className="cell-side"><CourseStatus course={course} assignmentCount={counts.assignments.get(course.id) || 0} /></div>
          <div className="tp-mono cell-meta" data-label={course.view_only ? undefined : "Questions"}>{course.view_only ? <small>No assessment</small> : counts.questions.get(course.id) || 0}</div>
          <div className="tp-mono cell-meta" data-label="Given to">{counts.assignments.get(course.id) || 0}</div>
          <div className="tp-mono cell-meta" data-label="Attempts">{counts.attempts.get(course.id) || 0}</div>
          <div className="cell-action"><Link href={routes.adminCourse(course.id)} className="tp-btn tp-btn-ghost people-view-link">Manage</Link></div>
        </div>
      ))}
      {rows.length === 0 && <div className="admin-insight-empty">{empty}</div>}
    </div>
  );
}

export default async function CoursesAdminPage() {
  const { supabase, profile } = await requireViewer(isAdmin);

  const [courses, attempts, questions, assignments] = await Promise.all([
    supabase
      .from("courses")
      .select("id, code, title, is_active, audience, everyone_required, view_only, created_at, archived_at, archiver:profiles!courses_archived_by_fkey(full_name)")
      .order("code")
      .then((result) => must(result, "courses")),
    fetchCourseIds(supabase, "quiz_attempts", "completed attempts", (query) => query.eq("status", "completed")),
    fetchCourseIds(supabase, "questions", "questions"),
    fetchCourseIds(supabase, "course_assignments", "course assignments"),
  ]);

  const counts = {
    attempts: countBy(attempts, "course_id"),
    questions: countBy(questions, "course_id"),
    assignments: countBy(assignments, "course_id"),
  };
  const current = courses.filter((course) => !course.archived_at);
  const archived = courses.filter((course) => course.archived_at);

  return (
    <AdminPage profile={profile}>
      <main className="tp-page tp-fade-in">
        <div className="page-heading section-heading-row">
          <div>
            <h1 className="tp-display">Courses</h1>
          </div>
          <Link href={routes.newCourse} className="tp-btn tp-btn-primary">+ Add course</Link>
        </div>

        <section className="profile-report-section">
          <div className="section-heading-row"><div><div className="tp-label">{current.length} {current.length === 1 ? "course" : "courses"}</div></div></div>
          <CourseRows rows={current} counts={counts} empty="No current courses. Add one to get started." />
        </section>

        <section className="profile-report-section">
          <div className="section-heading-row"><div><div className="tp-label">Archived</div><span>Hidden from learners</span></div></div>
          <CourseRows rows={archived} counts={counts} empty="No archived courses." />
        </section>
      </main>
    </AdminPage>
  );
}
