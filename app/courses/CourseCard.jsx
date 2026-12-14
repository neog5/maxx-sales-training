import Link from "next/link";
import BigTick from "@/components/BigTick";
import StatusBadge from "@/components/StatusBadge";
import { routes } from "@/lib/routes";
import Arrow from "@/components/Arrow";
import AskForAttempts from "./AskForAttempts";

// The cover colour matches the badge: grey not started, orange in progress, red not passed, green done.
function coverTone({ complete, attempted, enrolled }) {
  if (complete) return "done";
  if (attempted) return "retry";
  if (enrolled) return "progress";
  return "new";
}

function statusLabel({ complete, attempted, enrolled, locked, askedAt }) {
  if (complete) return "Completed";
  if (locked) return askedAt ? "Locked · more attempts requested" : "Locked · ask your admin";
  if (attempted) return "Not passed yet";
  if (enrolled) return "In progress";
  return "Not started";
}

// Status icons for the phone rows: empty circle (not started), half circle (in progress),
// retry arrow (not passed yet), tick (done). Colours come from the row's tone.
const STATUS_ICONS = {
  new: <circle cx="12" cy="12" r="7" />,
  progress: <><circle cx="12" cy="12" r="7" /><path d="M12 5a7 7 0 0 1 0 14Z" className="course-row__fill" /></>,
  retry: <><path d="M5.5 12a6.5 6.5 0 1 0 2-4.7" /><path d="M5 4.5v3.3h3.3" /></>,
  done: <path d="m6.5 12.5 3.5 3.5 7.5-8" />,
};

// Icons for the row's buttons once the material is done.
const ACTION_ICONS = {
  material: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5v-15Z" /><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5A2.5 2.5 0 0 1 4 20.5Z" /></>,
  assessment: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V3h6v1" /><path d="m9 12.5 2 2 4-4.5" /></>,
  certificate: <><circle cx="12" cy="9" r="5" /><path d="m9 13.5-1.5 7 4.5-2.5 4.5 2.5-1.5-7" /></>,
};

function RowAction({ href, icon, label, primary = false }) {
  return (
    <Link href={href} className={`course-row__action${primary ? " is-primary" : ""}`}>
      <svg viewBox="0 0 24 24" aria-hidden="true">{ACTION_ICONS[icon]}</svg>
      <span>{label}</span>
    </Link>
  );
}

// Phones: one compact row per course instead of the tile. The status icon shows where the course
// stands. While there's only the material to go through, the whole row opens it (arrow). Once
// it's done there are two places to go, so the row shows a labelled button for each instead:
// Material, plus Assessment or Certificate.
function CourseRow({ course, tone, status, action, materialDone, reviewHref }) {
  const mark = (
    <span className="course-row__mark" aria-hidden="true">
      <svg viewBox="0 0 24 24">{STATUS_ICONS[tone]}</svg>
    </span>
  );
  const nextIsMaterial = !action || action.href === reviewHref;
  if (!materialDone || nextIsMaterial) {
    return (
      <div className={`course-row course-row--${tone}`}>
        <Link href={action?.href || reviewHref} className="course-row__main">
          {mark}
          <span className="course-row__text">
            <strong>{course.title}</strong>
            <small>{status}</small>
          </span>
          <Arrow chevron className="course-row__chevron" />
        </Link>
      </div>
    );
  }
  const certificate = action.kind === "certificate";
  return (
    <div className={`course-row course-row--${tone} is-split`}>
      <div className="course-row__main">
        {mark}
        <span className="course-row__text">
          <strong>{course.title}</strong>
          <span className="course-row__under">
            <small>{status}</small>
            <span className="course-row__actions">
              <RowAction href={reviewHref} icon="material" label="Material" />
              <RowAction href={action.href} icon={certificate ? "certificate" : "assessment"} label={certificate ? "Certificate" : "Assessment"} primary />
            </span>
          </span>
        </span>
      </div>
    </div>
  );
}

function CourseBadge({ complete, attempted, enrolled, locked }) {
  if (complete) return <StatusBadge tone="success">Completed</StatusBadge>;
  if (locked) return <StatusBadge tone="danger">Locked</StatusBadge>;
  if (attempted) return <StatusBadge tone="danger">Not passed yet</StatusBadge>;
  if (enrolled) return <StatusBadge tone="accent">In progress</StatusBadge>;
  return <StatusBadge>Not started</StatusBadge>;
}

