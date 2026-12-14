// A person is compliant when they have passed every course assigned to them, directly
// or through a group. Archived and hidden courses are no longer required.
export const COMPLIANCE_LABELS = {
  compliant: "Compliant",
  non_compliant: "Not compliant",
  none: "Nothing assigned",
};

// Statuses in the order the dashboard lists them: gaps first.
export const COMPLIANCE_STATUSES = ["non_compliant", "compliant", "none"];

export function isRequirableCourse(course) {
  return Boolean(course) && course.is_active !== false && !course.archived_at;
}

// Adds `value` to the Set stored under `key`, creating the Set on first use.
function addToSetMap(map, key, value) {
  const values = map.get(key) || new Set();
  values.add(value);
  map.set(key, values);
}

function requirableCourseIds(courses) {
  return new Set(courses.filter(isRequirableCourse).map((course) => course.id));
}

// Returns Map<userId, Set<courseId>> of courses with at least one passed attempt or a
// certificate. Reading-only courses have no test, so their certificate is the completion.
export function passedCoursesByUser(attempts = [], certificates = []) {
  const passed = new Map();
  for (const attempt of attempts) if (attempt.passed) addToSetMap(passed, attempt.user_id, attempt.course_id);
  for (const certificate of certificates) addToSetMap(passed, certificate.user_id, certificate.course_id);
  return passed;
}

export function complianceStatus(assignedCount, completedCount) {
  if (assignedCount === 0) return "none";
  return completedCount >= assignedCount ? "compliant" : "non_compliant";
}

// Returns Map<userId, Set<courseId>> of the courses each person must complete, from rows of
// the database's required_courses() function (which expands group assignments).
export function requiredCoursesFromPairs(pairs = [], courses = []) {
  const requirable = requirableCourseIds(courses);
  const required = new Map();
  for (const pair of pairs) if (requirable.has(pair.course_id)) addToSetMap(required, pair.user_id, pair.course_id);
  return required;
}

// `requiredPairs` (from required_courses()) says who must complete what; `groups` and
// `memberships` only drive the group filters and summaries.
export function buildComplianceReport({ people = [], groups = [], memberships = [], requiredPairs = [], courses = [], attempts = [], certificates = [] }) {
  const required = requiredCoursesFromPairs(requiredPairs, courses);
  const passed = passedCoursesByUser(attempts, certificates);
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const groupIdsByUser = new Map();
  for (const membership of memberships) addToSetMap(groupIdsByUser, membership.user_id, membership.group_id);

  const rows = people.map((person) => {
    const groupIds = [...(groupIdsByUser.get(person.id) || [])];
    const requiredIds = required.get(person.id) || new Set();
    const passedIds = passed.get(person.id) || new Set();
    const outstandingCourseIds = [...requiredIds].filter((courseId) => !passedIds.has(courseId));
    const assignedCount = requiredIds.size;
    const completedCount = assignedCount - outstandingCourseIds.length;
    return {
      ...person,
      groupIds,
      groupNames: groupIds.map((groupId) => groupById.get(groupId)?.name).filter(Boolean).sort(),
      requiredCourseIds: [...requiredIds],
      assignedCount,
      completedCount,
      outstandingCourseIds,
      status: complianceStatus(assignedCount, completedCount),
    };
  });

  const groupSummaries = groups.map((group) => {
    const members = rows.filter((row) => row.groupIds.includes(group.id));
    const withAssignments = members.filter((row) => row.status !== "none");
    const compliant = withAssignments.filter((row) => row.status === "compliant").length;
    return {
      ...group,
      memberCount: members.length,
      assessedCount: withAssignments.length,
      compliantCount: compliant,
      nonCompliantCount: withAssignments.length - compliant,
    };
  });

  return { rows, groupSummaries };
}

// Names are typed by people at sign-up, so a cell that starts like a formula (= + - @, tab or
// carriage return) gets a leading apostrophe: spreadsheets then show it as text instead of
// running it.
function csvCell(value) {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function complianceCsv(rows, roleLabels = {}) {
  const header = ["Name", "Role", "Training groups", "Completed", "Assigned", "Status"];
  const lines = rows.map((row) => [
    row.full_name,
    roleLabels[row.role] || row.role,
    row.groupNames.join("; "),
    row.completedCount,
    row.assignedCount,
    COMPLIANCE_LABELS[row.status],
  ].map(csvCell).join(","));
  return [header.join(","), ...lines].join("\r\n");
}

// YYYY-MM-DD (UTC), so dates sort and read the same in any spreadsheet.
function isoDate(value) {
  return value ? new Date(value).toISOString().slice(0, 10) : "";
}

export const SOURCE_LABELS = { app: "This site", previous_portal: "Previous portal" };

// One line per person per course: every required course, plus any other course they hold a
// certificate for. `courses` maps id → { code, title }; `certificates` carry source and the
// reading session's acknowledged_at; `attempts` are passed attempts with score and submitted_at.
export function auditCsv(rows, { courses = {}, certificates = [], attempts = [] } = {}) {
  const key = (userId, courseId) => `${userId}:${courseId}`;
  const certificateFor = new Map(certificates.map((certificate) => [key(certificate.user_id, certificate.course_id), certificate]));
  const bestAttempt = new Map();
  for (const attempt of attempts) {
    const k = key(attempt.user_id, attempt.course_id);
    const best = bestAttempt.get(k);
    if (!best || attempt.score > best.score) bestAttempt.set(k, attempt);
  }
  const certificateCourses = new Map();
  for (const certificate of certificates) addToSetMap(certificateCourses, certificate.user_id, certificate.course_id);

  const header = ["Name", "Email", "Training groups", "Course code", "Course", "Required", "Completed", "Source", "Score", "Acknowledged", "Certificate"];
  const lines = [];
  for (const row of rows) {
    const required = new Set(row.requiredCourseIds || []);
    const courseIds = [...new Set([...required, ...(certificateCourses.get(row.id) || [])])]
      .sort((a, b) => String(courses[a]?.code || "").localeCompare(String(courses[b]?.code || "")));
    for (const courseId of courseIds) {
      const certificate = certificateFor.get(key(row.id, courseId));
      const attempt = bestAttempt.get(key(row.id, courseId));
      const completedAt = certificate?.issued_at || attempt?.submitted_at;
      lines.push([
        row.full_name,
        row.email,
        row.groupNames.join("; "),
        courses[courseId]?.code,
        courses[courseId]?.title,
        required.has(courseId) ? "Yes" : "No",
        isoDate(completedAt),
        completedAt ? SOURCE_LABELS[certificate?.source || "app"] : "",
        attempt?.score ?? "",
        isoDate(certificate?.reading_session?.acknowledged_at),
        certificate?.certificate_number,
      ].map(csvCell).join(","));
    }
  }
  return [header.join(","), ...lines].join("\r\n");
}
