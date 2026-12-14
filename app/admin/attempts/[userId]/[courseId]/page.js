import Link from "next/link";
import Arrow from "@/components/Arrow";
import LocalDate from "@/components/LocalDate";
import StatusBadge from "@/components/StatusBadge";
import TopNav from "@/components/TopNav";
import { MAX_ATTEMPTS, attemptAllowance, openRequest } from "@/lib/attempts";
import { requireViewer } from "@/lib/auth";
import { must, mustFind, requireUuid } from "@/lib/db";
import { displayName } from "@/lib/people";
import { isAdmin } from "@/lib/roles";
import { routes } from "@/lib/routes";
import ApproveAttempts from "./ApproveAttempts";

// One learner's attempts on one course, for deciding on more attempts. The admin emails about
// attempts open this page (migration 027); it isn't in the menus.
export default async function AttemptRequestPage({ params }) {
  const { userId, courseId } = await params;
  requireUuid(userId);
  requireUuid(courseId);
  const { supabase, profile: viewer } = await requireViewer(isAdmin);
  const rows = async (query, what) => must(await query, what) || [];

  const [person, course, attempts, unlocks, requests] = await Promise.all([
    supabase.from("profiles").select("id, full_name, email, archived_at").eq("id", userId).maybeSingle().then((result) => mustFind(result, "this person")),
    supabase.from("courses").select("id, code, title").eq("id", courseId).maybeSingle().then((result) => mustFind(result, "this course")),
    rows(
      supabase.from("quiz_attempts").select("id, score, passed, submitted_at").eq("user_id", userId).eq("course_id", courseId).eq("status", "completed"),
      "attempts"
    ),
    rows(supabase.from("attempt_unlocks").select("id, granted_at, granter:granted_by(full_name)").eq("user_id", userId).eq("course_id", courseId), "attempt approvals"),
    rows(supabase.from("help_requests").select("id, created_at").eq("user_id", userId).eq("course_id", courseId).eq("kind", "attempts"), "requests for more attempts"),
  ]);

  const name = displayName(person);
  const archived = Boolean(person.archived_at);
  const { locked, remaining } = attemptAllowance(attempts, unlocks);
  const askedAt = openRequest(requests, unlocks);
  const passed = !locked && attempts.some((attempt) => attempt.passed);
  const lastUnlock = unlocks.toSorted((a, b) => new Date(b.granted_at) - new Date(a.granted_at))[0];

  // Attempts, requests and approvals in one list, newest first.
  const history = [
    ...attempts.map((attempt) => ({ key: attempt.id, at: attempt.submitted_at, kind: "attempt", attempt })),
    ...requests.map((request) => ({ key: request.id, at: request.created_at, kind: "request" })),
    ...unlocks.map((unlock) => ({ key: unlock.id, at: unlock.granted_at, kind: "unlock", by: unlock.granter?.full_name })),
  ].sort((a, b) => new Date(b.at) - new Date(a.at));

  return (
    <div>
      <TopNav profile={viewer} />
      <main className="tp-page attempt-request-page tp-fade-in">
        <Link href={routes.profile(person.id)} className="tp-btn tp-btn-ghost back-link"><Arrow direction="left" /> {name}’s profile</Link>

        <div className="page-heading attempt-detail-heading">
          <div>
            <div className="tp-label">More attempts</div>
            <h1 className="tp-display">{course.title}</h1>
            <p>{name}{person.email && person.email !== name && <> · {person.email}</>}</p>
          </div>
          <StatusBadge tone={locked ? "danger" : passed ? "success" : "muted"} className="attempt-detail-result">
            {locked ? "Out of attempts" : passed ? "Passed" : `${remaining} of ${MAX_ATTEMPTS} left`}
          </StatusBadge>
        </div>

        <section className="tp-card attempt-request__decision">
          {locked && !archived && (
            <>
              <p>
                <strong>Failed {MAX_ATTEMPTS} times</strong>
                {askedAt ? <> · requested <LocalDate value={askedAt} withTime /></> : " · not requested yet"}
              </p>
              <ApproveAttempts personId={person.id} courseId={course.id} viewerId={viewer.id} />
            </>
          )}
          {locked && archived && <p><strong>Archived</strong> · can’t be given more attempts</p>}
          {!locked && passed && <p><strong>Passed</strong> · no more attempts needed</p>}
          {!locked && !passed && (
            <p>
              <strong>{remaining} of {MAX_ATTEMPTS} attempts left</strong>
              {lastUnlock && <> · approved{lastUnlock.granter?.full_name && <> by {lastUnlock.granter.full_name}</>} <LocalDate value={lastUnlock.granted_at} withTime /></>}
            </p>
          )}
        </section>

        <section className="profile-report-section">
          <div className="section-heading-row">
            <div>
              <div className="tp-label">History</div>
            </div>
          </div>
          <div className="tp-card certificate-list">
            {history.map((item) => (
              <div key={`${item.kind}-${item.key}`} className="certificate-list__row">
                <div>
                  {item.kind === "attempt" && <strong>{item.attempt.passed ? "Passed" : "Failed"} · {item.attempt.score}%</strong>}
                  {item.kind === "request" && <strong>Asked for more attempts</strong>}
                  {item.kind === "unlock" && <strong>{MAX_ATTEMPTS} more attempts approved{item.by && <> by {item.by}</>}</strong>}
                  <small><LocalDate value={item.at} withTime /></small>
                </div>
                {item.kind === "attempt" && (
                  <Link href={routes.attempt(person.id, item.attempt.id)} className="tp-btn tp-btn-ghost">Review <Arrow /></Link>
                )}
              </div>
            ))}
            {!history.length && <div className="admin-insight-empty">No attempts yet.</div>}
          </div>
        </section>
      </main>
    </div>
  );
}
