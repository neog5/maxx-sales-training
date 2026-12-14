import Link from "next/link";
import SortableRows from "@/components/SortableTable";
import LocalDate from "@/components/LocalDate";
import QuestionPerformance from "@/components/QuestionPerformance";
import StatusBadge from "@/components/StatusBadge";
import TopNav from "@/components/TopNav";
import { calculateQuestionPerformance, summarizeAnswers } from "@/lib/assessment";
import { attemptAllowance } from "@/lib/attempts";
import { requireSelfOrReports } from "@/lib/auth";
import { isRequirableCourse, passedCoursesByUser } from "@/lib/compliance";
import { fetchAll, must, mustFind, requireUuid } from "@/lib/db";
import { displayName, initial } from "@/lib/people";
import { fetchAssignmentsForUser } from "@/lib/queries";
import { ROLE_LABELS, assignableRoles, isAdmin, isSuperAdmin } from "@/lib/roles";
import { routes } from "@/lib/routes";
import Notice from "@/components/Notice";
import ArchiveEditor from "./ArchiveEditor";
import LockedAssessments from "./LockedAssessments";
import RequiredTraining from "./RequiredTraining";
import RoleEditor from "./RoleEditor";
import Arrow from "@/components/Arrow";

// Map<key, rows>, keeping the rows' order.
const groupBy = (rows, key) => Map.groupBy(rows, (row) => row[key]);

function MetricCard({ label, value }) {
  return (
    <div className="tp-card metric-card">
      <div className="tp-label">{label}</div>
      <div className="tp-mono metric-value">{value}</div>
    </div>
  );
}

const percent = (value) => (value === null ? "—" : `${value}%`);

