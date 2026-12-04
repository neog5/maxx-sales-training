// Loads WordPress progress (tmp/wp-import/progress.json, from export-progress.js) into
// legacy_progress (migration 023). Nothing is emailed and no account is made: each person's
// finished courses turn into training records when they sign up. People who already have an
// account are caught up straight away.
//
//   node scripts/wp-import/load-progress.mjs <env file>                    dry run
//   node scripts/wp-import/load-progress.mjs <env file> --apply            writes it
//   node scripts/wp-import/load-progress.mjs <env file> --apply --email a@x.com,b@x.com
//
// The env file needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY; a value left
// empty in the file is taken from the shell instead ($env:SUPABASE_SERVICE_ROLE_KEY = '...'). Safe to rerun:
// rows are matched by email and WordPress course, and existing ones are left alone.
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { buildProgressRows } from "./progress.mjs";

const [envFile, ...flags] = process.argv.slice(2);
if (!envFile) throw new Error("Usage: node scripts/wp-import/load-progress.mjs <env file> [--apply] [--email a@x.com,b@x.com]");
const apply = flags.includes("--apply");
const onlyEmails = flags.includes("--email")
  ? new Set(flags[flags.indexOf("--email") + 1].split(",").map((email) => email.trim().toLowerCase()))
  : null;

const fileEnv = parseEnv(fs.readFileSync(envFile, "utf8"));
const setting = (name) => fileEnv[name] || process.env[name];
const env = { NEXT_PUBLIC_SUPABASE_URL: setting("NEXT_PUBLIC_SUPABASE_URL"), SUPABASE_SERVICE_ROLE_KEY: setting("SUPABASE_SERVICE_ROLE_KEY") };
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error(`Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in ${envFile} or in the shell`);
const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const check = (result) => {
  if (result.error) throw new Error(result.error.message);
  return result.data;
};

const dir = path.resolve("tmp/wp-import");
const read = (file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
const exported = read("progress.json");
const { courses } = read("manifest.json");
const quizzes = read("quizzes.json");

let { rows, notes } = buildProgressRows(exported, { courses, quizzes });
if (onlyEmails) {
  rows = rows.filter((row) => onlyEmails.has(row.email));
  notes = notes.filter((note) => onlyEmails.has(note.email));
  const missing = [...onlyEmails].filter((email) => !exported.users.some((user) => String(user.email).toLowerCase() === email));
  if (missing.length) console.log(`Not on WordPress: ${missing.join(", ")}\n`);
}

const host = new URL(env.NEXT_PUBLIC_SUPABASE_URL).host;
console.log(`${apply ? "Loading into" : "Dry run against"} ${host} · export from ${exported.exported_at}\n`);

const codes = check(await supabase.from("courses").select("code, archived_at"));
const codeSet = new Set(codes.filter((course) => !course.archived_at).map((course) => course.code));
const profiles = check(await supabase.from("profiles").select("email").limit(10000));
const hasAccount = new Set(profiles.map((profile) => String(profile.email).toLowerCase()));

const byCourse = new Map();
for (const row of rows) {
  const key = row.course_code || `(not in app) WP ${row.wp_course_id}`;
  byCourse.set(key, (byCourse.get(key) || 0) + 1);
}
const people = new Set(rows.map((row) => row.email));
console.log(`${rows.length} finished courses for ${people.size} people (${[...people].filter((email) => hasAccount.has(email)).length} already have an account)\n`);
for (const [key, count] of [...byCourse].sort()) {
  const missing = !key.startsWith("(") && !codeSet.has(key) ? "  ← course not on this project yet: waits" : "";
  console.log(`  ${key.padEnd(28)} ${String(count).padStart(4)}${missing}`);
}
if (notes.length) {
  console.log(`\nLeft out (${notes.length}):`);
  for (const note of notes) console.log(`  ${note.email || note.user}: ${note.note}`);
}

if (!apply) {
  console.log("\nDry run: nothing written. Add --apply to load.");
  process.exit(0);
}

for (let i = 0; i < rows.length; i += 500) {
  check(await supabase.from("legacy_progress").upsert(rows.slice(i, i + 500), { onConflict: "email,wp_course_id", ignoreDuplicates: true }));
}
const claimed = check(await supabase.rpc("claim_legacy_progress_existing"));
console.log(`\nLoaded. ${claimed} became training records for people who already have an account; the rest wait for sign-up.`);

const waiting = check(await supabase.from("legacy_progress").select("result").is("claimed_at", null).not("result", "is", null));
if (waiting.length) console.log(`${waiting.length} failed to claim; see legacy_progress.result.`);
