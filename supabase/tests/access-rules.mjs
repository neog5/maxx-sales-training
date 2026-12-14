// Database access-rule tests. They run as real signed-in users (learner, admin, super
// admin) against the Supabase database in SUPABASE_DB_URL, inside one transaction
// that is always rolled back, so they leave no data behind. Run: npm run test:db
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";

// Values already in the environment win over .env.local.
try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local: rely on the environment.
}
const url = process.env.SUPABASE_DB_URL;
const client = url ? new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } }) : null;
const users = { learner: randomUUID(), admin: randomUUID(), superAdmin: randomUUID(), other: randomUUID() };
const ids = { course: randomUUID(), emptyCourse: randomUUID(), group: randomUUID() };

// Runs SQL as a signed-in user. Errors come back as { error } and roll back only this step.
async function as(userId, sql, params = []) {
  await client.query("savepoint step");
  try {
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
    const result = await client.query(sql, params);
    await client.query("reset role");
    await client.query("release savepoint step");
    return { rows: result.rows, count: result.rowCount };
  } catch (error) {
    await client.query("rollback to savepoint step");
    return { error: error.message };
  }
}

// Runs SQL as the database owner with no signed-in user (like the SQL Editor).
async function asOwner(sql, params = []) {
  await client.query("savepoint step");
  try {
    await client.query("select set_config('request.jwt.claims', '', true)");
    const result = await client.query(sql, params);
    await client.query("release savepoint step");
    return { rows: result.rows, count: result.rowCount };
  } catch (error) {
    await client.query("rollback to savepoint step");
    return { error: error.message };
  }
}

// Calls a database function as a user and returns its single value, or { error }.
async function call(userId, sql, params = []) {
  const result = await as(userId, `select ${sql} as value`, params);
  return result.error ? result : result.rows[0].value;
}

// A course with `optional` main-test questions (and `mandatory` mandatory ones), and
// `reading` checkpoint questions on one deck. Every question's correct answer is option 0.
async function makeCourse({ mandatory = 0, optional = 0, reading = 0, readSeconds = 0, viewOnly = false, audience = "everyone" } = {}) {
  const course = (await asOwner("insert into public.courses (code, title, read_seconds, view_only, audience) values ($1, 'Fixture', $2, $3, $4) returning id",
    [`TEST-${randomUUID().slice(0, 6)}`, readSeconds, viewOnly, audience])).rows[0].id;
  const deck = (await asOwner("insert into public.course_materials (course_id, position, title, pdf_url) values ($1, 1, 'Deck', '/deck.pdf') returning id", [course])).rows[0].id;
  const insert = "insert into public.questions (course_id, material_id, question_type, page_number, is_mandatory, question_text, options, correct_index, explanation) values ($1, $2, $3, $4, $5, 'Q', '[\"right\",\"wrong\"]', 0, 'Because')";
  for (let i = 0; i < mandatory; i++) await asOwner(insert, [course, null, "main_test", null, true]);
  for (let i = 0; i < optional; i++) await asOwner(insert, [course, null, "main_test", null, false]);
  for (let i = 0; i < reading; i++) await asOwner(insert, [course, deck, "reading_test", i + 1, false]);
  return course;
}

// Finishes the reading of a course with no checkpoints and no minimum time.
async function finishReading(userId, course) {
  const { session_id: session } = await call(userId, "public.start_reading($1)", [course]);
  return call(userId, "public.finish_reading($1, true)", [session]);
}

// Answers every question of an attempt: option 0 (right) unless `wrong(question)` says otherwise.
function answers(questions, wrong = () => false) {
  return JSON.stringify(Object.fromEntries(questions.map((question) => [question.id, wrong(question) ? 1 : 0])));
}

before(async () => {
  if (!client) return;
  await client.connect();
  await client.query("begin");
  // Optionally try migrations that aren't on the database yet, inside this transaction
  // (rolled back with everything else): TEST_MIGRATIONS=path/to/NNN.sql,… npm run test:db
  for (const file of (process.env.TEST_MIGRATIONS || "").split(",").filter(Boolean)) {
    await client.query(readFileSync(file, "utf8").replace(/^\s*(begin|commit);\s*$/gim, ""));
  }
  for (const [name, id] of Object.entries(users)) {
    await client.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [id, `${name}.${id.slice(0, 8)}@test.invalid`, { full_name: `Test ${name}` }]);
  }
  await client.query("update public.profiles set role = 'admin' where id = $1", [users.admin]);
  await client.query("update public.profiles set role = 'super_admin' where id = $1", [users.superAdmin]);
  await client.query("insert into public.courses (id, code, title, audience) values ($1, $2, 'Test course', 'everyone'), ($3, $4, 'Empty test course', 'everyone')",
    [ids.course, `TEST-${ids.course.slice(0, 6)}`, ids.emptyCourse, `TEST-${ids.emptyCourse.slice(0, 6)}`]);
  await client.query("insert into public.quiz_attempts (user_id, course_id, status, score, passed) values ($1, $2, 'completed', 90, true)", [users.learner, ids.course]);
  await client.query("insert into public.groups (id, name) values ($1, $2)", [ids.group, `Test group ${ids.group.slice(0, 6)}`]);
});

after(async () => {
  if (!client) return;
  await client.query("rollback");
  await client.end();
});

const skip = client ? false : "SUPABASE_DB_URL is not set";

test("new sign-ups become learners and get their email on the profile", { skip }, async () => {
  const { rows } = await asOwner("select role, email from public.profiles where id = $1", [users.other]);
  assert.equal(rows[0].role, "learner");
  assert.match(rows[0].email, /@test\.invalid$/);
});

test("people can't edit their own profile; admin edits to names are logged", { skip }, async () => {
  // The name is copied onto certificates, so a learner mustn't rename themselves.
  for (const column of ["full_name", "email", "region"]) {
    assert.equal((await as(users.learner, `update public.profiles set ${column} = 'Changed' where id = $1`, [users.learner])).count, 0);
  }
  assert.equal((await asOwner("select full_name from public.profiles where id = $1", [users.learner])).rows[0].full_name, "Test learner");

  assert.equal((await as(users.admin, "update public.profiles set full_name = 'Renamed Learner' where id = $1", [users.learner])).count, 1);
  const audit = await as(users.admin, "select action, actor_id, details from public.audit_log where entity_id = $1 order by id desc limit 1", [users.learner]);
  assert.deepEqual(audit.rows[0], { action: "profile.update", actor_id: users.admin, details: { full_name: { from: "Test learner", to: "Renamed Learner" } } });
  await asOwner("update public.profiles set full_name = 'Test learner' where id = $1", [users.learner]);
});

test("roles: only admins change roles, only super admins grant super admin", { skip }, async () => {
  // Learners have no update rule on profiles (021), so this changes nothing.
  assert.equal((await as(users.learner, "update public.profiles set role = 'admin' where id = $1", [users.learner])).count, 0);
  assert.match((await as(users.admin, "update public.profiles set role = 'super_admin' where id = $1", [users.other])).error, /super admin/);
  assert.match((await as(users.admin, "update public.profiles set role = 'manager' where id = $1", [users.other])).error, /profiles_role_check/);
  assert.equal((await as(users.admin, "update public.profiles set role = 'admin' where id = $1 returning role", [users.other])).rows[0].role, "admin");
  assert.equal((await as(users.superAdmin, "update public.profiles set role = 'super_admin' where id = $1 returning role", [users.other])).rows[0].role, "super_admin");
  await asOwner("update public.profiles set role = 'learner' where id = $1", [users.other]);
});

test("visibility: learners see only themselves and edit nothing; admins read everyone", { skip }, async () => {
  assert.equal((await as(users.learner, "select count(*)::int as n from public.profiles")).rows[0].n, 1);
  assert.equal((await as(users.other, "select count(*)::int as n from public.quiz_attempts where course_id = $1", [ids.course])).rows[0].n, 0);
  assert.equal((await as(users.learner, "update public.courses set title = 'x' where id = $1", [ids.course])).count, 0);
  assert.ok((await as(users.admin, "select count(*)::int as n from public.profiles")).rows[0].n >= 4);
  assert.equal((await as(users.admin, "select count(*)::int as n from public.quiz_attempts where course_id = $1", [ids.course])).rows[0].n, 1);
});

test("archiving stamps the real actor and blocks new starts", { skip }, async () => {
  const { rows } = await as(users.admin, "update public.courses set archived_at = now(), archived_by = $2 where id = $1 returning archived_by", [ids.course, users.learner]);
  assert.equal(rows[0].archived_by, users.admin);
  assert.match((await call(users.learner, "public.start_reading($1)", [ids.course])).error, /archived/);
  assert.match((await call(users.learner, "public.start_attempt($1)", [ids.course])).error, /archived/);
  const audit = await as(users.admin, "select action, actor_id from public.audit_log where entity_id = $1 order by id desc limit 1", [ids.course]);
  assert.deepEqual(audit.rows[0], { action: "course.archived", actor_id: users.admin });
  await as(users.admin, "update public.courses set archived_at = null where id = $1", [ids.course]);
});

