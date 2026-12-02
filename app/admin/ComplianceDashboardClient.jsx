"use client";

import { useMemo, useState } from "react";
import PersonIdentity from "@/components/PersonIdentity";
import SearchField from "@/components/SearchField";
import { SortHeader, compareValues, useSortState } from "@/components/SortableTable";
import { COMPLIANCE_LABELS, COMPLIANCE_STATUSES, complianceCsv } from "@/lib/compliance";
import { localDateStamp } from "@/lib/format";
import { byName } from "@/lib/people";
import { ROLE_LABELS } from "@/lib/roles";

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
export default function ComplianceDashboardClient({ rows, groupSummaries, courseLabels, initialGroup = "all", initialStatus = "all" }) {
  const centralSummaries = groupSummaries;
  const trainingGroupNames = new Map(centralSummaries.map((summary) => [summary.id, summary.name]));
  const trainingGroupsOf = (row) => row.groupIds.map((id) => trainingGroupNames.get(id)).filter(Boolean).sort();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState(initialGroup);
  const [status, setStatus] = useState(initialStatus);
  const { sort, sortBy } = useSortState("status");

  // Column sorts; the status column keeps today's order (not compliant first).
  const SORTS = useMemo(() => ({
    status: byStatusThenName,
    name: byName,
    groups: (a, b) => compareValues(trainingGroupsOf(a).join(", "), trainingGroupsOf(b).join(", ")),
    completed: (a, b) => compareValues(a.assignedCount ? a.completedCount / a.assignedCount : null, b.assignedCount ? b.completedCount / b.assignedCount : null),
  // trainingGroupsOf only reads the group names, which come from props.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [groupSummaries]);
  const inGroup = useMemo(() => (group === "all" ? rows : rows.filter((row) => row.groupIds.includes(group))), [rows, group]);
  const filtered = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return inGroup
      .filter((row) => (status === "all" || row.status === status)
        && (!normalizedQuery || `${row.full_name || ""} ${row.email || ""}`.toLocaleLowerCase().includes(normalizedQuery)))
      .sort((a, b) => (sort.reversed ? -1 : 1) * (SORTS[sort.key](a, b) || byName(a, b)));
  }, [inGroup, query, status, sort, SORTS]);

  const counts = Object.fromEntries(COMPLIANCE_STATUSES.map((value) => [value, inGroup.filter((row) => row.status === value).length]));
  const everyoneCompliant = rows.filter((row) => row.status === "compliant").length;
  const everyoneAssessed = rows.filter((row) => row.status !== "none").length;

  function exportCsv() {
    const blob = new Blob([complianceCsv(filtered.map((row) => ({ ...row, groupNames: trainingGroupsOf(row) })), ROLE_LABELS)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const groupName = groupSummaries.find((summary) => summary.id === group)?.name;
    link.href = url;
    link.download = `compliance-${(groupName || "everyone").toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${localDateStamp()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <main className="tp-page tp-fade-in">
      <div className="page-heading section-heading-row">
        <div>
          <h1 className="tp-display">Dashboard</h1>
          <p>Compliant: every required course done.</p>
        </div>
        <button type="button" className="tp-btn tp-btn-ghost" onClick={exportCsv} disabled={filtered.length === 0}>Export CSV</button>
      </div>

      <section className="group-summary" aria-label="Compliance by training group">
        <button type="button" className={`tp-card group-summary__item ${group === "all" ? "is-selected" : ""}`} onClick={() => setGroup("all")}
          aria-pressed={group === "all"} aria-label={`Everyone: ${everyoneCompliant} of ${everyoneAssessed} compliant`}>
          <span>Everyone</span>
          <strong className="tp-mono">{everyoneCompliant}<small>/{everyoneAssessed}</small></strong>
          <small>compliant</small>
        </button>
        {centralSummaries.map((summary) => <GroupCard key={summary.id} summary={summary} selected={group === summary.id} onSelect={() => setGroup(summary.id)} />)}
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

      <div className="directory-result-count" role="status">Showing {filtered.length} of {inGroup.length} people{group !== "all" ? ` in ${trainingGroupNames.get(group) || "this group"}` : ""}</div>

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
              <div className="compliance-groups cell-meta">{trainingGroupsOf(row).join(", ") || <span className="chip-list__empty">No group</span>}</div>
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
