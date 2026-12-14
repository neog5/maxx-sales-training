import assert from "node:assert/strict";
import test from "node:test";
import { auditCsv, buildComplianceReport, complianceCsv, complianceStatus } from "./compliance.js";
import { ROLE_LABELS, assignableRoles, isAdmin } from "./roles.js";

const courses = [
  { id: "c1", is_active: true, archived_at: null },
  { id: "c2", is_active: true, archived_at: null },
  { id: "c3", is_active: true, archived_at: "2026-10-01T00:00:00Z" },
  { id: "c4", is_active: false, archived_at: null },
];
const groups = [{ id: "titan", name: "Titan Distributors" }, { id: "normal", name: "Normal Distributors" }];
const people = [
  { id: "ana", full_name: "Ana", role: "learner" },
  { id: "ben", full_name: "Ben", role: "learner" },
  { id: "cy", full_name: "Cy", role: "admin" },
];

test("counts each required course once", () => {
  const { rows } = buildComplianceReport({
    people,
    groups,
    courses,
    memberships: [{ group_id: "titan", user_id: "ana" }, { group_id: "normal", user_id: "ana" }],
    requiredPairs: [
      { user_id: "ana", course_id: "c1" },
      { user_id: "ana", course_id: "c1" },
      { user_id: "ana", course_id: "c2" },
    ],
    attempts: [{ user_id: "ana", course_id: "c1", passed: true }],
  });
  const ana = rows.find((row) => row.id === "ana");
  assert.equal(ana.assignedCount, 2);
  assert.equal(ana.completedCount, 1);
  assert.equal(ana.status, "non_compliant");
  assert.deepEqual(ana.outstandingCourseIds, ["c2"]);
  assert.deepEqual(ana.groupNames, ["Normal Distributors", "Titan Distributors"]);
});

test("archived and hidden courses are not required", () => {
  const { rows } = buildComplianceReport({
    people,
    groups,
    courses,
    memberships: [{ group_id: "titan", user_id: "ben" }],
    requiredPairs: [{ user_id: "ben", course_id: "c3" }, { user_id: "ben", course_id: "c4" }],
    attempts: [],
  });
  assert.equal(rows.find((row) => row.id === "ben").status, "none");
});

test("a certificate completes a reading-only course with no attempts", () => {
  const { rows } = buildComplianceReport({
    people,
    groups,
    courses,
    memberships: [],
    requiredPairs: [{ user_id: "ben", course_id: "c1" }, { user_id: "ben", course_id: "c2" }],
    attempts: [{ user_id: "ben", course_id: "c1", passed: true }],
    certificates: [{ user_id: "ben", course_id: "c2" }],
  });
  const ben = rows.find((row) => row.id === "ben");
  assert.equal(ben.completedCount, 2);
  assert.equal(ben.status, "compliant");
});

test("failed attempts do not count and any pass completes a course", () => {
  const { rows } = buildComplianceReport({
    people,
    groups,
    courses,
    memberships: [],
    requiredPairs: [{ user_id: "cy", course_id: "c1" }],
    attempts: [
      { user_id: "cy", course_id: "c1", passed: false },
      { user_id: "cy", course_id: "c1", passed: true },
    ],
  });
  assert.equal(rows.find((row) => row.id === "cy").status, "compliant");
});

test("group summaries count only members with assignments", () => {
  const { groupSummaries } = buildComplianceReport({
    people,
    groups,
    courses,
    memberships: [{ group_id: "titan", user_id: "ana" }, { group_id: "titan", user_id: "ben" }],
    requiredPairs: [{ user_id: "ana", course_id: "c1" }],
    attempts: [],
  });
  const titan = groupSummaries.find((group) => group.id === "titan");
  assert.equal(titan.memberCount, 2);
  assert.equal(titan.assessedCount, 1);
  assert.equal(titan.nonCompliantCount, 1);
});

test("required pairs from the database drive status, groups only filter", () => {
  const { rows, groupSummaries } = buildComplianceReport({
    people,
    groups: [{ id: "v1", name: "My team", kind: "view" }],
    memberships: [{ group_id: "v1", user_id: "ana" }, { group_id: "v1", user_id: "ben" }],
    requiredPairs: [{ user_id: "ana", course_id: "c1" }, { user_id: "ana", course_id: "c3" }, { user_id: "ben", course_id: "c2" }],
    courses,
    attempts: [{ user_id: "ana", course_id: "c1", passed: true }],
  });
  assert.equal(rows.find((row) => row.id === "ana").status, "compliant");
  assert.equal(rows.find((row) => row.id === "ben").status, "non_compliant");
  assert.equal(groupSummaries[0].compliantCount, 1);
  assert.equal(groupSummaries[0].nonCompliantCount, 1);
});

