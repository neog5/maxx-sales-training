// Dates default to UTC so server-rendered and hydrated client text always match.
// Pass { local: true } only after mount (see components/LocalDate.jsx) to use the viewer's time zone.
function zone(local) {
  return local ? {} : { timeZone: "UTC" };
}

export function formatDate(value, { local = false } = {}) {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", ...zone(local) }).format(new Date(value));
}

// "October 26, 2026", as printed on certificates.
export function formatLongDate(value, { local = false } = {}) {
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", ...zone(local) }).format(new Date(value));
}

export function formatDateTime(value, { local = false } = {}) {
  const text = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", ...zone(local) }).format(new Date(value));
  return local ? text : `${text} UTC`;
}

// YYYY-MM-DD in the viewer's local time zone, for file names.
export function localDateStamp(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

// A length of time in minutes: 75 → "1 min 15 s", 120 → "2 min", under a minute → "40 s".
export function formatMinutes(seconds) {
  if (seconds < 60) return `${seconds} s`;
  const rest = seconds % 60;
  return `${Math.floor(seconds / 60)} min${rest ? ` ${rest} s` : ""}`;
}

// { key: how many items have it }, e.g. countBy(questions, (q) => q.course_id).
export function countBy(items, keyOf) {
  const counts = {};
  for (const item of items) {
    const key = keyOf(item);
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

// "1 question", "3 questions", "2 people" (pass the plural when it isn't just + "s").
export function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}
