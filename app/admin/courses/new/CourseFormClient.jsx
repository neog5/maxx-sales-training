"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import CourseAccessChoice from "@/components/CourseAccessChoice";
import Notice from "@/components/Notice";
import { confirmAction } from "@/components/ConfirmDialog";
import { EVERYONE_WARNING, courseAccessFields, needsEveryoneConfirm } from "@/lib/course-access";
import { COURSE_PDF_BUCKET, MAX_PDF_BYTES, deckFileError, megabytes, titleFromFileName, uploadCourseDeck } from "@/lib/course-materials";
import useMutation from "@/hooks/useMutation";
import {
  DEFAULT_GENERATION_COUNTS,
  FREE_PDF_PARSER_LIMIT_TEXT,
  FREE_PDF_PARSER_MAX_BYTES,
  GENERATION_LIMITS,
  generationCountError,
} from "@/lib/question-suggestions";
import { routes } from "@/lib/routes";
import { createClient } from "@/lib/supabase/client";
import { removeStoredFiles } from "@/lib/storage";

const initialCourse = { code: "", title: "", description: "", pass_threshold: 80, read_minutes: 1, access: "assigned", view_only: false };

function CountField({ label, kind, value, onChange }) {
  const limits = GENERATION_LIMITS[kind];
  return (
    <label className="tp-form-field">
      <div className="tp-label form-label">{label}</div>
      <input className="tp-input" type="number" min={limits.createMin} max={limits.max} value={value} onChange={(event) => onChange(kind, event.target.value)} required />
    </label>
  );
}

