// Runs ONE migration file on an existing Supabase project, in one transaction.
// --dry-run runs it and rolls back. Refuses unless the migrations it needs are already there.
//
// Usage (PowerShell), with the project's connection string from Supabase → Connect → Session pooler:
//   $env:SUPABASE_DB_URL = 'postgresql://...'
//   node scripts/run-migration.mjs supabase/migrations/026_email_design.sql --dry-run
//   node scripts/run-migration.mjs supabase/migrations/026_email_design.sql
//   Remove-Item Env:SUPABASE_DB_URL
//
// It reads SUPABASE_DB_URL from the shell only, never from .env.local.
import { readFileSync } from "node:fs";
import pg from "pg";

const url = process.env.SUPABASE_DB_URL;
const file = process.argv.slice(2).find((a) => !a.startsWith("--"));
const dryRun = process.argv.includes("--dry-run");
if (!url || !file) {
  console.error("Set SUPABASE_DB_URL in this shell, and name the migration file.");
  process.exit(1);
}

// The file's own begin;/commit; lines are dropped: this script owns the transaction.
const sql = readFileSync(file, "utf8").replace(/^(begin|commit);[ \t]*\r?$/gim, "");
// Every project shares the pooler host; the project ref is in the user name (postgres.<ref>).
const project = decodeURIComponent(new URL(url).username).split(".")[1] ?? new URL(url).hostname;
const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
try {
  await client.connect();
} catch (error) {
  console.error(`Couldn't connect to project ${project}: ${error.message}`);
  process.exit(1);
}
console.log(`${dryRun ? "Dry run" : "Running"} ${file} on project ${project}`);

try {
  // 026 builds on 025: its email_sends table must exist.
  const { rows: [need] } = await client.query("select to_regclass('public.email_sends') is not null as ok");
  if (!need.ok) throw new Error("Migration 025 isn't on this database (no email_sends table).");

  await client.query("begin");
  await client.query(sql);
  if (dryRun) {
    await client.query("rollback");
    console.log("OK. Rolled back: nothing changed.");
  } else {
    await client.query("commit");
    console.log("Done.");
  }
} catch (error) {
  await client.query("rollback").catch(() => {});
  console.error(`Failed, nothing changed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
