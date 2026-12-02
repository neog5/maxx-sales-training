"use client";

import { useMemo, useState } from "react";

// Click a column title to sort by it; click again to reverse. Used by every admin table.
export function SortHeader({ label, sortKey, sort, onSort, className = "" }) {
  const active = sort.key === sortKey;
  return (
    <div className={className} aria-sort={active ? (sort.reversed ? "descending" : "ascending") : undefined}>
      <button type="button" className={`sort-header${active ? " is-active" : ""}`} onClick={() => onSort(sortKey)} title={`Sort by ${label.toLowerCase()}`}>
        {label}<span aria-hidden="true">{active ? (sort.reversed ? " ↑" : " ↓") : ""}</span>
      </button>
    </div>
  );
}

// { sort, sortBy } state for a table: the column key and whether it's reversed.
export function useSortState(initialKey) {
  const [sort, setSort] = useState({ key: initialKey, reversed: false });
  const sortBy = (key) => setSort((current) => ({ key, reversed: current.key === key ? !current.reversed : false }));
  return { sort, sortBy };
}

// Text sorts A→Z, numbers and dates largest/newest first; empty values always go last.
export function compareValues(a, b) {
  const emptyA = a === null || a === undefined || a === "";
  const emptyB = b === null || b === undefined || b === "";
  if (emptyA || emptyB) return emptyA === emptyB ? 0 : emptyA ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return b - a;
  return String(a).localeCompare(String(b), undefined, { sensitivity: "base", numeric: true });
}

// A table whose cells are rendered on the server: each row brings its finished `cells` and the
// plain `values` to sort by. `columns`: [{ label, key? }] (no key = not sortable).
export default function SortableRows({ columns, rows, initialKey, headClass, bodyClass = "", empty = null }) {
  const { sort, sortBy } = useSortState(initialKey);
  const sorted = useMemo(() => {
    if (!sort.key) return rows;
    const tie = (row) => row.values.__tie ?? "";
    const isEmpty = (value) => value === null || value === undefined || value === "";
    return [...rows].sort((a, b) => {
      const [va, vb] = [a.values[sort.key], b.values[sort.key]];
      // Rows without a value stay at the bottom in both directions.
      if (isEmpty(va) !== isEmpty(vb)) return isEmpty(va) ? 1 : -1;
      return (sort.reversed ? -1 : 1) * (compareValues(va, vb) || compareValues(tie(a), tie(b)));
    });
  }, [rows, sort]);

  const head = (
    <div className={headClass}>
      {columns.map((column, index) => column.key
        ? <SortHeader key={column.key} label={column.label} sortKey={column.key} sort={sort} onSort={sortBy} className={column.className} />
        : <div key={index} className={column.className}>{column.label}</div>)}
    </div>
  );
  const body = sorted.map((row) => <div key={row.key} className={row.className}>{row.cells}</div>);
  return (
    <>
      {head}
      {bodyClass ? <div className={bodyClass}>{body}{!rows.length && empty}</div> : <>{body}{!rows.length && empty}</>}
    </>
  );
}
