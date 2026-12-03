"use client";

import { COURSE_ACCESS, COURSE_ACCESS_ORDER } from "@/lib/course-access";
import Segmented from "./Segmented";

// The three "who can see this course" choices as a segmented control, with one line saying
// what the selected choice means. The short labels match the badges on the course list.
export default function CourseAccessChoice({ value, onChange, disabled = false, name = "course-access" }) {
  return (
    <div className="access-choice">
      <Segmented label="Who can see this course" name={name} value={value} onChange={onChange} disabled={disabled}
        options={COURSE_ACCESS_ORDER.map((key) => ({ value: key, label: COURSE_ACCESS[key].short }))} />
      <p className="access-choice__hint">{COURSE_ACCESS[value]?.hint}</p>
    </div>
  );
}
