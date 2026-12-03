"use client";

import { useEffect, useRef, useState } from "react";
import { confirmAction } from "@/components/ConfirmDialog";
import { COURSE_PDF_BUCKET, COURSE_VIDEO_BUCKET, deckFileError, formatDuration, isVideo, storedMaterialFile, titleFromFileName, uploadCourseDeck, videoFileError, withSignedMaterialUrls } from "@/lib/course-materials";
import { createClient } from "@/lib/supabase/client";
import { readVideoDuration, uploadCourseVideo } from "@/lib/video-upload";
import useAdminMutation from "../../useAdminMutation";
import { removeStoredFiles } from "@/lib/storage";

// The course's reading materials, PDF decks and videos: learners go through them in this
// order before the assessment. Materials come from the server, so each change re-renders the
// page from there.
export default function CourseMaterialsClient({ course, materials: savedMaterials, readingCounts, readOnly }) {
  const supabase = createClient();
  // Uploads and saves can be partly done when they fail, so the page refreshes either way.
  const { run: change, busy, fail, notices } = useAdminMutation({ refresh: "always" });
  const [titles, setTitles] = useState({});
  // Typed per-deck minimum times, in minutes, before they're saved ("" = use the course's time).
  const [times, setTimes] = useState({});
  const [videoProgress, setVideoProgress] = useState(0);
  // A new order shows straight away while it saves. It's tied to the materials it was made
  // from, so once the page refreshes with the saved order it no longer applies.
  const [pending, setPending] = useState(null);
  const materials = pending?.from === savedMaterials
    ? pending.order.map((id) => savedMaterials.find((material) => material.id === id)).filter(Boolean)
    : savedMaterials;
  const listRef = useRef(null);
  // The row being dragged: its index, where it would drop, how far it has moved, its height.
  const [drag, setDrag] = useState(null);

  // Cancels a video upload when the admin leaves the page.
  const uploadAbort = useRef(null);
  useEffect(() => () => uploadAbort.current?.abort(), []);

  const nextPosition = () => Math.max(0, ...materials.map((material) => material.position)) + 1;

  // Uploads the PDFs at once, then adds them all after the current last material in one
  // insert. If anything fails, the uploaded files are removed and nothing is added.
  async function uploadDecks(files) {
    const results = await Promise.allSettled(files.map((file) => uploadCourseDeck(supabase, course.code, file)));
    const paths = results.flatMap((result) => (result.status === "fulfilled" ? [result.value.path] : []));
    const failed = results.find((result) => result.status === "rejected");
    if (failed) {
      await removeStoredFiles(supabase, COURSE_PDF_BUCKET, paths);
      throw failed.reason;
    }
    const first = nextPosition();
    const result = await supabase.from("course_materials").insert(results.map((uploaded, index) => ({
      course_id: course.id, position: first + index, title: titleFromFileName(files[index].name), pdf_url: uploaded.value.pdfUrl,
    })));
    if (result.error) await removeStoredFiles(supabase, COURSE_PDF_BUCKET, paths);
    return result.error ? result : { data: true };
  }

  function addDecks(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    const fileError = files.map(deckFileError).find(Boolean);
    if (fileError) {
      fail(fileError);
      return;
    }
    change("upload", () => uploadDecks(files),
      { success: files.length === 1 ? "PDF added. Give it a clear title below." : `${files.length} PDFs added. Give them clear titles below.` });
  }

  // Uploads one video (resumable, with progress) and adds it after the current last material.
  async function uploadVideo(file) {
    setVideoProgress(0);
    const duration = await readVideoDuration(file);
    const controller = new AbortController();
    uploadAbort.current = controller;
    const path = await uploadCourseVideo(supabase, course.code, file, { onProgress: setVideoProgress, signal: controller.signal });
    const result = await supabase.from("course_materials").insert({
      course_id: course.id, position: nextPosition(), title: titleFromFileName(file.name), kind: "video", video_path: path, duration_seconds: duration,
    });
    if (result.error) await removeStoredFiles(supabase, COURSE_VIDEO_BUCKET, [path]);
    return result.error ? result : { data: true };
  }

  function addVideo(event) {
    const [file] = Array.from(event.target.files || []);
    event.target.value = "";
    if (!file) return;
    const fileError = videoFileError(file);
    if (fileError) {
      fail(fileError);
      return;
    }
    change("upload-video", () => uploadVideo(file),
      { success: "Video added. Give it a clear title below.", fallback: "Upload failed. Check your connection and try again." });
  }

  // The buckets are private, so each "Open" gets a fresh link that works for an hour.
  // The tab is opened first, while the click still counts, so pop-up blockers allow it.
  async function open(material) {
    const tab = window.open("", "_blank");
    const [signed] = await withSignedMaterialUrls(supabase, [material], 60 * 60).catch(() => []);
    const url = isVideo(signed) ? signed.video_url : signed?.pdf_url;
    if (!url) {
      tab?.close();
      fail("Couldn’t open this file. Try again or re-upload it.");
      return;
    }
    if (tab) tab.location = url;
    else window.location.assign(url);
  }

  // Each PDF's minimum reading time: its own (migration 019), or the course's default when it
  // has none. The row shows the time that actually applies.
  const savedSeconds = (material) => material.read_seconds ?? course.read_seconds;
  const minutesOf = (material) => String(savedSeconds(material) / 60);

  // Typed titles and minutes wait for "Save changes", like Course details; reordering, adding
  // and removing still happen straight away. `edits` lists what each changed row would save.
  const edits = materials.flatMap((material) => {
    const change = {};
    const title = titles[material.id]?.trim();
    if (title !== undefined && title !== material.title) change.title = title;
    const typed = times[material.id];
    if (typed !== undefined && !isVideo(material)) {
      const seconds = typed.trim() === "" ? NaN : Math.round(Number(typed) * 60);
      if (seconds !== savedSeconds(material)) change.read_seconds = seconds;
    }
    return Object.keys(change).length ? [{ material, change }] : [];
  });
  const [justSaved, setJustSaved] = useState(false);

  function discardEdits() {
    setTitles({});
    setTimes({});
  }

  async function saveEdits() {
    if (!edits.length || busy) return;
    if (edits.some(({ change }) => change.title === "")) {
      fail("Every item needs a title.");
      return;
    }
    if (edits.some(({ change }) => "read_seconds" in change && !(change.read_seconds >= 0))) {
      fail("Enter the minutes as a number, like 1 or 2.5.");
      return;
    }
    const saved = await change("edits", async () => {
      const results = await Promise.all(edits.map(({ material, change: fields }) => supabase.from("course_materials").update(fields).eq("id", material.id)));
      return results.find((result) => result.error) || { data: true };
    }, { fallback: "Couldn’t save. Try again." });
    if (!saved) return;
    discardEdits();
    setJustSaved(true);
  }

  // "Saved ✓" shows for a moment after saving.
  useEffect(() => {
    if (!justSaved) return;
    const timer = setTimeout(() => setJustSaved(false), 2500);
    return () => clearTimeout(timer);
  }, [justSaved]);

  const saveOnEnter = (event) => { if (event.key === "Enter") saveEdits(); };

  // Saves the whole new order in one transaction (migration 022).
  function move(index, toIndex) {
    if (toIndex < 0 || toIndex >= materials.length || toIndex === index) return;
    const order = materials.map((material) => material.id);
    order.splice(toIndex, 0, ...order.splice(index, 1));
    setPending({ from: savedMaterials, order });
    change("move", () => supabase.rpc("reorder_course_materials", { p_course_id: course.id, p_ids: order }),
      { fallback: "Couldn’t save the new order. Try again." });
  }

  // Drag to reorder, by the ⠿ handle, with a mouse or a finger. The dragged row follows the
  // pointer and the rows it passes slide aside; it drops where the pointer is let go. The
  // handle also takes the arrow keys, for keyboards.
  function startDrag(event, index) {
    if (busy || event.button > 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const height = event.currentTarget.closest("li").getBoundingClientRect().height + 8;
    setDrag({ index, over: index, startY: event.clientY, dy: 0, height });
  }

  function moveDrag(event) {
    if (!drag) return;
    const others = [...listRef.current.querySelectorAll("li[data-index]")].filter((row) => Number(row.dataset.index) !== drag.index);
    // Rows already slid aside are measured where they started, so the target doesn't flicker.
    const over = others.filter((row) => {
      const rect = row.getBoundingClientRect();
      const shift = Number(row.dataset.shift || 0);
      return rect.top - shift + rect.height / 2 < event.clientY;
    }).length;
    setDrag({ ...drag, over, dy: event.clientY - drag.startY });
  }

  function endDrag() {
    if (!drag) return;
    const { index, over } = drag;
    setDrag(null);
    if (over !== index) move(index, over);
  }

  function dragKeys(event, index) {
    const to = event.key === "ArrowUp" ? index - 1 : event.key === "ArrowDown" ? index + 1 : null;
    if (to === null) return;
    event.preventDefault();
    if (!busy) move(index, to);
  }

  // How far a row slides while another one is dragged past it.
  function shiftOf(index) {
    if (!drag || index === drag.index) return 0;
    if (drag.index < index && index <= drag.over) return -drag.height;
    if (drag.over <= index && index < drag.index) return drag.height;
    return 0;
  }

  async function remove(material) {
    const count = readingCounts[material.id] || 0;
    const warning = count ? ` Its ${count} reading question${count === 1 ? "" : "s"} will be deleted too.` : "";
    if (!(await confirmAction(`Remove “${material.title}” from ${course.code}?${warning} Past attempts are not affected.`, { confirmLabel: "Remove", danger: true }))) return;
    const removed = await change(`remove-${material.id}`, () => supabase.from("course_materials").delete().eq("id", material.id), { success: isVideo(material) ? "Video removed." : "PDF removed." });
    const file = removed && storedMaterialFile(material);
    if (file) await removeStoredFiles(supabase, file.bucket, [file.path]);
  }

  const uploading = busy === "upload" || busy === "upload-video";

  return (
    <section className="tp-card tp-form-card course-decks">
      <div className="tp-label form-section-label--tight">Course material</div>
      {materials.length > 1 && !readOnly && <p className="course-admin__hint">Drag ⠿ to reorder.</p>}
      {notices}

      <ol ref={listRef} className={`course-decks__list${drag ? " is-dragging" : ""}`}>
        {materials.map((material, index) => (
          <li key={material.id} data-index={index} data-shift={shiftOf(index)}
            className={`course-decks__row${drag?.index === index ? " is-dragged" : ""}`}
            style={drag ? { transform: `translateY(${drag.index === index ? drag.dy : shiftOf(index)}px)` } : undefined}>
            {!readOnly && materials.length > 1 && (
              <button type="button" className="course-decks__handle" aria-label={`Reorder ${material.title} (arrow keys move it)`} title="Drag to reorder"
                disabled={Boolean(busy)} onPointerDown={(event) => startDrag(event, index)} onPointerMove={moveDrag}
                onPointerUp={endDrag} onPointerCancel={endDrag} onKeyDown={(event) => dragKeys(event, index)}>⠿</button>
            )}
            <span className="course-decks__number" title={isVideo(material) ? "Video" : "PDF"}>{index + 1}</span>
            <input className="tp-input" aria-label={`Title of item ${index + 1}`} value={titles[material.id] ?? material.title} disabled={readOnly || Boolean(busy)}
              onChange={(event) => setTitles((current) => ({ ...current, [material.id]: event.target.value }))}
              onKeyDown={saveOnEnter} />
            <span className="course-decks__meta">
              {isVideo(material)
                ? ["Video", formatDuration(material.duration_seconds)].filter(Boolean).join(" · ")
                : `PDF · ${readingCounts[material.id] || 0} ${readingCounts[material.id] === 1 ? "question" : "questions"}`}
            </span>
            {isVideo(material) ? <span className="course-decks__time" aria-hidden="true" /> : (
              <label className="course-decks__time" title="Minimum reading time for this PDF">
                <input className="tp-input" type="number" min="0" step="0.5" inputMode="decimal"
                  aria-label={`Minimum reading minutes for ${material.title}`}
                  value={times[material.id] ?? minutesOf(material)}
                  disabled={readOnly || Boolean(busy)}
                  onChange={(event) => setTimes((current) => ({ ...current, [material.id]: event.target.value }))}
                  onKeyDown={saveOnEnter} />
                <span>min</span>
              </label>
            )}
            <button type="button" className="tp-btn tp-btn-ghost course-decks__open" onClick={() => open(material)}>Open</button>
            {!readOnly && (
              <button type="button" className="tp-btn tp-btn-ghost course-decks__remove" aria-label={`Remove ${material.title}`} title="Remove" disabled={Boolean(busy)} onClick={() => remove(material)}>{busy === `remove-${material.id}` ? "…" : "×"}</button>
            )}
          </li>
        ))}
        {materials.length === 0 && <li className="chip-list__empty">Nothing yet.</li>}
      </ol>

      {!readOnly && (edits.length > 0 || justSaved) && (
        <div className="course-decks__save">
          {edits.length > 0 ? (
            <>
              <button type="button" className="tp-btn tp-btn-primary" disabled={Boolean(busy)} onClick={saveEdits}>{busy === "edits" ? "Saving…" : "Save changes"}</button>
              <button type="button" className="tp-btn tp-btn-ghost" disabled={Boolean(busy)} onClick={discardEdits}>Discard</button>
            </>
          ) : <span className="course-decks__saved">Saved ✓</span>}
        </div>
      )}

      {!readOnly && (
        <div className="course-decks__actions">
          <label className="tp-btn tp-btn-ghost course-decks__upload" aria-disabled={Boolean(busy)}>
            {busy === "upload" ? "Uploading…" : "+ Add PDFs"}
            <input type="file" accept="application/pdf,.pdf" multiple disabled={Boolean(busy)} onChange={addDecks} hidden />
          </label>
          <label className="tp-btn tp-btn-ghost course-decks__upload" aria-disabled={Boolean(busy)}>
            {busy === "upload-video" ? `Uploading video… ${videoProgress}%` : "+ Add video"}
            <input type="file" accept="video/mp4,.mp4" disabled={Boolean(busy)} onChange={addVideo} hidden />
          </label>
          {busy === "upload-video" && (
            <div className="course-decks__progress" role="progressbar" aria-label="Video upload" aria-valuenow={videoProgress} aria-valuemin={0} aria-valuemax={100}>
              <span style={{ width: `${videoProgress}%` }} />
            </div>
          )}
          {!uploading && <span className="course-decks__meta">MP4, up to 2 GB. 720p recommended.</span>}
        </div>
      )}
    </section>
  );
}