test("deleting: admins can't, super admins only when there are no records", { skip }, async () => {
  assert.equal((await as(users.admin, "delete from public.courses where id = $1", [ids.emptyCourse])).count, 0);
  assert.match((await as(users.superAdmin, "delete from public.courses where id = $1", [ids.course])).error, /foreign key/);
  assert.equal((await as(users.superAdmin, "delete from public.courses where id = $1", [ids.emptyCourse])).count, 1);
  assert.match((await asOwner("delete from auth.users where id = $1", [users.learner])).error, /foreign key/);
});

test("the audit log is append-only and admin-only", { skip }, async () => {
  assert.match((await asOwner("delete from public.audit_log where entity_id = $1", [ids.course])).error, /append-only/);
  assert.ok((await as(users.learner, "insert into public.audit_log (action, entity_type) values ('x', 'y')")).error);
  assert.equal((await as(users.learner, "select count(*)::int as n from public.audit_log")).rows[0].n, 0);
});

test("training groups: admin-only, assignments need one target, actors are stamped", { skip }, async () => {
  const added = await as(users.admin, "insert into public.group_members (group_id, user_id, added_by) values ($1, $2, $3) returning added_by", [ids.group, users.learner, users.learner]);
  assert.equal(added.rows[0].added_by, users.admin);
  assert.equal((await as(users.admin, "insert into public.course_assignments (course_id, group_id) values ($1, $2)", [ids.course, ids.group])).count, 1);
  assert.match((await as(users.admin, "insert into public.course_assignments (course_id, group_id, user_id) values ($1, $2, $3)", [ids.course, ids.group, users.learner])).error, /one_target/);
  assert.match((await as(users.other, "insert into public.group_members (group_id, user_id) values ($1, $2)", [ids.group, users.other])).error, /row-level security/);
  assert.match((await as(users.learner, "insert into public.course_assignments (course_id, user_id) values ($1, $2)", [ids.course, users.learner])).error, /row-level security/);
});

test("required courses: admins get everyone's, expanded through groups; learners only their own", { skip }, async () => {
  assert.equal((await as(users.admin, "select count(*)::int as n from public.required_courses() where user_id = $1", [users.learner])).rows[0].n, 1);
  assert.equal((await as(users.learner, "select count(*)::int as n from public.groups where id = $1", [ids.group])).rows[0].n, 1);
  assert.equal((await as(users.learner, "select count(distinct user_id)::int as n from public.required_courses()")).rows[0].n, 1);
});

test("watchlists are private to their creator", { skip }, async () => {
  assert.match((await as(users.admin, "insert into public.view_groups (name, owner_id) values ('Team', $1)", [users.superAdmin])).error, /row-level security/);
  const created = await as(users.admin, "insert into public.view_groups (name) values ('Team') returning id, owner_id");
  assert.equal(created.rows[0].owner_id, users.admin);
  const watchlist = created.rows[0].id;
  assert.ok(!(await as(users.admin, "insert into public.view_group_members (view_group_id, user_id) values ($1, $2)", [watchlist, users.learner])).error);
  assert.equal((await as(users.superAdmin, "select count(*)::int as n from public.view_groups where id = $1", [watchlist])).rows[0].n, 0);
  assert.equal((await as(users.superAdmin, "select count(*)::int as n from public.view_group_members where view_group_id = $1", [watchlist])).rows[0].n, 0);
  assert.match((await as(users.superAdmin, "insert into public.view_group_members (view_group_id, user_id) values ($1, $2)", [watchlist, users.superAdmin])).error, /row-level security/);
  assert.match((await as(users.learner, "insert into public.view_groups (name) values ('Mine')")).error, /row-level security/);
});

test("reading decks: people who can open the course read them, only admins change them, reading questions use their own course's deck", { skip }, async () => {
  const added = await as(users.admin, "insert into public.course_materials (course_id, position, title, pdf_url) values ($1, 1, 'Deck one', '/one.pdf') returning id", [ids.course]);
  const deckId = added.rows[0].id;
  assert.equal((await as(users.learner, "select count(*)::int as n from public.course_materials where course_id = $1", [ids.course])).rows[0].n, 1);
  assert.match((await as(users.learner, "insert into public.course_materials (course_id, position, title, pdf_url) values ($1, 2, 'x', '/x.pdf')", [ids.course])).error, /row-level security/);
  assert.equal((await as(users.learner, "update public.course_materials set title = 'x' where id = $1", [deckId])).count, 0);
  const audit = await as(users.admin, "select action from public.audit_log where entity_type = 'course_materials' and details->>'course_id' = $1", [ids.course]);
  assert.deepEqual(audit.rows.map((row) => row.action), ["course_materials.insert"]);

  const question = "insert into public.questions (course_id, material_id, question_type, page_number, question_text, options, correct_index, explanation) values ($1, $2, $3, $4, 'Q', '[\"a\",\"b\"]', 0, 'E')";
  assert.match((await as(users.admin, question, [ids.course, null, "reading_test", 1])).error, /questions_material_reading_check/);
  assert.match((await as(users.admin, question, [ids.course, deckId, "main_test", null])).error, /questions_material_reading_check/);
  const other = await asOwner("insert into public.courses (code, title) values ($1, 'Other') returning id", [`TEST-${randomUUID().slice(0, 6)}`]);
  assert.match((await as(users.admin, question, [other.rows[0].id, deckId, "reading_test", 1])).error, /its own course/);
  assert.equal((await as(users.admin, question, [ids.course, deckId, "reading_test", 1])).count, 1);
  const reading = await call(users.learner, "public.start_reading($1)", [ids.course]);
  assert.deepEqual(reading.questions.map((q) => q.material_id), [deckId]);

  // Removing a deck removes its reading questions.
  assert.equal((await as(users.admin, "delete from public.course_materials where id = $1", [deckId])).count, 1);
  assert.equal((await asOwner("select count(*)::int as n from public.questions where course_id = $1 and question_type = 'reading_test'", [ids.course])).rows[0].n, 0);
});

test("attempt limit: three failed attempts, then an admin must approve more", { skip }, async () => {
  const course = await makeCourse({ optional: 5 });
  await finishReading(users.other, course);
  const attempt = async (passed) => {
    const started = await call(users.other, "public.start_attempt($1)", [course]);
    if (started.error) return started;
    return call(users.other, "public.submit_attempt($1, $2)", [started.attempt_id, answers(started.questions, () => !passed)]);
  };
  const left = async () => (await as(users.other, "select public.attempts_remaining($1, $2) as n", [users.other, course])).rows[0].n;

  assert.equal(await left(), 3);
  for (const expected of [2, 1, 0]) assert.equal((await attempt(false)).attempts_left, expected);
  assert.match((await attempt(true)).error, /no attempts left/);
  assert.match((await as(users.other, "insert into public.quiz_attempts (user_id, course_id, status, score, passed) values ($1, $2, 'completed', 100, true)", [users.other, course])).error, /row-level security/);

  // Learners can't approve themselves or others; admins can, and it's audited.
  assert.match((await as(users.other, "insert into public.attempt_unlocks (user_id, course_id, granted_by) values ($1, $2, $1)", [users.other, course])).error, /row-level security/);
  assert.match((await as(users.learner, "insert into public.attempt_unlocks (user_id, course_id, granted_by) values ($1, $2, $3)", [users.other, course, users.learner])).error, /row-level security/);
  assert.match((await as(users.admin, "insert into public.attempt_unlocks (user_id, course_id, granted_by) values ($1, $2, $3)", [users.other, course, users.superAdmin])).error, /row-level security/);
  assert.equal((await as(users.admin, "insert into public.attempt_unlocks (user_id, course_id, granted_by, granted_at) values ($1, $2, $3, clock_timestamp())", [users.other, course, users.admin])).count, 1); // one transaction, so now() is frozen
  assert.equal(await left(), 3);
  // A second approval while attempts are left is refused (two admins, one email).
  assert.match((await as(users.admin, "insert into public.attempt_unlocks (user_id, course_id, granted_by) values ($1, $2, $3)", [users.other, course, users.admin])).error, /still have attempts left/);
  const audit =await as(users.admin, "select action, actor_id from public.audit_log where entity_type = 'attempt_unlocks' and details->>'course_id' = $1", [course]);
  assert.deepEqual(audit.rows, [{ action: "attempt_unlocks.insert", actor_id: users.admin }]);

  // Passing resets the count; others can't read someone's allowance.
  assert.equal((await attempt(false)).attempts_left, 2);
  assert.equal((await attempt(true)).attempts_left, 3);
  assert.equal((await as(users.learner, "select public.attempts_remaining($1, $2) as n", [users.other, course])).rows[0].n, null);
  assert.equal((await as(users.admin, "select public.attempts_remaining($1, $2) as n", [users.other, course])).rows[0].n, 3);
});