test("status thresholds", () => {
  assert.equal(complianceStatus(0, 0), "none");
  assert.equal(complianceStatus(3, 3), "compliant");
  assert.equal(complianceStatus(3, 2), "non_compliant");
});

test("CSV export escapes names and joins groups", () => {
  const csv = complianceCsv([
    { full_name: 'Doe, "JD"', role: "learner", groupNames: ["A", "B"], completedCount: 1, assignedCount: 2, status: "non_compliant" },
  ], { learner: "Learner" });
  assert.equal(csv, 'Name,Role,Training groups,Completed,Assigned,Status\r\n"Doe, ""JD""",Learner,A; B,1,2,Not compliant');
});

test("CSV export stops names from running as formulas", () => {
  const csv = complianceCsv([
    { full_name: "=1+2", role: "learner", groupNames: [], completedCount: 0, assignedCount: 1, status: "non_compliant" },
    { full_name: "@SUM(A1)", role: "learner", groupNames: [], completedCount: 0, assignedCount: 1, status: "non_compliant" },
  ], { learner: "Learner" });
  const [, first, second] = csv.split("\r\n");
  assert.ok(first.startsWith("'=1+2,"));
  assert.ok(second.startsWith("'@SUM(A1),"));
});

test("role permissions", () => {
  assert.equal(isAdmin("super_admin"), true);
  assert.equal(isAdmin("learner"), false);
  assert.equal(isAdmin("manager"), false);
  assert.deepEqual(assignableRoles("admin", "learner"), ["learner", "admin"]);
  assert.deepEqual(assignableRoles("admin", "super_admin"), []);
  // Super admin is never offered; people only see Learner and Admin.
  assert.deepEqual(assignableRoles("super_admin", "admin"), ["learner", "admin"]);
  assert.deepEqual(assignableRoles("super_admin", "super_admin"), ["learner", "super_admin"]);
  assert.equal(ROLE_LABELS.super_admin, "Admin");
  assert.deepEqual(assignableRoles("learner", "learner"), []);
});

test("audit CSV: a line per required or certified course, with source and acknowledgement", () => {
  const { rows } = buildComplianceReport({
    people: [{ id: "ana", full_name: "Ana", email: "ana@example.com", role: "learner" }],
    groups,
    courses,
    memberships: [{ group_id: "titan", user_id: "ana" }],
    requiredPairs: [{ user_id: "ana", course_id: "c1" }, { user_id: "ana", course_id: "c2" }],
  });
  const csv = auditCsv(rows, {
    courses: { c1: { code: "QUIZ", title: "Quiz course" }, c2: { code: "READ", title: "Reading" }, c9: { code: "EXTRA", title: "Extra" } },
    certificates: [
      { user_id: "ana", course_id: "c1", certificate_number: "MXO-2025-000001", issued_at: "2025-07-23T12:00:00Z", source: "previous_portal", reading_session: { acknowledged_at: null } },
      { user_id: "ana", course_id: "c9", certificate_number: "MXO-2026-000002", issued_at: "2026-12-10T21:37:07Z", source: "app", reading_session: { acknowledged_at: "2026-12-10T21:37:07Z" } },
    ],
    attempts: [
      { user_id: "ana", course_id: "c1", score: 80, submitted_at: "2025-07-23T12:00:00Z" },
      { user_id: "ana", course_id: "c1", score: 90, submitted_at: "2025-07-24T12:00:00Z" },
    ],
  }).split("\r\n");
  assert.equal(csv[0], "Name,Email,Training groups,Course code,Course,Required,Completed,Source,Score,Acknowledged,Certificate");
  assert.deepEqual(csv.slice(1), [
    "Ana,ana@example.com,Titan Distributors,EXTRA,Extra,No,2026-12-10,This site,,2026-12-10,MXO-2026-000002",
    "Ana,ana@example.com,Titan Distributors,QUIZ,Quiz course,Yes,2025-07-23,Previous portal,90,,MXO-2025-000001",
    "Ana,ana@example.com,Titan Distributors,READ,Reading,Yes,,,,,",
  ]);
});
