// Turns a WordPress (LearnDash) progress export into legacy_progress rows (migration 023).
// Pure functions, so they can be tested without a database. See load-progress.mjs.

// The WordPress course that had nothing to read (only an acknowledgement form), so it isn't
// in this app. Completions are still kept, with no course code.
const NOT_IMPORTED = new Map([[202, "Business Conduct Standards"]]);

// LearnDash dates come as ISO strings (site time, no offset) or Unix seconds.
export function toTimestamp(value) {
  if (value === null || value === undefined || value === "" || value === 0 || value === "0") return null;
  if (typeof value === "number" || /^\d+$/.test(String(value))) {
    const seconds = Number(value);
    return seconds > 0 ? new Date(seconds * 1000).toISOString() : null;
  }
  const text = String(value).trim().replace(" ", "T");
  if (text.startsWith("0000")) return null;
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}Z`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const numberOf = (value) => (value === null || value === undefined || value === "" ? null : Number(value));
const idOf = (value) => numberOf(typeof value === "object" && value !== null ? value.id : value);

// export: { users: [{ id, email, name, course_progress: [...], quiz_progress: [...] }] }
// courses: the manifest's courses ({ wp_id, code, view_only }).
// quizzes: quizzes.json ({ wp_id: course, quiz_wp_id, pass }).
// Returns { rows, notes }: rows to load, and per-person notes on what was left out.
export function buildProgressRows(exported, { courses, quizzes }) {
  const courseByWpId = new Map(courses.map((course) => [Number(course.wp_id), course]));
  const quizByCourse = new Map(quizzes.map((quiz) => [Number(quiz.wp_id), quiz]));
  const courseByQuiz = new Map(quizzes.map((quiz) => [Number(quiz.quiz_wp_id), Number(quiz.wp_id)]));
  const rows = [];
  const notes = [];

  for (const user of exported.users || []) {
    const email = String(user.email || "").trim().toLowerCase();
    if (!email) {
      notes.push({ user: user.name || user.id, note: "no email, skipped" });
      continue;
    }

    // First passing quiz attempt per course: that's when the course was completed here.
    const firstPass = new Map();
    for (const attempt of user.quiz_progress || []) {
      const courseId = courseByQuiz.get(idOf(attempt.quiz)) ?? idOf(attempt.course);
      const quiz = quizByCourse.get(courseId);
      const percentage = numberOf(attempt.percentage);
      const at = toTimestamp(attempt.completed ?? attempt.date_completed ?? attempt.started);
      if (!quiz || percentage === null || !at) continue;
      const passed = attempt.pass !== undefined ? Boolean(Number(attempt.pass)) : percentage >= quiz.pass;
      if (!passed) continue;
      const previous = firstPass.get(courseId);
      if (!previous || at < previous.at) firstPass.set(courseId, { at, score: Math.round(percentage) });
    }

    const byCourse = new Map();
    for (const progress of user.course_progress || []) {
      const courseId = idOf(progress.course);
      if (courseId) byCourse.set(courseId, progress);
    }

    for (const courseId of new Set([...byCourse.keys(), ...firstPass.keys()])) {
      const progress = byCourse.get(courseId);
      const pass = firstPass.get(courseId);
      const completed = progress?.progress_status === "completed";
      const course = courseByWpId.get(courseId);
      const name = course?.code || NOT_IMPORTED.get(courseId) || `WordPress course ${courseId}`;

      if (!completed && !pass) {
        if (progress && progress.progress_status !== "not-started") notes.push({ email, note: `${name}: in progress on WordPress, starts over` });
        continue;
      }
      const hasQuiz = quizByCourse.has(courseId);
      const completedAt = pass?.at || toTimestamp(progress?.date_completed);
      if (!completedAt) {
        notes.push({ email, note: `${name}: completed but no date, skipped` });
        continue;
      }
      if (hasQuiz && !pass) notes.push({ email, note: `${name}: completed but no passing score found, won't carry over` });

      rows.push({
        email,
        full_name: user.name || null,
        wp_user_id: numberOf(user.id),
        wp_course_id: courseId,
        course_code: course?.code ?? null,
        completed_at: completedAt,
        score: hasQuiz ? (pass?.score ?? null) : null,
      });
    }
  }
  return { rows, notes };
}