test("reading-only courses: finishing the reading issues one certificate, only after the reading time", { skip }, async () => {
  const course = await makeCourse({ viewOnly: true, readSeconds: 600 });
  const certificates = async (courseId) => (await asOwner("select count(*)::int as n, max(reading_session_id::text) as session from public.certificates where user_id = $1 and course_id = $2", [users.other, courseId])).rows[0];
  const { session_id: session } = await call(users.other, "public.start_reading($1)", [course]);

  // Too early, and learners can't backdate their session or mark it finished themselves.
  assert.match((await call(users.other, "public.finish_reading($1)", [session])).error, /minimum reading time/);
  assert.equal((await as(users.other, "update public.reading_sessions set started_at = now() - interval '1 day', checkpoint_passed = true where id = $1", [session])).count, 0);
  assert.match((await as(users.other, "insert into public.reading_sessions (user_id, course_id, checkpoint_passed) values ($1, $2, true)", [users.other, course])).error, /row-level security/);
  assert.equal((await certificates(course)).n, 0);

  // Once the time has passed, finishing issues the certificate, once.
  await asOwner("update public.reading_sessions set started_at = now() - interval '1 day' where id = $1", [session]);
  const finished = await call(users.other, "public.finish_reading($1, true)", [session]);
  assert.deepEqual(await certificates(course), { n: 1, session });
  assert.ok(finished.certificate_id);
  await asOwner("update public.courses set read_seconds = 0 where id = $1", [course]);
  await finishReading(users.other, course);
  assert.equal((await certificates(course)).n, 1);

  // Courses with a test still need the test.
  const tested = await makeCourse({ optional: 5 });
  await finishReading(users.other, tested);
  assert.equal((await certificates(tested)).n, 0);
});

test("reading checkpoints: the database picks them, checks answers, and won't finish until all are right", { skip }, async () => {
  const course = await makeCourse({ reading: 4 });
  const reading = await call(users.learner, "public.start_reading($1)", [course]);
  assert.equal(reading.questions.length, 3);
  assert.ok(reading.questions.every((q) => !("correct_index" in q) && !("explanation" in q)));
  const again = await call(users.learner, "public.start_reading($1)", [course]);
  assert.equal(again.session_id, reading.session_id);
  assert.deepEqual(again.questions.map((q) => q.id), reading.questions.map((q) => q.id));

  const answer = (userId, questionId, index) => call(userId, "public.answer_reading_question($1, $2, $3)", [reading.session_id, questionId, index]);
  const [first, ...rest] = reading.questions;
  assert.deepEqual(await answer(users.learner, first.id, 1), { correct: false, explanation: "Because" });
  assert.match((await answer(users.other, first.id, 0)).error, /not part of your reading session/);
  const unasked = (await asOwner("select id from public.questions where course_id = $1 and question_type = 'reading_test' and not (id = any($2::uuid[]))", [course, reading.questions.map((q) => q.id)])).rows[0].id;
  assert.match((await answer(users.learner, unasked, 0)).error, /not part of your reading session/);

  assert.deepEqual(await answer(users.learner, first.id, 0), { correct: true, explanation: "Because" });
  assert.match((await call(users.learner, "public.finish_reading($1)", [reading.session_id])).error, /Answer every reading question/);
  assert.match((await call(users.learner, "public.start_attempt($1)", [course])).error, /Finish the reading/);
  for (const question of rest) assert.equal((await answer(users.learner, question.id, 0)).correct, true);
  assert.ok(!(await call(users.learner, "public.finish_reading($1)", [reading.session_id])).error);
  assert.equal((await as(users.learner, "select checkpoint_passed from public.reading_sessions where id = $1", [reading.session_id])).rows[0].checkpoint_passed, true);
});

test("assessments: the database grades them and hides answers until submitted", { skip }, async () => {
  const course = await makeCourse({ mandatory: 1, optional: 6 });
  assert.match((await call(users.learner, "public.start_attempt($1)", [course])).error, /Finish the reading/);
  await finishReading(users.learner, course);

  // Every mandatory question plus random others: max(5, round(1 / 0.6)) = 5 questions, no answers.
  const started = await call(users.learner, "public.start_attempt($1)", [course]);
  assert.equal(started.questions.length, 5);
  assert.equal(started.questions.filter((q) => q.is_mandatory).length, 1);
  assert.ok(started.questions.every((q) => !("correct_index" in q) && !("explanation" in q)));
  assert.equal((await call(users.learner, "public.start_attempt($1)", [course])).attempt_id, started.attempt_id);

  // Nobody can read an unsubmitted attempt's questions, or write attempts directly.
  const snapshots = "select count(*)::int as n from public.attempt_questions where attempt_id = $1";
  assert.equal((await as(users.learner, snapshots, [started.attempt_id])).rows[0].n, 0);
  assert.equal((await as(users.admin, snapshots, [started.attempt_id])).rows[0].n, 0);
  assert.equal((await as(users.learner, "update public.quiz_attempts set status = 'completed', passed = true, score = 100 where id = $1", [started.attempt_id])).count, 0);
  assert.match((await as(users.learner, "insert into public.attempt_questions (attempt_id, question_text, options, correct_index, explanation) values ($1, 'Q', '[\"a\",\"b\"]', 0, 'E')", [started.attempt_id])).error, /row-level security/);
  assert.match((await call(users.other, "public.submit_attempt($1, $2)", [started.attempt_id, answers(started.questions)])).error, /Attempt not found/);

  // Every question needs a valid answer.
  const submit = (attempt, given) => call(users.learner, "public.submit_attempt($1, $2)", [attempt, given]);
  const every = (value) => JSON.stringify(Object.fromEntries(started.questions.map((q) => [q.id, value])));
  assert.match((await submit(started.attempt_id, answers(started.questions.slice(1)))).error, /Answer every question/);
  assert.match((await submit(started.attempt_id, every(2))).error, /Answer every question/);
  assert.match((await submit(started.attempt_id, every("0"))).error, /Answer every question/);
  assert.match((await submit(started.attempt_id, every(0.5))).error, /Answer every question/);

  // 4 of 5 right is 80%, but the mandatory question was wrong, so it fails.
  const failed = await submit(started.attempt_id, answers(started.questions, (q) => q.is_mandatory));
  assert.deepEqual([failed.score, failed.passed, failed.mandatory_correct_count, failed.certificate_id], [80, false, 0, null]);
  assert.ok(failed.questions.every((q) => q.correct_index === 0 && q.explanation === "Because"));
  assert.match((await submit(started.attempt_id, answers(started.questions))).error, /already been submitted/);
  assert.equal((await as(users.learner, snapshots, [started.attempt_id])).rows[0].n, 5);

  // All right passes and issues the certificate, dated by the server.
  const retake = await call(users.learner, "public.start_attempt($1)", [course]);
  assert.notEqual(retake.attempt_id, started.attempt_id);
  const passed = await submit(retake.attempt_id, answers(retake.questions));
  assert.deepEqual([passed.score, passed.passed], [100, true]);
  const certificate = (await asOwner("select c.id, c.issued_at = a.submitted_at as dated from public.certificates c join public.quiz_attempts a on a.id = c.attempt_id where c.user_id = $1 and c.course_id = $2", [users.learner, course])).rows[0];
  assert.deepEqual(certificate, { id: passed.certificate_id, dated: true });
});