// One row of the course checklist: done (tick), next (number, highlighted) or later (number).
function Step({ number, title, state }) {
  return (
    <li className={`course-step is-${state}`}>
      <span className="course-step__mark" aria-hidden="true">{state === "done" ? "✓" : number}</span>
      <span className="course-step__title">{title}</span>
      <span className="tp-sr-only">{state === "done" ? "done" : state === "next" ? "next step" : "not yet"}</span>
    </li>
  );
}

// The one thing to do next on this course, as a button.
function nextAction({ course, enrolled, readingComplete, complete, attempted, certificateId, locked }) {
  if (complete) return certificateId ? { kind: "certificate", href: routes.certificate(certificateId), label: "View certificate" } : null;
  if (!enrolled) return { href: routes.read(course.id), label: "Start course" };
  // Out of attempts: the material stays open, the assessment waits for an admin.
  if (locked) return { href: routes.read(course.id), label: "Review course material" };
  if (!course.view_only && readingComplete) return { href: routes.quiz(course.id), label: attempted ? "Retake assessment" : "Take assessment" };
  return { href: routes.read(course.id), label: "Continue course" };
}

// A course tile on the courses page. `history` is this person's completed attempts, newest first.
// `locked`: they've used every attempt and need an admin to approve more.
// `askedAt`: when they asked for more, while no admin has approved yet (else null).
export default function CourseCard({ course, enrolled, readingComplete, history, certificateId, locked = false, askedAt = null }) {
  const viewOnly = course.view_only;
  const lastPass = history.find((attempt) => attempt.passed);
  // A course with no assessment issues the certificate once its material is finished.
  const complete = viewOnly ? Boolean(certificateId) : Boolean(lastPass);
  const attempted = history.length > 0 && !viewOnly && !complete;
  const readingDone = readingComplete || complete;
  const isLocked = locked && !complete && !viewOnly;
  const action = nextAction({ course, enrolled, readingComplete: readingDone, complete, attempted, certificateId, locked: isLocked });

  const steps = viewOnly
    ? [{ title: "Go through the course material", done: readingDone }]
    : [
      { title: "Go through the course material", done: readingDone },
      { title: lastPass ? `Pass the assessment · ${lastPass.score}%` : "Pass the assessment", done: complete },
    ];
  const nextIndex = steps.findIndex((step) => !step.done);
  const tone = coverTone({ complete, attempted, enrolled });
  const row = (
    <CourseRow
      course={course}
      tone={tone}
      status={statusLabel({ complete, attempted, enrolled, locked: isLocked, askedAt })}
      action={action}
      materialDone={readingDone}
      reviewHref={routes.read(course.id)}
    />
  );

  // The tile (laptops and tablets) and the row (phones) are both rendered; CSS shows one.
  return (
    <>
    <article className={complete ? "tp-card course-card course-card--passed" : "tp-card course-card"}>
      <div className={`course-card__cover course-card__cover--${tone}`}>
        <h3 className="tp-display course-card__title">{course.title}</h3>
        {complete
          ? <BigTick size={48} label="Course completed" />
          : (
            <svg className="course-card__icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5v-15Z" /><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5A2.5 2.5 0 0 1 4 20.5Z" />
            </svg>
          )}
      </div>
      <div className="course-card__meta">
        <CourseBadge complete={complete} attempted={attempted} enrolled={enrolled} locked={isLocked} />
        {viewOnly && <span className="course-card__kind">No assessment</span>}
      </div>
      {course.description && <p className="course-card__description">{course.description}</p>}

      <ol className="course-steps" aria-label="Course steps">
        {steps.map((step, index) => (
          <Step key={step.title} number={index + 1} title={step.title} state={step.done ? "done" : index === nextIndex ? "next" : "later"} />
        ))}
        <Step number={steps.length + 1} title="Get your certificate" state={certificateId ? "done" : "later"} />
      </ol>

      {/* Once the material is done the main button moves on (assessment or certificate), so a second
          button keeps the material one click away. The two buttons share the row equally. */}
      {isLocked && <p className="course-card__locked">Out of attempts</p>}
      <div className="course-card__actions">
        {action && (
          <Link href={action.href} className={`tp-btn ${complete ? "tp-btn-success" : "tp-btn-primary"} course-card__action`}>
            {action.label} <Arrow />
          </Link>
        )}
        {readingDone && !isLocked && action?.href !== routes.read(course.id) && (
          <Link href={routes.read(course.id)} className="tp-btn tp-btn-ghost course-card__action course-card__reread">Review course material</Link>
        )}
        {isLocked && <AskForAttempts courseId={course.id} askedAt={askedAt} />}
      </div>
    </article>
    {row}
    </>
  );
}
