// Builds the whole schema on an EMPTY Supabase project: setup.sql, requested-changes.sql,
// then every numbered migration in order (no .undo.sql, no seed.sql). Stops at the first error.
// All files run in ONE transaction (each file's own top-level begin;/commit; lines are skipped),
// so a failure anywhere leaves the project exactly as it was. --dry-run always rolls back.
//
// Usage (PowerShell), with the new project's connection string from
// Supabase → Connect → Session pooler:
//   $env:SUPABASE_DB_URL = 'postgresql://...'
//   node scripts/build-schema.mjs --dry-run   # check everything, change nothing
//   node scripts/build-schema.mjs             # build for real
//   Remove-Item Env:SUPABASE_DB_URL
//
// It reads SUPABASE_DB_URL from the shell only, never from .env.local, so it can't hit dev by mistake,
// and it refuses to run if the project already has the app's tables.
import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";

const url = process.env.SUPABASE_DB_URL;
if (!url) {
  console.error("Set SUPABASE_DB_URL in this shell first.");
  process.exit(1);
}
const dryRun = process.argv.includes("--dry-run");

// The files open with `begin;` and end with `commit;` on lines of their own; the script owns the
// transaction instead. Indented `end;` lines are PL/pgSQL and stay.
const withoutTransaction = (sql) => sql.replace(/^(begin|commit);[ \t]*\r?$/gim, "");

const dir = new URL("../supabase/", import.meta.url);
const migrations = readdirSync(new URL("migrations/", dir))
  .filter((f) => /^\d{3}_.+\.sql$/.test(f) && !f.endsWith(".undo.sql"))
  .sort()
  .map((f) => `migrations/${f}`);
const files = ["setup.sql", "requested-changes.sql", ...migrations];

// Ends the run with a message and exit code 1, after the connection is closed.
class Stop extends Error {}

const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  const host = new URL(url.replace(/^postgres(ql)?:/, "http:")).hostname;
  const { rows } = await client.query("select to_regclass('public.profiles') is not null as built");
  if (rows[0].built) {
    throw new Stop(`Stopped: ${host} already has public.profiles. This script is for empty projects only.`);
  }
  console.log(`${dryRun ? "Dry run" : "Building"} on ${host}: ${files.length} files`);
  await client.query("begin");
  for (const file of files) {
    try {
      await client.query(withoutTransaction(readFileSync(new URL(file, dir), "utf8")));
      console.log(`  ok  ${file}`);
    } catch (error) {
      throw new Stop(`  FAILED  ${file}: ${error.message}`);
    }
  }
  const buckets = await client.query(
    "select id, public from storage.buckets where id in ('course-pdfs','course-videos','question-images') order by id",
  );
  console.log("Buckets:", buckets.rows.map((b) => `${b.id} (${b.public ? "public" : "private"})`).join(", "));
  const expected = { "course-pdfs": false, "course-videos": false, "question-images": true };
  const wrong = Object.entries(expected).filter(([id, pub]) => !buckets.rows.some((b) => b.id === id && b.public === pub));
  if (wrong.length) {
    throw new Stop(`Bucket check FAILED for: ${wrong.map(([id]) => id).join(", ")}`);
  }
  if (dryRun) {
    await client.query("rollback");
    console.log("Dry run passed. Nothing was saved. Run again without --dry-run to build.");
  } else {
    await client.query("commit");
    console.log("Done. Next: npm run test:db with the same SUPABASE_DB_URL.");
  }
} catch (error) {
  await client.query("rollback").catch(() => {});
  if (!(error instanceof Stop)) throw error;
  console.error(error.message);
  console.error("Rolled back: nothing was saved.");
  process.exitCode = 1;
} finally {
  await client.end();
}
