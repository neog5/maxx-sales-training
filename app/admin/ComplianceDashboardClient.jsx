"use client";

import { useMemo, useState } from "react";
import PersonIdentity from "@/components/PersonIdentity";
import RemindButton from "@/components/RemindButton";
import SearchField from "@/components/SearchField";
import { SortHeader, compareDirected, useSortState } from "@/components/SortableTable";
import { COMPLIANCE_LABELS, COMPLIANCE_STATUSES, auditCsv, complianceCsv } from "@/lib/compliance";
import { fetchAll } from "@/lib/db";
import { localDateStamp } from "@/lib/format";
import { byName, matchesPerson } from "@/lib/people";
import { ROLE_LABELS } from "@/lib/roles";
import { createClient } from "@/lib/supabase/client";

function byStatusThenName(a, b) {
  return COMPLIANCE_STATUSES.indexOf(a.status) - COMPLIANCE_STATUSES.indexOf(b.status) || byName(a, b);
}

function completedPercent(row) {
  return row.assignedCount ? Math.round((row.completedCount / row.assignedCount) * 100) : 0;
}

function GroupCard({ summary, selected, onSelect }) {
  return (
    <button type="button" className={`tp-card group-summary__item ${selected ? "is-selected" : ""} ${summary.nonCompliantCount ? "has-gaps" : ""}`} onClick={onSelect}
      aria-pressed={selected} aria-label={`${summary.name}: ${summary.compliantCount} of ${summary.assessedCount} compliant`}>
      <span>{summary.name}</span>
      <strong className="tp-mono">{summary.compliantCount}<small>/{summary.assessedCount}</small></strong>
      <small>{summary.memberCount === 0 ? "no members" : summary.assessedCount === 0 ? "nothing assigned" : "compliant"}</small>
    </button>
  );
}

// The group cards are the group filter (there's no separate dropdown); the search and status
// buttons narrow the table further.
// Column sorts. Status and name have their own order; the others sort by a value, with
// empty values (no group, nothing assigned) last in both directions.
const ORDERS = { status: byStatusThenName, name: byName };
const VALUES = {
  groups: (row) => row.groupNames.join(", "),
  completed: (row) => (row.assignedCount ? row.completedCount / row.assignedCount : null),
};

function compareRows(a, b, { key, reversed }) {
  if (ORDERS[key]) return (reversed ? -1 : 1) * ORDERS[key](a, b);
  return compareDirected(VALUES[key](a), VALUES[key](b), reversed) || byName(a, b);
}