export default async function ProfilePage({ params }) {
  const id = requireUuid((await params).id);
  const { supabase, profile: viewer } = await requireSelfOrReports(id);
  const rows = async (query, what) => must(await query, what) || [];

  const [person, attempts, memberships, groups, courses, certificates, unlocks, requiredRows] = await Promise.all([
    supabase.from("profiles").select("id, full_name, email, role, archived_at, archiver:archived_by(full_name)").eq("id", id).maybeSingle().then((result) => mustFind(result, "this person")),
    rows(
      supabase
        .from("quiz_attempts")
        .select("id, user_id, course_id, score, passed, submitted_at, courses(title, code)")
        .eq("user_id", id)
        .eq("status", "completed")
        .order("submitted_at", { ascending: false }),
      "attempts"
    ),
    rows(supabase.from("group_members").select("group_id").eq("user_id", id), "training group memberships"),
    rows(supabase.from("groups").select("id, name").order("name"), "training groups"),
    rows(supabase.from("courses").select("id, code, title, is_active, archived_at, view_only, audience, everyone_required").order("code"), "courses"),
    rows(supabase.from("certificates").select("id, user_id, course_id, course_title, course_code, issued_at, source, reading_session:reading_session_id(acknowledged_at)").eq("user_id", id).order("issued_at", { ascending: false }), "certificates"),
    rows(supabase.from("attempt_unlocks").select("course_id, granted_at").eq("user_id", id), "attempt approvals"),
    rows(supabase.rpc("required_courses").eq("user_id", id), "required courses"),
  ]);

  const groupIds = memberships.map((membership) => membership.group_id);
  const attemptIds = attempts.map((attempt) => attempt.id);
  const [assignments, attemptQuestions] = await Promise.all([
    fetchAssignmentsForUser(supabase, id, groupIds),
    attemptIds.length
      ? fetchAll(
        () => supabase.from("attempt_questions").select("id, attempt_id, is_mandatory, image_url, is_correct").in("attempt_id", attemptIds).order("id"),
        "attempt questions"
      )
      : [],
  ]);

  const passedCourseIds = passedCoursesByUser(attempts, certificates).get(id) || new Set();
  const unlocksByCourse = groupBy(unlocks, "course_id");
  const lockedCourses = [];
  for (const [courseId, courseAttempts] of groupBy(attempts, "course_id")) {
    const allowance = attemptAllowance(courseAttempts, unlocksByCourse.get(courseId) || []);
    const course = courseAttempts[0].courses;
    if (allowance.locked) lockedCourses.push({ id: courseId, title: course?.title || "Course", code: course?.code || "", failed: allowance.failed });
  }

  // The figures count only required courses; optional ones are listed below but don't count.
  const requiredCourseIds = new Set(requiredRows.map((row) => row.course_id));
  const statAttempts = attempts.filter((attempt) => requiredCourseIds.has(attempt.course_id));
  const statAttemptIds = new Set(statAttempts.map((attempt) => attempt.id));
  const statQuestions = attemptQuestions.filter((question) => statAttemptIds.has(question.attempt_id));
  const passedAttempts = statAttempts.filter((attempt) => attempt.passed).length;
  const averageScore = statAttempts.length ? Math.round(statAttempts.reduce((sum, attempt) => sum + (attempt.score || 0), 0) / statAttempts.length) : null;
  const passRate = statAttempts.length ? Math.round((passedAttempts / statAttempts.length) * 100) : null;
  const attemptedCourseIds = [...new Set(attempts.map((attempt) => attempt.course_id))];
  const questionsByAttempt = groupBy(attemptQuestions, "attempt_id");
  const roleOptions = person.id === viewer.id ? [] : assignableRoles(viewer.role, person.role);
  const name = displayName(person);
  const isSelf = person.id === viewer.id;
  const hasAttempts = attempts.length > 0;
  const archived = Boolean(person.archived_at);
  // Admins archive learners; only super admins archive admins. Nobody archives themselves.
  const canArchive = !isSelf && isAdmin(viewer.role) && (!isAdmin(person.role) || isSuperAdmin(viewer.role));

  return (
    <div>
      <TopNav profile={viewer} />
      <main className="tp-page tp-fade-in">
        {isAdmin(viewer.role) && <Link href={routes.people} className="tp-btn tp-btn-ghost back-link"><Arrow direction="left" /> Back to people</Link>}
        {/* The name in the card is the page title: a heading above it only repeated it. */}
        <section className="tp-card profile-summary profile-heading">
          <div className="profile-summary__identity">
            <div className="profile-summary__avatar" aria-hidden="true">{initial(person.full_name)}</div>
            <div>
              <h1 className="profile-summary__name tp-display">{name}</h1>
              <div className="profile-summary__role">{ROLE_LABELS[person.role] || person.role}{person.email && <> · <span className="profile-summary__email">{person.email}</span></>}</div>
            </div>
          </div>
          <div className="profile-summary__actions">
            {roleOptions.length > 0 && <RoleEditor profileId={person.id} initialRole={person.role} roles={roleOptions} />}
            {canArchive && <ArchiveEditor profileId={person.id} name={name} archived={archived} />}
          </div>
        </section>

        {archived && (
          <Notice>
            Archived <LocalDate value={person.archived_at} />{person.archiver?.full_name && <> by {person.archiver.full_name}</>}. {name} can’t sign in to the portal and doesn’t count towards compliance. Their training records are kept.
          </Notice>
        )}

        <RequiredTraining
          personId={person.id}
          canEdit={isAdmin(viewer.role) && !archived}
          showGroups={isAdmin(viewer.role) || (isSelf && groupIds.length > 0)}
          requiredCourseIds={requiredRows.map((row) => row.course_id)}
          groups={groups}
          initialGroupIds={groupIds}
          courses={courses.filter(isRequirableCourse)}
          initialAssignments={assignments}
          passedCourseIds={[...passedCourseIds]}
          attemptedCourseIds={attemptedCourseIds}
        />

        <LockedAssessments personId={person.id} viewerId={viewer.id} courses={lockedCourses} canApprove={isAdmin(viewer.role) && !archived} />

        <section className="profile-report-section">
          <div className="section-heading-row">
            <div>
              <div className="tp-label">Certificates</div>
            </div>
          </div>
          <div className="tp-card certificate-list">
            {certificates.map((certificate) => (
              <div key={certificate.id} className="certificate-list__row">
                <div>
                  <strong>{certificate.course_title}</strong>
                  <small>
                    {certificate.course_code} · completed <LocalDate value={certificate.issued_at} />
                    {certificate.source === "previous_portal" && " · previous portal"}
                    {certificate.reading_session?.acknowledged_at && <> · acknowledged <LocalDate value={certificate.reading_session.acknowledged_at} /></>}
                  </small>
                </div>
                <Link href={routes.certificate(certificate.id)} className="tp-btn tp-btn-ghost attempt-review-link">View</Link>
              </div>
            ))}
            {certificates.length === 0 && <div className="admin-insight-empty">No certificates yet.</div>}
          </div>
        </section>

        {statAttempts.length > 0 && (
        <>
        <div className="tp-label profile-stats-label">Required courses</div>
        <div className="metric-grid metric-grid--profile">
          <MetricCard label="Completed attempts" value={statAttempts.length} />
          <MetricCard label="Average score" value={percent(averageScore)} />
          <MetricCard label="Pass rate" value={percent(passRate)} />
          <MetricCard label="Questions answered" value={statQuestions.length} />
        </div>

        <section className="profile-report-section">
          <div className="section-heading-row">
            <div>
              <div className="tp-label">Performance by question type</div>
            </div>
          </div>
          <div className="tp-card question-performance-card">
            <QuestionPerformance groups={calculateQuestionPerformance(statQuestions)} />
          </div>
        </section>

        </>
        )}

        <section className="profile-report-section">
          <div className="section-heading-row">
            <div>
              <div className="tp-label">Assessment attempts</div>
            </div>
          </div>
          <div className="tp-card profile-history data-table">
            <SortableRows
              initialKey="date"
              headClass="profile-attempt-table__head data-table__head"
              bodyClass="tp-scroll profile-history__scroll data-table__body"
              columns={[{ label: "Course", key: "course" }, { label: "Score", key: "score" }, { label: "Result", key: "result" }, { label: "Mandatory", key: "mandatory" }, { label: "Date", key: "date" }, { label: "" }]}
              empty={<div className="admin-insight-empty">No assessments taken yet.</div>}
              rows={attempts.map((attempt) => {
                const summary = summarizeAnswers(questionsByAttempt.get(attempt.id) || []);
                return {
                  key: attempt.id,
                  className: "profile-attempt-table__row data-table__row",
                  values: {
                    course: attempt.courses?.title || "",
                    score: attempt.score ?? null,
                    result: attempt.passed ? 1 : 0,
                    mandatory: summary.mandatoryCount ? summary.mandatoryCorrectCount / summary.mandatoryCount : null,
                    date: Date.parse(attempt.submitted_at || "") || null,
                    __tie: attempt.submitted_at || "",
                  },
                  cells: (
                  <>
                    <div className="cell-main">
                      <strong>{attempt.courses?.title || "Course"}</strong>
                      <small>{summary.total} {summary.total === 1 ? "question" : "questions"}{!requiredCourseIds.has(attempt.course_id) && " · optional course"}</small>
                    </div>
                    <div className="tp-mono cell-meta" data-label="Score">{attempt.score}%</div>
                    <div className="cell-side"><StatusBadge tone={attempt.passed ? "success" : "danger"}>{attempt.passed ? "Passed" : "Not passed"}</StatusBadge></div>
                    <div className={`${summary.mandatoryPassed ? "mandatory-status is-met" : "mandatory-status is-unmet"} ${summary.mandatoryCount ? "cell-meta" : "cell-hide"}`} data-label="Mandatory">
                      {summary.mandatoryCount ? <><span className="mandatory-status__dot" aria-hidden="true" />{summary.mandatoryCorrectCount} of {summary.mandatoryCount} correct</> : "—"}
                    </div>
                    <div className="profile-attempt-date cell-meta"><LocalDate value={attempt.submitted_at} /></div>
                    <div className="cell-action"><Link href={routes.attempt(person.id, attempt.id)} className="tp-btn tp-btn-ghost attempt-review-link">Review</Link></div>
                  </>
                  ),
                };
              })}
            />
          </div>
        </section>
      </main>
    </div>
  );
}