test("invites: admin-only, and a sign-up uses its invite and joins the invite's group", { skip }, async (t) => {
  const email = `invited.${randomUUID().slice(0, 8)}@test.invalid`;
  assert.match((await as(users.learner, "insert into public.invites (email) values ($1)", [email])).error, /row-level security/);
  assert.match((await as(users.admin, "insert into public.invites (email) values ($1)", [email.toUpperCase()])).error, /check constraint/);
  const invite = (await as(users.admin, "insert into public.invites (email, group_id, invited_by) values ($1, $2, $3) returning id, invited_by", [email, ids.group, users.learner])).rows[0];
  assert.equal(invite.invited_by, users.admin);
  assert.equal((await as(users.learner, "select count(*)::int as n from public.invites")).rows[0].n, 0);

  // Supabase Auth connects as its own role; without an invite it can't create the account.
  const authSignUp = async (address) => {
    await client.query("savepoint signup");
    try {
      await client.query("set local session authorization supabase_auth_admin");
    } catch (error) {
      await client.query("rollback to savepoint signup");
      return { unsupported: error.message };
    }
    try {
      const id = randomUUID();
      await client.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [id, address, { full_name: "Invited" }]);
      await client.query("reset session authorization");
      await client.query("release savepoint signup");
      return { id };
    } catch (error) {
      await client.query("rollback to savepoint signup");
      return { error: error.message };
    }
  };
  const uninvited = await authSignUp(`stranger.${randomUUID().slice(0, 8)}@test.invalid`);
  let invitedId;
  if (uninvited.unsupported) {
    // This database user can't act as Supabase Auth; sign up as the owner instead.
    t.diagnostic(`Refusing uninvited sign-ups was not checked: ${uninvited.unsupported}`);
    invitedId = randomUUID();
    await asOwner("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [invitedId, email, { full_name: "Invited" }]);
  } else {
    assert.match(uninvited.error, /has not been invited/);
    invitedId = (await authSignUp(email)).id;
    assert.ok(invitedId, "an invited email can sign up");
  }

  const used = (await asOwner("select accepted_by, accepted_at from public.invites where id = $1", [invite.id])).rows[0];
  assert.equal(used.accepted_by, invitedId);
  assert.ok(used.accepted_at);
  assert.equal((await asOwner("select added_by from public.group_members where group_id = $1 and user_id = $2", [ids.group, invitedId])).rows[0].added_by, users.admin);
  // A used invite is a record: it can't be withdrawn. An unused one can.
  assert.equal((await as(users.admin, "delete from public.invites where id = $1", [invite.id])).count, 0);
  const spare = (await as(users.admin, "insert into public.invites (email) values ($1) returning id", [`spare.${randomUUID().slice(0, 8)}@test.invalid`])).rows[0].id;
  assert.equal((await as(users.admin, "delete from public.invites where id = $1", [spare])).count, 1);
});

test("archived people lose all access, keep their records, and can be restored", { skip }, async () => {
  const course = await makeCourse({ optional: 5 });
  await asOwner("insert into public.course_assignments (course_id, user_id) values ($1, $2)", [course, users.other]);
  const archive = (actor, target, value = "now()") => as(actor, `update public.profiles set archived_at = ${value} where id = $1 returning archived_at, archived_by`, [target]);

  assert.equal((await archive(users.learner, users.learner)).count, 0);
  assert.match((await archive(users.admin, users.admin)).error, /cannot archive yourself/);
  assert.match((await archive(users.admin, users.superAdmin)).error, /Only a super admin/);

  const archived = (await archive(users.admin, users.other, "'2000-01-01'")).rows[0];
  assert.equal(archived.archived_by, users.admin);
  assert.ok(new Date(archived.archived_at) > new Date("2020-01-01"), "the database sets the time");

  // The archived person sees only their own profile row, and nothing else works.
  assert.equal((await as(users.other, "select count(*)::int as n from public.profiles")).rows[0].n, 1);
  assert.equal((await as(users.other, "select count(*)::int as n from public.courses")).rows[0].n, 0);
  assert.equal((await as(users.other, "select count(*)::int as n from public.quiz_attempts")).rows[0].n, 0);
  assert.equal((await as(users.other, "select count(*)::int as n from public.required_courses()")).rows[0].n, 0);
  assert.match((await call(users.other, "public.start_reading($1)", [course])).error, /deactivated/);
  assert.equal((await as(users.other, "update public.profiles set full_name = 'Back again' where id = $1", [users.other])).count, 0);
  assert.equal((await archive(users.other, users.other, "null")).count, 0);
  // They no longer count towards compliance, but their records are still there for admins.
  assert.equal((await as(users.admin, "select count(*)::int as n from public.required_courses() where user_id = $1", [users.other])).rows[0].n, 0);
  assert.ok((await as(users.admin, "select count(*)::int as n from public.quiz_attempts where user_id = $1", [users.other])).rows[0].n > 0);
  assert.equal((await as(users.admin, "select action from public.audit_log where entity_id = $1 order by id desc limit 1", [users.other])).rows[0].action, "profile.archived");

  // An archived admin holds no role.
  await asOwner("update public.profiles set archived_at = now() where id = $1", [users.admin]);
  assert.equal((await as(users.admin, "select count(*)::int as n from public.profiles")).rows[0].n, 1);
  assert.match((await as(users.admin, "insert into public.invites (email) values ('x@test.invalid')")).error, /row-level security/);
  await asOwner("update public.profiles set archived_at = null where id = $1", [users.admin]);

  const restored = (await archive(users.admin, users.other, "null")).rows[0];
  assert.equal(restored.archived_at, null);
  assert.equal(restored.archived_by, null);
  assert.equal((await as(users.other, "select count(*)::int as n from public.required_courses()")).rows[0].n, 1);
});

test("course files: only people who can open the course can read its PDF or video", { skip }, async () => {
  assert.equal((await asOwner("select public from storage.buckets where id = 'course-pdfs'")).rows[0].public, false);
  const course = await makeCourse({ audience: "assigned" });
  const folder = `test-${randomUUID().slice(0, 8)}`;
  await asOwner("insert into storage.objects (bucket_id, name) values ('course-pdfs', $1), ('course-videos', $2)", [`${folder}/deck_1.pdf`, `${folder}/clip.mp4`]);
  await asOwner("update public.course_materials set pdf_url = $2 where course_id = $1", [course, `https://example.supabase.co/storage/v1/object/public/course-pdfs/${folder}/deck_1.pdf`]);
  await asOwner("insert into public.course_materials (course_id, position, title, kind, video_path) values ($1, 2, 'Clip', 'video', $2)", [course, `${folder}/clip.mp4`]);
  const files = async (userId) => (await as(userId, "select count(*)::int as n from storage.objects where name like $1", [`${folder}/%`])).rows[0].n;

  assert.equal(await files(users.learner), 0);
  assert.equal(await files(users.admin), 2);
  await asOwner("insert into public.course_assignments (course_id, user_id, required) values ($1, $2, false)", [course, users.learner]);
  assert.equal(await files(users.learner), 2);
  assert.equal(await files(users.other), 0);
  // A similar name in another folder doesn't match (the underscore isn't a wildcard).
  await asOwner("insert into storage.objects (bucket_id, name) values ('course-pdfs', $1)", [`${folder}/deckx1.pdf`]);
  assert.equal(await files(users.learner), 2);
  await asOwner("update public.profiles set archived_at = now() where id = $1", [users.learner]);
  assert.equal(await files(users.learner), 0);
  await asOwner("update public.profiles set archived_at = null where id = $1", [users.learner]);
});

test("who can see a course: hidden by default, given to groups or people, or open to everyone", { skip }, async () => {
  const course = await makeCourse({ optional: 5 });
  await asOwner("update public.courses set audience = default where id = $1", [course]);
  const sees = async (userId) => (await as(userId, "select count(*)::int as n from public.courses where id = $1", [course])).rows[0].n === 1;
  const decks = async (userId) => (await as(userId, "select count(*)::int as n from public.course_materials where course_id = $1", [course])).rows[0].n;
  const required = async (userId) => (await as(userId, "select count(*)::int as n from public.required_courses() where user_id = $1 and course_id = $2", [userId, course])).rows[0].n;
  const group = (await asOwner("insert into public.groups (name) values ($1) returning id", [`Titan ${randomUUID().slice(0, 6)}`])).rows[0].id;
  await asOwner("insert into public.group_members (group_id, user_id) values ($1, $2)", [group, users.learner]);

  // New courses are hidden from everyone but admins, and can't be opened.
  assert.equal((await asOwner("select audience from public.courses where id = $1", [course])).rows[0].audience, "assigned");
  assert.equal(await sees(users.learner), false);
  assert.equal(await decks(users.learner), 0);
  assert.equal(await sees(users.admin), true);
  assert.match((await call(users.learner, "public.start_reading($1)", [course])).error, /not available/);
  assert.match((await call(users.learner, "public.start_attempt($1)", [course])).error, /not available/);

  // Given to a group as optional: members see and open it, but it isn't required. Others still can't.
  const assignment = (await as(users.admin, "insert into public.course_assignments (course_id, group_id, required) values ($1, $2, false) returning id", [course, group])).rows[0].id;
  assert.equal(await sees(users.learner), true);
  assert.equal(await decks(users.learner), 1);
  assert.equal(await required(users.learner), 0);
  assert.equal((await as(users.learner, "select c.can_open from public.courses c where c.id = $1", [course])).rows[0].can_open, true);
  assert.equal(await sees(users.other), false);
  assert.match((await call(users.other, "public.start_reading($1)", [course])).error, /not available/);
  const session = (await call(users.learner, "public.start_reading($1)", [course])).session_id;
  assert.ok(session);

  // Switching it to required counts it, and the change is in the course's history.
  assert.equal((await as(users.admin, "update public.course_assignments set required = true where id = $1", [assignment])).count, 1);
  assert.equal(await required(users.learner), 1);
  const audit = await as(users.admin, "select action, details->'required'->>'to' as to from public.audit_log where entity_type = 'course_assignment' and details->>'course_id' = $1 order by id desc limit 1", [course]);
  assert.deepEqual(audit.rows[0], { action: "course_assignment.update", to: "true" });

  // Learners can't change who sees a course, or give it to themselves.
  assert.equal((await as(users.other, "update public.courses set audience = 'everyone' where id = $1", [course])).count, 0);
  assert.match((await as(users.other, "insert into public.course_assignments (course_id, user_id, required) values ($1, $2, false)", [course, users.other])).error, /row-level security/);
  assert.match((await as(users.admin, "update public.courses set audience = 'nobody' where id = $1", [course])).error, /courses_audience_check/);

  // Taken away again: the title stays visible to someone with history, but nothing opens.
  await as(users.admin, "delete from public.course_assignments where id = $1", [assignment]);
  assert.equal(await sees(users.learner), true);
  assert.equal((await as(users.learner, "select c.can_open from public.courses c where c.id = $1", [course])).rows[0].can_open, false);
  assert.equal(await decks(users.learner), 0);
  assert.match((await call(users.learner, "public.finish_reading($1)", [session])).error, /not available/);

  // Open to everyone: every signed-in person sees it, unless it's switched off.
  await as(users.admin, "update public.courses set audience = 'everyone' where id = $1", [course]);
  assert.equal(await sees(users.other), true);
  assert.equal(await required(users.other), 0);
  await as(users.admin, "update public.courses set is_active = false where id = $1", [course]);
  assert.equal(await sees(users.other), false);
  assert.equal(await sees(users.admin), true);
});