// Starts a download of `text` as a file. The BOM makes Excel read accented names as UTF-8.
function downloadCsv(text, fileName) {
  const url = URL.createObjectURL(new Blob(["﻿", text], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  // Revoked after the click has been handled, so the download has started.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export default function ComplianceDashboardClient({ rows, groupSummaries, courseLabels, courseInfo, initialGroup = "all", initialStatus = "all" }) {
  const groupNames = new Map(groupSummaries.map((summary) => [summary.id, summary.name]));
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState(initialGroup);
  const [status, setStatus] = useState(initialStatus);
  const { sort, sortBy } = useSortState("status");
  const [supabase] = useState(createClient);
  const [auditState, setAuditState] = useState("");

  const inGroup = useMemo(() => (group === "all" ? rows : rows.filter((row) => row.groupIds.includes(group))), [rows, group]);
  const filtered = useMemo(() => inGroup
    .filter((row) => (status === "all" || row.status === status) && matchesPerson(row, query))
    .sort((a, b) => compareRows(a, b, sort)), [inGroup, query, status, sort]);

  const counts = Object.fromEntries(COMPLIANCE_STATUSES.map((value) => [value, inGroup.filter((row) => row.status === value).length]));
  const everyoneCompliant = rows.filter((row) => row.status === "compliant").length;
  const everyoneAssessed = rows.filter((row) => row.status !== "none").length;

  // Everyone in the current list who still has required courses to finish.
  const behindIds = filtered.filter((row) => row.status === "non_compliant").map((row) => row.id);

  const slug = (groupNames.get(group) || "everyone").toLowerCase().replace(/[^a-z0-9]+/g, "-");

  function exportCsv() {
    downloadCsv(complianceCsv(filtered, ROLE_LABELS), `compliance-${slug}-${localDateStamp()}.csv`);
  }

  // Per-course detail for the people in the list, read when asked for (it's too big to send with the page).
  async function exportAudit() {
    setAuditState("loading");
    try {
      const [certificates, attempts] = await Promise.all([
        fetchAll(() => supabase.from("certificates")
          .select("user_id, course_id, certificate_number, issued_at, source, reading_session:reading_session_id(acknowledged_at)").order("id"), "certificates"),
        fetchAll(() => supabase.from("quiz_attempts").select("user_id, course_id, score, submitted_at")
          .eq("status", "completed").eq("passed", true).order("id"), "passed attempts"),
      ]);
      downloadCsv(auditCsv(filtered, { courses: courseInfo, certificates, attempts }), `audit-${slug}-${localDateStamp()}.csv`);
      setAuditState("");
    } catch {
      setAuditState("failed");
    }
  }

  return (
    <main className="tp-page tp-fade-in">
      <div className="page-heading section-heading-row">
        <div>
          <h1 className="tp-display">Dashboard</h1>
          <p>Compliant: every required course done.</p>
        </div>
        <div className="dashboard-actions">
          <RemindButton personIds={behindIds} label={`Remind ${behindIds.length} not compliant`} />
          <button type="button" className="tp-btn tp-btn-ghost" onClick={exportCsv} disabled={filtered.length === 0}>Export CSV</button>
          <button type="button" className="tp-btn tp-btn-ghost" onClick={exportAudit} disabled={filtered.length === 0 || auditState === "loading"}>
            {auditState === "loading" ? "Preparing…" : auditState === "failed" ? "Audit CSV failed, retry" : "Audit CSV"}
          </button>
        </div>
      </div>

      <section className="group-summary" aria-label="Compliance by training group">
        <button type="button" className={`tp-card group-summary__item ${group === "all" ? "is-selected" : ""}`} onClick={() => setGroup("all")}
          aria-pressed={group === "all"} aria-label={`Everyone: ${everyoneCompliant} of ${everyoneAssessed} compliant`}>
          <span>Everyone</span>
          <strong className="tp-mono">{everyoneCompliant}<small>/{everyoneAssessed}</small></strong>
          <small>compliant</small>
        </button>
        {groupSummaries.map((summary) => <GroupCard key={summary.id} summary={summary} selected={group === summary.id} onSelect={() => setGroup(summary.id)} />)}
      </section>

      <section className="tp-card directory-toolbar compliance-toolbar" aria-label="Dashboard filters">
        <SearchField value={query} onChange={setQuery} />
        <div className="status-filter" role="group" aria-label="Filter by compliance">
          {[["all", `All ${inGroup.length}`], ...COMPLIANCE_STATUSES.map((value) => [value, `${COMPLIANCE_LABELS[value]} ${counts[value]}`])].map(([value, label]) => (
            // "Nothing assigned" is left out on phones (globals.css) so the chips fit on one line.
            <button type="button" key={value} className={`${status === value ? "is-selected" : ""}${value === "none" ? " status-filter__none" : ""}`.trim() || undefined} aria-pressed={status === value} onClick={() => setStatus(value)}>{label}</button>
          ))}
        </div>
      </section>

      <div className="directory-result-count" role="status">Showing {filtered.length} of {inGroup.length} people{group !== "all" ? ` in ${groupNames.get(group) || "this group"}` : ""}</div>

      <section className="tp-card compliance-table data-table">
        <div className="compliance-table__head data-table__head">
          <SortHeader label="Person" sortKey="name" sort={sort} onSort={sortBy} />
          <SortHeader label="Training groups" sortKey="groups" sort={sort} onSort={sortBy} />
          <SortHeader label="Completed" sortKey="completed" sort={sort} onSort={sortBy} />
          <SortHeader label="Status" sortKey="status" sort={sort} onSort={sortBy} />
        </div>
        <div className="tp-scroll compliance-table__body data-table__body">
          {filtered.map((row) => (
            <article className="compliance-table__row data-table__row" key={row.id}>
              <PersonIdentity person={row} className="cell-main">{ROLE_LABELS[row.role] || row.role}</PersonIdentity>
              <div className="compliance-groups cell-meta">{row.groupNames.join(", ") || <span className="chip-list__empty">No group</span>}</div>
              {/* Which courses are outstanding is on hover only; listing them made rows too tall. */}
              <div className="compliance-progress cell-meta" data-label="Completed" title={row.outstandingCourseIds.length ? `Outstanding: ${row.outstandingCourseIds.map((id) => courseLabels[id]).join("; ")}` : undefined}>
                <span className="tp-mono">{row.completedCount}/{row.assignedCount}</span>
                <span className="compliance-progress__track"><span style={{ width: `${completedPercent(row)}%` }} /></span>
              </div>
              <div className="cell-side">
                <span className={`training-status training-status--${row.status}`}><span aria-hidden="true"></span>{COMPLIANCE_LABELS[row.status]}</span>
              </div>
            </article>
          ))}
          {filtered.length === 0 && (
            <div className="directory-empty">
              <strong>No people match these filters.</strong>
              <span>Try another group or status.</span>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
