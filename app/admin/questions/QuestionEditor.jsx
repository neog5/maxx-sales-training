"use client";

import { useCallback, useEffect, useId, useRef } from "react";
import Notice from "@/components/Notice";
import { QUESTION_IMAGE_ACCEPT, QUESTION_IMAGE_HINT, questionImageError } from "@/lib/question-images";

// Answer options get a stable key each, so removing one from the middle doesn't move the
// typed text, focus or cursor to a different input.
const optionKeys = (count) => Array.from({ length: count }, () => crypto.randomUUID());

export function emptyDraft(courseId) {
  return { course_id: courseId, question_type: "main_test", material_id: null, page_number: null, question_text: "", image_url: null, is_mandatory: false, options: ["", "", "", ""], option_keys: optionKeys(4), correct_index: 0, explanation: "" };
}

// The editable fields of a saved question.
export function draftFromQuestion(question) {
  return {
    course_id: question.course_id,
    question_type: question.question_type || "main_test",
    material_id: question.material_id || null,
    page_number: question.page_number,
    question_text: question.question_text,
    image_url: question.image_url || null,
    is_mandatory: Boolean(question.is_mandatory),
    options: [...question.options],
    option_keys: optionKeys(question.options.length),
    correct_index: question.correct_index,
    explanation: question.explanation,
  };
}

// Why a draft can't be saved yet, or "" when it can.
export function draftError(draft, imageFile) {
  if (!draft.question_text.trim() || draft.options.length < 2 || draft.options.some((option) => !option.trim())) {
    return "Add the question and at least two answers.";
  }
  if (draft.question_type === "reading_test" && !draft.page_number) return "A reading checkpoint needs a PDF page number.";
  if (draft.question_type === "reading_test" && !draft.material_id) return "Add a PDF first. Videos can’t have checkpoints.";
  return questionImageError(imageFile);
}

// The row to write (option keys are only for the editor): only main-test questions can be mandatory.
export function questionPayload({ option_keys: _keys, ...draft }) {
  return { ...draft, is_mandatory: draft.question_type === "main_test" && draft.is_mandatory };
}

function withQuestionType(draft, questionType, materials) {
  const reading = questionType === "reading_test";
  return {
    ...draft,
    question_type: questionType,
    material_id: reading ? draft.material_id || materials[0]?.id || null : null,
    page_number: reading ? draft.page_number : null,
    is_mandatory: questionType === "main_test" ? draft.is_mandatory : false,
  };
}

function withoutOption(draft, index) {
  const options = draft.options.filter((_, optionIndex) => optionIndex !== index);
  const keys = draft.option_keys.filter((_, optionIndex) => optionIndex !== index);
  const correctIndex = draft.correct_index === index ? 0 : draft.correct_index > index ? draft.correct_index - 1 : draft.correct_index;
  return { ...draft, options, option_keys: keys, correct_index: correctIndex };
}