test("videos: admin-only, no reading questions, no minimum time, finished once every video is watched", { skip }, async () => {
  // A reading-only course with a long minimum time and two videos, and no PDF.
  const course = (await asOwner("insert into public.courses (code, title, read_seconds, view_only, audience) values ($1, 'Video fixture', 600, true, 'everyone') returning id",
    [`TEST-${randomUUID().slice(0, 6)}`])).rows[0].id;
  const addVideo = (userId, position) => as(userId,
    "insert into public.course_materials (course_id, position, title, kind, video_path, duration_seconds) values ($1, $2, 'Video', 'video', 'test/v.mp4', 90) returning id", [course, position]);
  assert.match((await addVideo(users.learner, 1)).error, /row-level security/);
  const first = (await addVideo(users.admin, 1)).rows[0].id;
  const second = (await addVideo(users.admin, 2)).rows[0].id;

  // A material is a PDF or a video, never neither or both.
  assert.match((await asOwner("insert into public.course_materials (course_id, position, title, kind, pdf_url) values ($1, 3, 'x', 'video', '/x.pdf')", [course])).error, /course_materials_kind_check/);
  assert.match((await asOwner("insert into public.course_materials (course_id, position, title, kind) values ($1, 3, 'x', 'pdf')", [course])).error, /course_materials_kind_check/);

  // Reading questions can't go on a video.
  assert.match((await as(users.admin,
    "insert into public.questions (course_id, material_id, question_type, page_number, question_text, options, correct_index) values ($1, $2, 'reading_test', 1, 'Q', '[\"a\",\"b\"]', 0)",
    [course, first])).error, /only go on a PDF deck/);

  // Video bucket: private, admin uploads only, MP4 only.
  assert.deepEqual((await asOwner("select public, allowed_mime_types from storage.buckets where id = 'course-videos'")).rows[0], { public: false, allowed_mime_types: ["video/mp4"] });
  assert.match((await as(users.learner, "insert into storage.objects (bucket_id, name, owner) values ('course-videos', 'test/x.mp4', $1)", [users.learner])).error, /row-level security/);

  // No minimum time for a video-only course, but every video must be watched to the end.
  const reading = await call(users.other, "public.start_reading($1)", [course]);
  assert.deepEqual(reading.watched_videos, []);
  assert.match((await call(users.other, "public.finish_reading($1)", [reading.session_id])).error, /Watch every video/);
  // Learners can only mark their own session, and only the course's videos.
  assert.match((await call(users.learner, "public.mark_video_watched($1, $2)", [reading.session_id, first])).error, /not part of your reading session/);
  const otherCourse = await makeCourse();
  const pdfDeck = (await asOwner("select id from public.course_materials where course_id = $1", [otherCourse])).rows[0].id;
  assert.match((await call(users.other, "public.mark_video_watched($1, $2)", [reading.session_id, pdfDeck])).error, /not part of your reading session/);
  assert.match((await as(users.other, "insert into public.reading_session_videos (session_id, material_id) values ($1, $2)", [reading.session_id, first])).error, /permission denied|row-level security/);

  const afterFirst = await call(users.other, "public.mark_video_watched($1, $2)", [reading.session_id, first]);
  assert.deepEqual(afterFirst.watched_videos, [first]);
  await call(users.other, "public.mark_video_watched($1, $2)", [reading.session_id, first]);
  assert.match((await call(users.other, "public.finish_reading($1)", [reading.session_id])).error, /Watch every video/);
  await call(users.other, "public.mark_video_watched($1, $2)", [reading.session_id, second]);
  // Reloading the page keeps what was watched.
  assert.deepEqual((await call(users.other, "public.start_reading($1)", [course])).watched_videos, [first, second]);
  const finished = await call(users.other, "public.finish_reading($1, true)", [reading.session_id]);
  assert.ok(finished.certificate_id, "a reading-only video course issues its certificate without waiting");

  // Adding a PDF brings back the course's minimum reading time.
  await asOwner("insert into public.course_materials (course_id, position, title, pdf_url) values ($1, 3, 'Deck', '/deck.pdf')", [course]);
  const mixed = await call(users.learner, "public.start_reading($1)", [course]);
  await call(users.learner, "public.mark_video_watched($1, $2)", [mixed.session_id, first]);
  await call(users.learner, "public.mark_video_watched($1, $2)", [mixed.session_id, second]);
  assert.match((await call(users.learner, "public.finish_reading($1)", [mixed.session_id])).error, /minimum reading time/);
});

test("required for everyone (019): counts for every active person only while open to everyone", { skip }, async () => {
  const course = await makeCourse({ optional: 5 });
  const required = async (userId) => (await as(users.admin, "select count(*)::int as n from public.required_courses() where user_id = $1 and course_id = $2", [userId, course])).rows[0].n;

  // Open to everyone but optional: nobody has to do it.
  assert.equal(await required(users.learner), 0);

  // Required for everyone: every person, admins included, has to; learners see it as their own.
  await as(users.admin, "update public.courses set everyone_required = true where id = $1", [course]);
  assert.equal(await required(users.learner), 1);
  assert.equal(await required(users.other), 1);
  assert.equal(await required(users.admin), 1);
  assert.equal((await as(users.learner, "select count(*)::int as n from public.required_courses() where course_id = $1", [course])).rows[0].n, 1);

  // Not while it's only given to chosen people, or archived.
  await asOwner("update public.courses set audience = 'assigned' where id = $1", [course]);
  assert.equal(await required(users.learner), 0);
  await asOwner("update public.courses set audience = 'everyone', archived_at = now() where id = $1", [course]);
  assert.equal(await required(users.learner), 0);
});

test("per-deck reading time (019): a deck's own time replaces the course's, and they add up", { skip }, async () => {
  const course = await makeCourse({ viewOnly: true, readSeconds: 60 });
  await asOwner("insert into public.course_materials (course_id, position, title, pdf_url, read_seconds) values ($1, 2, 'Long deck', '/long.pdf', 600)", [course]);
  // Deck 1 uses the course's 60 s, deck 2 its own 600 s.
  assert.equal((await asOwner("select public.course_min_reading_seconds($1) as s", [course])).rows[0].s, 660);
  // Videos can't have a reading time.
  assert.match((await asOwner("insert into public.course_materials (course_id, position, title, kind, video_path, read_seconds) values ($1, 3, 'Clip', 'video', 'x/clip.mp4', 30)", [course])).error, /read_seconds_check/);

  const { session_id: session } = await call(users.other, "public.start_reading($1)", [course]);
  await asOwner("update public.reading_sessions set started_at = now() - interval '5 minutes' where id = $1", [session]);
  assert.match((await call(users.other, "public.finish_reading($1)", [session])).error, /minimum reading time/);
  await asOwner("update public.reading_sessions set started_at = now() - interval '12 minutes' where id = $1", [session]);
  assert.ok((await call(users.other, "public.finish_reading($1, true)", [session])).certificate_id);
});