export default function CourseFormClient() {
  const router = useRouter();
  const supabase = createClient();
  const [course, setCourse] = useState(initialCourse);
  const [pdfs, setPdfs] = useState([]);
  const [counts, setCounts] = useState(DEFAULT_GENERATION_COUNTS);
  const { run, busy, error, setError } = useMutation();
  const [navigating, startNavigation] = useTransition();
  const saving = Boolean(busy) || navigating;

  // Suggestions are generated from the first deck, which the free PDF parser must accept.
  const pdf = pdfs[0];
  const pdfTooLargeForSuggestions = pdf?.size > FREE_PDF_PARSER_MAX_BYTES;
  const suggest = Boolean(pdf) && !course.view_only && !pdfTooLargeForSuggestions;

  function update(field, value) {
    setCourse((current) => ({ ...current, [field]: value }));
  }

  function updateCount(kind, value) {
    setCounts((current) => ({ ...current, [kind]: value }));
  }

  // Uploads every chosen PDF at once and returns the deck rows to insert (in the chosen order)
  // plus the stored paths. If any upload fails, the ones that worked are removed again.
  async function uploadDecks(code) {
    const results = await Promise.allSettled(pdfs.map((file) => uploadCourseDeck(supabase, code, file)));
    const paths = results.flatMap((result) => (result.status === "fulfilled" ? [result.value.path] : []));
    const failed = results.find((result) => result.status === "rejected");
    if (failed) {
      await removeStoredFiles(supabase, COURSE_PDF_BUCKET, paths);
      throw failed.reason;
    }
    const decks = results.map((result, index) => ({ title: titleFromFileName(pdfs[index].name), pdf_url: result.value.pdfUrl }));
    return { decks, paths };
  }

  function nextPage(courseId) {
    if (course.view_only) return routes.adminCourse(courseId);
    if (!suggest) return routes.adminCourseQuestions(courseId);
    const params = new URLSearchParams({ suggest: "1", reading: String(counts.reading), main: String(counts.main) });
    return `${routes.adminCourseQuestions(courseId)}?${params}`;
  }

  async function createCourse(event) {
    event.preventDefault();
    const code = course.code.trim().toUpperCase();
    if (!code || !course.title.trim()) {
      setError("Enter a course code and title.");
      return;
    }
    const fileError = pdfs.map(deckFileError).find(Boolean);
    if (fileError) {
      setError(fileError);
      return;
    }
    // A course can be created empty (material added later), but that's usually a mistake.
    if (!pdfs.length && !(await confirmAction("Create it without any course material? You can add it later.", { confirmLabel: "Create course" }))) return;
    if (needsEveryoneConfirm("assigned", course.access) && !(await confirmAction(EVERYONE_WARNING, { confirmLabel: "Show to everyone" }))) return;
    if (suggest) {
      const countError = generationCountError({ reading: Number(counts.reading), main: Number(counts.main) }, { forNewCourse: true });
      if (countError) {
        setError(countError);
        return;
      }
    }

    const { access, read_minutes: readMinutes, ...fields } = course;
    const createdId = await run("create", async () => {
      const { decks, paths } = await uploadDecks(code);
      // The course and its PDFs are inserted in one transaction (migration 022), so a failure
      // leaves nothing behind except the uploaded files, which are removed here.
      const result = await supabase.rpc("create_course", {
        p_course: {
          ...fields,
          ...courseAccessFields(access),
          code,
          title: course.title.trim(),
          description: course.description.trim(),
          pass_threshold: Number(course.pass_threshold),
          read_seconds: Math.round(Number(readMinutes) * 60),
        },
        p_materials: decks,
      });
      if (result.error) await removeStoredFiles(supabase, COURSE_PDF_BUCKET, paths);
      return result;
    }, { duplicate: `A course with the code ${code} already exists.`, fallback: "Could not create the course. Please try again." });
    // The button keeps saying "Creating…" until the next page has loaded.
    if (createdId) startNavigation(() => router.push(nextPage(createdId)));
  }

  return (
    <main className="tp-form-page tp-fade-in">
      <div className="tp-form-heading">
        <h1 className="tp-display">Add a course</h1>
        <p>You can add videos and change anything later.</p>
      </div>

      <form className="tp-card tp-form-card" onSubmit={createCourse}>
        <div className="tp-form-grid">
          <label className="tp-form-field"><div className="tp-label form-label">Course code</div><input className="tp-input" value={course.code} placeholder="SALES-101" onChange={(event) => update("code", event.target.value)} required /></label>
          <label className="tp-form-field"><div className="tp-label form-label">Course title</div><input className="tp-input" value={course.title} placeholder="Sales foundations" onChange={(event) => update("title", event.target.value)} required /></label>
        </div>
        <label className="tp-form-field"><div className="tp-label form-label">Description</div><textarea className="tp-input" rows={3} value={course.description} placeholder="What learners will learn in this course." onChange={(event) => update("description", event.target.value)} /></label>
        <label className="tp-form-field">
          <div className="tp-label form-label">PDFs</div>
          <input className="tp-input" type="file" accept="application/pdf,.pdf" multiple onChange={(event) => setPdfs(Array.from(event.target.files || []))} />
          <div className="form-hint">
            Optional. Up to {megabytes(MAX_PDF_BYTES)} MB each; pick several for a course with more than one PDF. Suggestions use the first PDF, which must be under {FREE_PDF_PARSER_LIMIT_TEXT}. Add videos on the course page after creating it.
          </div>
          {pdfs.length > 1 && <ol className="form-file-list">{pdfs.map((file) => <li key={file.name}>{file.name}</li>)}</ol>}
          {pdfTooLargeForSuggestions && (
            <div role="alert" className="form-error">
              {pdfs.length > 1 ? "The first PDF" : "This PDF"} is {megabytes(pdf.size)} MB. AI question suggestions only work for PDFs up to {FREE_PDF_PARSER_LIMIT_TEXT}, so compress it (for example with Acrobat’s Reduce File Size) before uploading. You can still create the course and add questions manually.
            </div>
          )}
        </label>
        {suggest && (
          <div className="tp-form-grid tp-form-grid--equal">
            <CountField label="Reading checkpoints to suggest" kind="reading" value={counts.reading} onChange={updateCount} />
            <CountField label="Assessment questions to suggest" kind="main" value={counts.main} onChange={updateCount} />
          </div>
        )}
        <label className="check-row"><input type="checkbox" checked={course.view_only} onChange={(event) => update("view_only", event.target.checked)} /> No assessment: certificate when the material is done</label>
        <div className="tp-form-grid tp-form-grid--equal">
          <label className="tp-form-field"><div className="tp-label form-label">Passing score (%)</div><input className="tp-input" type="number" min="0" max="100" value={course.pass_threshold} disabled={course.view_only} onChange={(event) => update("pass_threshold", event.target.value)} required /></label>
          <label className="tp-form-field"><div className="tp-label form-label">Minimum reading time per PDF (minutes)</div><input className="tp-input" type="number" min="0" step="0.5" value={course.read_minutes} onChange={(event) => update("read_minutes", event.target.value)} required /></label>
        </div>
        <fieldset className="access-fieldset">
          <legend className="tp-label form-label">Who can see this course</legend>
          <CourseAccessChoice value={course.access} onChange={(value) => update("access", value)} disabled={saving} />
          {course.access === "assigned" && <div className="form-hint">Choose groups and people after creating it.</div>}
        </fieldset>
        <div className="tp-form-actions"><button className="tp-btn tp-btn-primary" type="submit" disabled={saving}>{saving ? "Creating…" : course.view_only ? "Create course" : suggest ? "Create course and generate questions" : "Create course and add questions"}</button></div>
        <Notice tone="error" className="form-notice">{error}</Notice>
      </form>
    </main>
  );
}