// A labelled field: the label names the control that children(id) renders.
function Field({ label, className = "", children }) {
  const id = useId();
  return (
    <div className={className}>
      <label className="tp-label form-label" htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

// Shows a chosen image file. Its temporary link is made when the image appears and revoked
// when it goes or the file changes (a ref callback's cleanup).
function FileImage({ file, ...props }) {
  const attach = useCallback((image) => {
    const url = URL.createObjectURL(file);
    image.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <img ref={attach} alt="" {...props} />;
}

export default function QuestionEditor({ materials, draft, setDraft, imageFile, setImageFile, editing, saving, error, onSave, onCancel }) {
  const multipleDecks = materials.length > 1;
  // The editor often opens off screen (below the AI panel, or on phones): bring it into view.
  const rootRef = useRef(null);
  useEffect(() => {
    rootRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const set = (changes) => setDraft({ ...draft, ...changes });

  function setOption(index, value) {
    const options = [...draft.options];
    options[index] = value;
    set({ options });
  }

  function removeImage() {
    setImageFile(null);
    set({ image_url: null });
  }

  return (
    <div ref={rootRef} className={`tp-card question-editor tp-fade-in ${editing ? "is-inline" : ""}`}>
      <div className="tp-label form-section-label">{editing ? "Edit question" : "New question"}</div>
      <div className="question-editor__row">
        <Field label="Type of question">
          {(id) => <select id={id} className="tp-input" value={draft.question_type} onChange={(event) => setDraft(withQuestionType(draft, event.target.value, materials))}>
            <option value="main_test">Assessment question</option>
            <option value="reading_test">Reading checkpoint (PDF)</option>
          </select>}
        </Field>
      </div>
      {draft.question_type === "reading_test" && (
        <div className={`question-editor__row ${multipleDecks ? "question-editor__row--deck" : "question-editor__row--single"}`}>
          {multipleDecks && (
            <Field label="PDF">
              {(id) => (
                <select id={id} className="tp-input" value={draft.material_id || ""} onChange={(event) => set({ material_id: event.target.value })}>
                  {materials.map((material, index) => <option key={material.id} value={material.id}>{material.number ?? index + 1}. {material.title}</option>)}
                </select>
              )}
            </Field>
          )}
          <Field label={multipleDecks ? "Page in that PDF" : "PDF page number"}>
            {(id) => <input id={id} className="tp-input" type="number" min="1" value={draft.page_number ?? ""} placeholder="e.g. 4" onChange={(event) => set({ page_number: event.target.value ? Number(event.target.value) : null })} />}
          </Field>
        </div>
      )}
      <Field label="Question text" className="question-editor__field">
        {(id) => <textarea id={id} className="tp-input" rows={2} value={draft.question_text} onChange={(event) => set({ question_text: event.target.value })} />}
      </Field>
      <Field label="Question image (optional)" className="question-editor__field">
        {(id) => (
          <>
            {imageFile
              ? <FileImage file={imageFile} className="question-media question-media--editor" alt="Question media preview" />
              : draft.image_url && <img className="question-media question-media--editor" src={draft.image_url} alt="Question media preview" />}
            <input id={id} className="tp-input" type="file" accept={QUESTION_IMAGE_ACCEPT} onChange={(event) => setImageFile(event.target.files?.[0] || null)} />
            <div className="question-editor__image-hint">
              <span>{QUESTION_IMAGE_HINT}</span>
              {(imageFile || draft.image_url) && <button type="button" className="question-media-remove" onClick={removeImage}>Remove image</button>}
            </div>
          </>
        )}
      </Field>
      {draft.question_type === "main_test" && (
        <label className="question-mandatory-toggle">
          <input type="checkbox" checked={draft.is_mandatory} onChange={(event) => set({ is_mandatory: event.target.checked })} />
          <span><b>Mandatory assessment question</b><small>In every assessment.</small></span>
        </label>
      )}
      <div className="tp-label form-label">Answer options — select the correct one</div>
      <div className="question-editor__options">
        {draft.options.map((option, index) => (
          <div key={draft.option_keys[index]} className="question-editor__option">
            <button type="button" className={`correct-toggle ${draft.correct_index === index ? "is-correct" : ""}`} aria-label={`Mark option ${index + 1} correct`} aria-pressed={draft.correct_index === index} onClick={() => set({ correct_index: index })} />
            <input className="tp-input" aria-label={`Option ${index + 1}`} value={option} placeholder={`Option ${index + 1}`} onChange={(event) => setOption(index, event.target.value)} />
            <button type="button" className="tp-btn tp-btn-ghost tp-btn--compact" disabled={draft.options.length <= 2} aria-label={`Remove option ${index + 1}`} onClick={() => setDraft(withoutOption(draft, index))}>×</button>
          </div>
        ))}
      </div>
      <button type="button" className="tp-btn tp-btn-ghost question-editor__add-option" onClick={() => set({ options: [...draft.options, ""], option_keys: [...draft.option_keys, crypto.randomUUID()] })}>+ Add option</button>
      <Field label="Explanation (optional, shown with the results)" className="question-editor__field--last">
        {(id) => <textarea id={id} className="tp-input" rows={2} value={draft.explanation} onChange={(event) => set({ explanation: event.target.value })} />}
      </Field>
      <div className="question-editor__actions">
        <button type="button" className="tp-btn tp-btn-primary" disabled={saving} onClick={onSave}>{saving ? "Saving…" : "Save question"}</button>
        <button type="button" className="tp-btn tp-btn-ghost" onClick={onCancel}>Cancel</button>
      </div>
      <Notice tone="error" className="form-notice">{error}</Notice>
    </div>
  );
}