test("WordPress progress (023): only admins read it, and nobody but the loader writes or claims it", { skip }, async () => {
  const email = `wp.${randomUUID().slice(0, 8)}@test.invalid`;
  await asOwner("insert into public.legacy_progress (email, wp_course_id, completed_at) values ($1, 1, now())", [email]);
  assert.equal((await as(users.learner, "select * from public.legacy_progress where email = $1", [email])).rows.length, 0);
  assert.equal((await as(users.admin, "select * from public.legacy_progress where email = $1", [email])).rows.length, 1);
  assert.ok((await as(users.admin, "insert into public.legacy_progress (email, wp_course_id, completed_at) values ($1, 2, now())", [email])).error);
  assert.equal((await as(users.admin, "update public.legacy_progress set score = 1 where email = $1", [email])).count, 0);
  assert.match((await call(users.admin, "public.claim_legacy_progress($1)", [users.learner])).error, /permission denied/);
  assert.match((await call(users.admin, "public.claim_legacy_progress_existing()")).error, /permission denied/);
});

test("WordPress progress (023): signing up turns it into records with the WordPress date", { skip }, async () => {
  const quizCourse = await makeCourse({ optional: 5 });
  const readingCourse = await makeCourse({ viewOnly: true, readSeconds: 600 });
  const [quizCode, readingCode] = await Promise.all([quizCourse, readingCourse].map(async (id) =>
    (await asOwner("select code from public.courses where id = $1", [id])).rows[0].code));
  const email = `wp.${randomUUID().slice(0, 8)}@test.invalid`;
  const add = (course, code, at, score) => asOwner(
    "insert into public.legacy_progress (email, wp_course_id, course_code, completed_at, score) values ($1, $2, $3, $4, $5)",
    [email, course, code, at, score]);
  await add(1, quizCode, "2025-03-04T15:00:00Z", 85);
  await add(2, readingCode, "2024-11-20T09:30:00Z", null);
  await add(3, null, "2025-01-01T00:00:00Z", null);           // course not in this app
  await add(4, "NOT-LOADED-YET", "2025-01-01T00:00:00Z", 90);  // waits for the course

  const id = randomUUID();
  await asOwner("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [id, email, { full_name: "WordPress Learner" }]);

  const certificates = (await asOwner("select course_id, issued_at, certificate_number, recipient_name from public.certificates where user_id = $1 order by issued_at", [id])).rows;
  assert.equal(certificates.length, 2);
  assert.equal(certificates[0].course_id, readingCourse);
  assert.equal(certificates[0].issued_at.toISOString(), "2024-11-20T09:30:00.000Z");
  assert.match(certificates[0].certificate_number, /^MXO-2024-/);
  assert.equal(certificates[1].course_id, quizCourse);
  assert.equal(certificates[1].issued_at.toISOString(), "2025-03-04T15:00:00.000Z");
  assert.equal(certificates[1].recipient_name, "WordPress Learner");

  const attempt = (await asOwner("select score, passed, status from public.quiz_attempts where user_id = $1", [id])).rows;
  assert.deepEqual(attempt, [{ score: 85, passed: true, status: "completed" }]);
  const sessions = (await asOwner("select count(*)::int as n from public.reading_sessions where user_id = $1 and checkpoint_passed and completed_at is not null", [id])).rows[0].n;
  assert.equal(sessions, 2);
  // A full set of attempts is still left, and the learner sees both courses as their own history.
  assert.equal(await call(id, "public.attempts_remaining($1, $2)", [id, quizCourse]), 3);
  assert.equal((await as(id, "select count(*)::int as n from public.certificates")).rows[0].n, 2);

  const results = (await asOwner("select wp_course_id, claimed_at is not null as claimed, result from public.legacy_progress where email = $1 order by wp_course_id", [email])).rows;
  assert.deepEqual(results.map((row) => [row.wp_course_id, row.claimed, row.result]), [
    [1, true, "claimed"], [2, true, "claimed"], [3, true, "kept: course not in this app"], [4, false, null],
  ]);
});

test("WordPress progress (023): existing accounts are caught up once, and certificates aren't doubled", { skip }, async () => {
  const course = await makeCourse({ viewOnly: true });
  const code = (await asOwner("select code from public.courses where id = $1", [course])).rows[0].code;
  const email = (await asOwner("select email from public.profiles where id = $1", [users.other])).rows[0].email;
  const learnerEmail = (await asOwner("select email from public.profiles where id = $1", [users.learner])).rows[0].email;
  const testCode = (await asOwner("select code from public.courses where id = $1", [ids.course])).rows[0].code;
  await asOwner("insert into public.legacy_progress (email, wp_course_id, course_code, completed_at) values ($1, 10, $2, '2025-06-01Z')", [email, code]);
  // The learner already passed this course here (see before()).
  await asOwner("insert into public.legacy_progress (email, wp_course_id, course_code, completed_at, score) values ($1, 11, $2, '2025-06-01Z', 90)", [learnerEmail, testCode]);

  assert.ok((await asOwner("select public.claim_legacy_progress_existing() as n")).rows[0].n >= 1);
  assert.equal((await asOwner("select public.claim_legacy_progress_existing() as n")).rows[0].n, 0);
  assert.equal((await asOwner("select count(*)::int as n from public.certificates where user_id = $1 and course_id = $2", [users.other, course])).rows[0].n, 1);
  assert.equal((await asOwner("select result from public.legacy_progress where email = $1 and wp_course_id = 11", [learnerEmail])).rows[0].result, "skipped: already has a certificate");
  assert.equal((await asOwner("select count(*)::int as n from public.quiz_attempts where user_id = $1 and course_id = $2", [users.learner, ids.course])).rows[0].n, 1);
});

// Emails queued (not yet sent) in this transaction after `since`, as Resend request bodies.
// Rolled back with everything else, so nothing is ever sent.
async function queuedEmails(since) {
  const { rows } = await asOwner("select convert_from(body, 'utf8')::jsonb as body from net.http_request_queue where url like 'https://api.resend.com/%' and id > $1 order by id", [since]);
  return rows.flatMap((row) => (Array.isArray(row.body) ? row.body : [row.body]));
}
async function queueMark() {
  return (await asOwner("select coalesce(max(id), 0) as id from net.http_request_queue")).rows[0].id;
}
async function resendSetUp() {
  return (await asOwner("select public.alert_setting('resend_api_key') is not null as on")).rows[0].on;
}
async function emailOf(id) {
  return (await asOwner("select email from public.profiles where id = $1", [id])).rows[0].email;
}

test("course emails (024): giving a course emails each new person once, not those who had it or finished it", { skip }, async (t) => {
  if (!await resendSetUp()) return t.skip("resend_api_key isn't in Vault");
  await asOwner("delete from vault.secrets where name = 'course_emails'");
  const course = await makeCourse({ audience: "assigned" });
  const group = (await asOwner("insert into public.groups (name) values ($1) returning id", [`Mail ${randomUUID().slice(0, 6)}`])).rows[0].id;
  await asOwner("insert into public.group_members (group_id, user_id) values ($1, $2), ($1, $3), ($1, $4)", [group, users.learner, users.other, users.admin]);
  // The admin already has it directly; the other person already finished it.
  await asOwner("insert into public.course_assignments (course_id, user_id) values ($1, $2)", [course, users.admin]);
  await asOwner("insert into public.quiz_attempts (user_id, course_id, status, score, passed, submitted_at) values ($1, $2, 'completed', 100, true, now())", [users.other, course]);

  let mark = await queueMark();
  assert.equal((await as(users.admin, "insert into public.course_assignments (course_id, group_id) values ($1, $2)", [course, group])).count, 1);
  let sent = await queuedEmails(mark);
  assert.deepEqual(sent.map((email) => email.to), [[await emailOf(users.learner)]]);
  assert.match(sent[0].subject, /New course: Fixture$/);
  assert.ok(sent[0].from);

  // Joining a group with courses emails the newcomer.
  mark = await queueMark();
  await as(users.admin, "insert into public.group_members (group_id, user_id) values ($1, $2)", [group, users.superAdmin]);
  sent = await queuedEmails(mark);
  assert.deepEqual(sent.map((email) => email.to), [[await emailOf(users.superAdmin)]]);

  // Switched off: nothing.
  await asOwner("select vault.create_secret('off', 'course_emails')");
  mark = await queueMark();
  await as(users.admin, "delete from public.group_members where group_id = $1 and user_id = $2", [group, users.superAdmin]);
  await as(users.admin, "insert into public.group_members (group_id, user_id) values ($1, $2)", [group, users.superAdmin]);
  assert.equal((await queuedEmails(mark)).length, 0);
  await asOwner("delete from vault.secrets where name = 'course_emails'");
});

test("course emails (024): optional made required, and switching a course on, email the people it's for", { skip }, async (t) => {
  if (!await resendSetUp()) return t.skip("resend_api_key isn't in Vault");
  const course = await makeCourse({ audience: "assigned" });
  let mark = await queueMark();
  const assignment = (await as(users.admin, "insert into public.course_assignments (course_id, user_id, required) values ($1, $2, false) returning id", [course, users.other])).rows[0].id;
  let sent = await queuedEmails(mark);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /New course available: /);

  mark = await queueMark();
  await as(users.admin, "update public.course_assignments set required = true where id = $1", [assignment]);
  sent = await queuedEmails(mark);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /New course: /);

  // Given while switched off: no email until it's switched on.
  const hidden = await makeCourse({ audience: "assigned" });
  await asOwner("update public.courses set is_active = false where id = $1", [hidden]);
  mark = await queueMark();
  await as(users.admin, "insert into public.course_assignments (course_id, user_id) values ($1, $2)", [hidden, users.other]);
  assert.equal((await queuedEmails(mark)).length, 0);
  await as(users.admin, "update public.courses set is_active = true where id = $1", [hidden]);
  sent = await queuedEmails(mark);
  assert.deepEqual(sent.map((email) => email.to), [[await emailOf(users.other)]]);
});

