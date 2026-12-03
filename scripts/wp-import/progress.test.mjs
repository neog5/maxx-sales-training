import { test } from "node:test";
import assert from "node:assert/strict";
import { buildProgressRows, toTimestamp } from "./progress.mjs";

const courses = [
  { wp_id: 165, code: "KNEE-KNOWLEDGE", view_only: false },
  { wp_id: 180, code: "TRAVEL-EXPENSE", view_only: true },
];
const quizzes = [{ wp_id: 165, quiz_wp_id: 168, pass: 80 }];
const build = (users) => buildProgressRows({ users }, { courses, quizzes });

test("LearnDash dates: ISO without offset is read as UTC, Unix seconds work, empty is null", () => {
  assert.equal(toTimestamp("2025-03-04T15:20:11"), "2025-03-04T15:20:11.000Z");
  assert.equal(toTimestamp("2025-03-04 15:20:11"), "2025-03-04T15:20:11.000Z");
  assert.equal(toTimestamp(1741101611), "2025-03-04T15:20:11.000Z");
  assert.equal(toTimestamp("1741101611"), "2025-03-04T15:20:11.000Z");
  for (const empty of [null, "", 0, "0", "0000-00-00 00:00:00", "nonsense"]) assert.equal(toTimestamp(empty), null);
});

test("a quiz course carries over with the first passing score and date", () => {
  const { rows } = build([{
    id: 7, email: " Rep@MaxxOrtho.com ", name: "Rep",
    course_progress: [{ course: 165, progress_status: "completed", date_completed: "2025-05-01T10:00:00" }],
    quiz_progress: [
      { quiz: 168, percentage: 60, completed: "2025-04-01T10:00:00" },
      { quiz: 168, percentage: 80, completed: "2025-04-02T10:00:00" },
      { quiz: 168, percentage: 100, completed: "2025-04-03T10:00:00" },
    ],
  }]);
  assert.deepEqual(rows, [{
    email: "rep@maxxortho.com", full_name: "Rep", wp_user_id: 7, wp_course_id: 165,
    course_code: "KNEE-KNOWLEDGE", completed_at: "2025-04-02T10:00:00.000Z", score: 80,
  }]);
});

test("a passed quiz counts even if LearnDash didn't mark the course complete", () => {
  const { rows } = build([{ id: 1, email: "a@x.com", course_progress: [{ course: 165, progress_status: "in-progress" }],
    quiz_progress: [{ quiz: { id: 168 }, percentage: "92.5", completed: 1741101611 }] }]);
  assert.equal(rows[0].score, 93);
});

test("reading-only and not-imported courses carry the completion date, no score", () => {
  const { rows } = build([{ id: 1, email: "a@x.com", quiz_progress: [], course_progress: [
    { course: 180, progress_status: "completed", date_completed: "2024-01-02T03:04:05" },
    { course: 202, progress_status: "completed", date_completed: "2024-01-03T03:04:05" },
  ] }]);
  assert.deepEqual(rows.map((row) => [row.course_code, row.score]), [["TRAVEL-EXPENSE", null], [null, null]]);
});

test("unfinished, failed, undated and email-less progress is left out with a note", () => {
  const { rows, notes } = build([
    { id: 1, email: "a@x.com", quiz_progress: [{ quiz: 168, percentage: 40, completed: "2025-01-01" }], course_progress: [
      { course: 165, progress_status: "in-progress" },
      { course: 180, progress_status: "completed", date_completed: "" },
      { course: 999, progress_status: "not-started" },
    ] },
    { id: 2, email: "", name: "No Email" },
  ]);
  assert.equal(rows.length, 0);
  assert.deepEqual(notes.map((note) => note.note), [
    "KNEE-KNOWLEDGE: in progress on WordPress, starts over",
    "TRAVEL-EXPENSE: completed but no date, skipped",
    "no email, skipped",
  ]);
});

test("a quiz course marked complete without a passing score is kept but flagged", () => {
  const { rows, notes } = build([{ id: 1, email: "a@x.com", quiz_progress: [],
    course_progress: [{ course: 165, progress_status: "completed", date_completed: "2025-01-01T00:00:00" }] }]);
  assert.equal(rows[0].score, null);
  assert.match(notes[0].note, /no passing score/);
});