test("invites (024): a batch of invites goes out as one request", { skip }, async (t) => {
  if (!await resendSetUp()) return t.skip("resend_api_key isn't in Vault");
  if (!(await asOwner("select public.alert_setting('portal_url') is not null as on")).rows[0].on) return t.skip("portal_url isn't in Vault");
  const mark = await queueMark();
  const emails = [1, 2, 3].map((n) => `invite${n}.${randomUUID().slice(0, 6)}@test.invalid`);
  assert.equal((await as(users.admin, "insert into public.invites (email) select unnest($1::text[])", [emails])).count, 3);
  const requests = (await asOwner("select count(*)::int as n from net.http_request_queue where id > $1 and url = 'https://api.resend.com/emails/batch'", [mark])).rows[0].n;
  assert.equal(requests, 1);
  assert.deepEqual((await queuedEmails(mark)).map((email) => email.to[0]).sort(), emails.sort());
});

test("reminders (024): admins only, unfinished required courses, not twice in a day", { skip }, async () => {
  const course = await makeCourse({ audience: "assigned" });
  await asOwner("insert into public.course_assignments (course_id, user_id) values ($1, $2)", [course, users.other]);
  assert.ok((await call(users.learner, "public.send_training_reminders($1)", [[users.other]])).error);

  const first = await call(users.admin, "public.send_training_reminders($1)", [[users.other]]);
  assert.equal(first.sent, 1);
  assert.equal(first.recent, 0);
  const again = await call(users.admin, "public.send_training_reminders($1)", [[users.other]]);
  assert.deepEqual(again, { sent: 0, recent: 1, held: 0, done: 0 });
  assert.ok((await as(users.admin, "select course_count from public.training_reminders where user_id = $1", [users.other])).rows[0].course_count >= 1);
  assert.equal((await as(users.learner, "select count(*)::int as n from public.training_reminders")).rows[0].n, 0);
});

test("reminders (028): a send stops at today's email limit and holds the rest", { skip }, async () => {
  const course = await makeCourse({ audience: "assigned" });
  await asOwner("insert into public.course_assignments (course_id, user_id) values ($1, $2), ($1, $3)", [course, users.learner, users.admin]);
  await asOwner("delete from public.training_reminders where user_id = any($1)", [[users.learner, users.admin]]);
  await asOwner("delete from vault.secrets where name = 'daily_email_limit'");
  const today = (await asOwner("select coalesce((select emails from public.email_sends where sent_on = (now() at time zone 'utc')::date), 0) as n")).rows[0].n;
  await asOwner("select vault.create_secret($1, 'daily_email_limit')", [String(today + 1)]);
  try {
    const first = await call(users.admin, "public.send_training_reminders($1)", [[users.learner, users.admin]]);
    assert.equal(first.sent, 1);
    assert.equal(first.held, 1);
    assert.equal((await asOwner("select count(*)::int as n from public.training_reminders where user_id = any($1)", [[users.learner, users.admin]])).rows[0].n, 1, "held people aren't logged");
  } finally {
    await asOwner("delete from vault.secrets where name = 'daily_email_limit'");
  }
});

test("automatic reminders (029): off by default, every reminder_days, never from the app", { skip }, async () => {
  const course = await makeCourse({ audience: "assigned" });
  await asOwner("insert into public.course_assignments (course_id, user_id) values ($1, $2)", [course, users.other]);
  await asOwner("delete from public.training_reminders where user_id = $1", [users.other]);
  const settings = ["auto_reminders", "reminder_days", "daily_email_limit"];
  const run = async () => (await asOwner("select public.send_scheduled_reminders($1) as r", [[users.other]])).rows[0].r;
  assert.ok((await as(users.admin, "select public.send_scheduled_reminders()")).error, "admins can't call it");
  await asOwner("delete from vault.secrets where name = any($1)", [settings]);
  try {
    assert.deepEqual(await run(), { off: true });
    await asOwner("select vault.create_secret('on', 'auto_reminders'), vault.create_secret('none', 'daily_email_limit'), vault.create_secret('100000', 'reminder_days')");
    assert.equal((await run()).sent, 0, "not due yet");
    await asOwner("select vault.update_secret((select id from vault.secrets where name = 'reminder_days'), '0')");
    assert.equal((await run()).sent, 1);
    assert.equal((await asOwner("select sent_by from public.training_reminders where user_id = $1", [users.other])).rows[0].sent_by, null);
    assert.equal((await run()).sent, 0, "not twice in a day");
  } finally {
    await asOwner("delete from vault.secrets where name = any($1)", [settings]);
  }
});

test("help requests (024): sent as yourself, limited, and attempts only when locked out", { skip }, async () => {
  const sent = await as(users.learner, "insert into public.help_requests (user_id, kind, message, page) values ($1, 'problem', 'The PDF won''t load', '/courses') returning user_id", [users.other]);
  assert.equal(sent.error, undefined);
  assert.equal(sent.rows[0].user_id, users.learner, "user_id is always the sender");
  assert.equal((await as(users.other, "select count(*)::int as n from public.help_requests")).rows[0].n, 0);
  assert.equal((await as(users.admin, "select count(*)::int as n from public.help_requests where user_id = $1", [users.learner])).rows[0].n, 1);
  assert.ok((await as(users.learner, "insert into public.help_requests (kind, message) values ('question', '  ')")).error);

  const course = await makeCourse({ optional: 1 });
  assert.match((await as(users.other, "insert into public.help_requests (kind, course_id) values ('attempts', $1)", [course])).error, /still have attempts/);
  for (let i = 0; i < 3; i++) {
    await asOwner("insert into public.quiz_attempts (user_id, course_id, status, score, passed, submitted_at) values ($1, $2, 'completed', 0, false, now())", [users.other, course]);
  }
  assert.equal((await as(users.other, "insert into public.help_requests (kind, course_id) values ('attempts', $1)", [course])).error, undefined);
  assert.match((await as(users.other, "insert into public.help_requests (kind, course_id) values ('attempts', $1)", [course])).error, /Already asked/);

  for (let i = 0; i < 4; i++) await as(users.learner, "insert into public.help_requests (kind, message) values ('question', 'Hi')");
  assert.match((await as(users.learner, "insert into public.help_requests (kind, message) values ('question', 'Hi')")).error, /Too many/);
  assert.equal((await as(users.learner, "update public.help_requests set message = 'x'")).count, 0);
});

test("email choice (025): a change saved with send_emails = false emails nobody, and only that change", { skip }, async (t) => {
  if (!await resendSetUp()) return t.skip("resend_api_key isn't in Vault");
  await asOwner("delete from vault.secrets where name = 'course_emails'");
  const course = await makeCourse({ audience: "assigned" });
  const other = await makeCourse({ audience: "assigned" });
  let mark = await queueMark();
  await as(users.admin, "insert into public.course_assignments (course_id, user_id, send_emails) values ($1, $2, false)", [course, users.other]);
  assert.equal((await queuedEmails(mark)).length, 0);
  assert.equal((await asOwner("select send_emails from public.course_assignments where course_id = $1", [course])).rows[0].send_emails, true, "the flag doesn't stick");
  // The next change emails as normal.
  await as(users.admin, "insert into public.course_assignments (course_id, user_id) values ($1, $2)", [other, users.other]);
  assert.equal((await queuedEmails(mark)).length, 1);

  // Groups and courses too.
  const group = (await asOwner("insert into public.groups (name) values ($1) returning id", [`Quiet ${randomUUID().slice(0, 6)}`])).rows[0].id;
  const groupCourse = await makeCourse({ audience: "assigned" });
  await asOwner("insert into public.course_assignments (course_id, group_id) values ($1, $2)", [groupCourse, group]);
  mark = await queueMark();
  await as(users.admin, "insert into public.group_members (group_id, user_id, send_emails) values ($1, $2, false)", [group, users.learner]);
  const hidden = await makeCourse({ audience: "assigned" });
  await asOwner("update public.courses set is_active = false where id = $1", [hidden]);
  await asOwner("insert into public.course_assignments (course_id, user_id) values ($1, $2)", [hidden, users.learner]);
  await as(users.admin, "update public.courses set is_active = true, send_emails = false where id = $1", [hidden]);
  assert.equal((await queuedEmails(mark)).length, 0);
});

test("email choice (025): invites saved with send_emails = false aren't emailed, and today's emails are counted", { skip }, async (t) => {
  if (!await resendSetUp()) return t.skip("resend_api_key isn't in Vault");
  if (!(await asOwner("select public.alert_setting('portal_url') is not null as on")).rows[0].on) return t.skip("portal_url isn't in Vault");
  const before = (await asOwner("select coalesce((select emails from public.email_sends where sent_on = (now() at time zone 'utc')::date), 0) as n")).rows[0].n;
  const mark = await queueMark();
  const quiet = [1, 2].map((n) => `quiet${n}.${randomUUID().slice(0, 6)}@test.invalid`);
  await as(users.admin, "insert into public.invites (email, send_emails) select unnest($1::text[]), false", [quiet]);
  assert.equal((await queuedEmails(mark)).length, 0);
  assert.equal((await asOwner("select count(*)::int as n from public.invites where email = any($1) and not send_emails", [quiet])).rows[0].n, 2);

  await as(users.admin, "insert into public.invites (email) values ($1)", [`loud.${randomUUID().slice(0, 6)}@test.invalid`]);
  assert.equal((await queuedEmails(mark)).length, 1);
  const preview = await call(users.admin, "public.email_preview()");
  assert.equal(preview.sent_today, before + 1);
});

test("email choice (025): the preview counts who a change would email, for admins only", { skip }, async () => {
  await asOwner("delete from vault.secrets where name = 'course_emails'");
  const course = await makeCourse({ audience: "assigned" });
  const group = (await asOwner("insert into public.groups (name) values ($1) returning id", [`Preview ${randomUUID().slice(0, 6)}`])).rows[0].id;
  await asOwner("insert into public.group_members (group_id, user_id) values ($1, $2), ($1, $3), ($1, $4)", [group, users.learner, users.other, users.admin]);
  // The admin already has it; the other person finished it.
  await asOwner("insert into public.course_assignments (course_id, user_id) values ($1, $2)", [course, users.admin]);
  await asOwner("insert into public.quiz_attempts (user_id, course_id, status, score, passed, submitted_at) values ($1, $2, 'completed', 100, true, now())", [users.other, course]);

  assert.ok((await call(users.learner, "public.email_preview($1::uuid[])", [[course]])).error);
  const give = await call(users.admin, "public.email_preview(p_course_ids => $1::uuid[], p_group_ids => $2::uuid[])", [[course], [group]]);
  assert.equal(give.people, 1);
  assert.ok("sent_today" in give && "daily_limit" in give);

  await asOwner("update public.courses set is_active = false where id = $1", [course]);
  assert.equal((await call(users.admin, "public.email_preview(p_course_ids => $1::uuid[], p_group_ids => $2::uuid[])", [[course], [group]])).people, 0, "a draft course emails nobody");
  assert.equal((await call(users.admin, "public.email_preview(p_course_ids => $1::uuid[], p_switch_on => true)", [[course]])).people, 1, "switching on emails the admin it was given to");

  await asOwner("select vault.create_secret('none', 'daily_email_limit')");
  assert.equal((await call(users.admin, "public.email_preview()")).daily_limit, null);
  await asOwner("delete from vault.secrets where name = 'daily_email_limit'");
});

test("acknowledgement (030): reading-only courses need the tick to finish, and it's recorded; others don't", { skip }, async () => {
  const course = await makeCourse({ viewOnly: true });
  const { session_id: session } = await call(users.other, "public.start_reading($1)", [course]);
  const record = async () => (await asOwner(
    "select rs.checkpoint_passed, rs.acknowledged_at is not null as acknowledged, (select count(*)::int from public.certificates c where c.reading_session_id = rs.id) as certificates from public.reading_sessions rs where rs.id = $1",
    [session])).rows[0];

  // Without the tick (or with it unticked): refused, nothing recorded, no certificate.
  assert.match((await call(users.other, "public.finish_reading($1)", [session])).error, /Tick the acknowledgement/);
  assert.match((await call(users.other, "public.finish_reading($1, false)", [session])).error, /Tick the acknowledgement/);
  assert.deepEqual(await record(), { checkpoint_passed: false, acknowledged: false, certificates: 0 });
  // Learners can't set the date themselves.
  assert.equal((await as(users.other, "update public.reading_sessions set acknowledged_at = now() where id = $1", [session])).count, 0);

  // With it: finished, acknowledged and certified.
  assert.ok((await call(users.other, "public.finish_reading($1, true)", [session])).certificate_id);
  assert.deepEqual(await record(), { checkpoint_passed: true, acknowledged: true, certificates: 1 });

  // A course with an assessment finishes its reading without the tick, and records none.
  const tested = await makeCourse({ optional: 5 });
  const { session_id: testedSession } = await call(users.other, "public.start_reading($1)", [tested]);
  assert.ok(!(await call(users.other, "public.finish_reading($1)", [testedSession])).error);
  assert.equal((await asOwner("select acknowledged_at from public.reading_sessions where id = $1", [testedSession])).rows[0].acknowledged_at, null);
});

test("acknowledgement (030): a WordPress acknowledgement date carries over to reading-only courses only", { skip }, async () => {
  const readingCourse = await makeCourse({ viewOnly: true });
  const quizCourse = await makeCourse({ optional: 5 });
  const [readingCode, quizCode] = await Promise.all([readingCourse, quizCourse].map(async (id) =>
    (await asOwner("select code from public.courses where id = $1", [id])).rows[0].code));
  const email = `wp.${randomUUID().slice(0, 8)}@test.invalid`;
  await asOwner("insert into public.legacy_progress (email, wp_course_id, course_code, completed_at, acknowledged_at) values ($1, 1, $2, '2025-06-30T18:20:00Z', '2025-06-30T18:21:00Z')", [email, readingCode]);
  await asOwner("insert into public.legacy_progress (email, wp_course_id, course_code, completed_at, score, acknowledged_at) values ($1, 2, $2, '2025-07-01Z', 90, '2025-07-01Z')", [email, quizCode]);

  const id = randomUUID();
  await asOwner("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [id, email, { full_name: "WordPress Learner" }]);
  const sessions = (await asOwner("select course_id, acknowledged_at from public.reading_sessions where user_id = $1", [id])).rows;
  assert.equal(sessions.find((s) => s.course_id === readingCourse).acknowledged_at.toISOString(), "2025-06-30T18:21:00.000Z");
  assert.equal(sessions.find((s) => s.course_id === quizCourse).acknowledged_at, null);
});

test("certificate source (031): carried-over certificates say previous_portal; earned ones say app", { skip }, async () => {
  const readingCourse = await makeCourse({ viewOnly: true });
  const quizCourse = await makeCourse({ optional: 5 });
  const [readingCode, quizCode] = await Promise.all([readingCourse, quizCourse].map(async (id) =>
    (await asOwner("select code from public.courses where id = $1", [id])).rows[0].code));
  const email = `wp.${randomUUID().slice(0, 8)}@test.invalid`;
  await asOwner("insert into public.legacy_progress (email, wp_course_id, course_code, completed_at) values ($1, 1, $2, '2025-06-30Z')", [email, readingCode]);
  await asOwner("insert into public.legacy_progress (email, wp_course_id, course_code, completed_at, score) values ($1, 2, $2, '2025-07-01Z', 90)", [email, quizCode]);

  const id = randomUUID();
  await asOwner("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [id, email, { full_name: "Previous Portal Learner" }]);
  const sources = (await asOwner("select course_id, source from public.certificates where user_id = $1", [id])).rows;
  assert.equal(sources.length, 2);
  assert.ok(sources.every((row) => row.source === "previous_portal"));

  const earned = await makeCourse({ viewOnly: true });
  await asOwner("insert into public.reading_sessions (user_id, course_id, started_at, checkpoint_passed, completed_at) values ($1, $2, now(), true, now())", [id, earned]);
  const fresh = (await asOwner("select source from public.certificates where user_id = $1 and course_id = $2", [id, earned])).rows;
  assert.deepEqual(fresh.map((row) => row.source), ["app"]);
});
