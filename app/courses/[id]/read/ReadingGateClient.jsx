"use client";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import BigTick from "@/components/BigTick";
import { shuffleOptions } from "@/lib/assessment";
import { formatMinutes, plural } from "@/lib/format";
import { isVideo } from "@/lib/course-materials";
import { startReading } from "@/lib/queries";
import { routes } from "@/lib/routes";
import { createClient } from "@/lib/supabase/client";
import CheckpointCard from "./CheckpointCard";
import PdfReader from "./PdfReader";
import Link from "next/link";
import ReadingProgressCard from "./ReadingProgressCard";
import VideoReader from "./VideoReader";
import Arrow from "@/components/Arrow";

// What the learner has to do, shown above the reader.

// The database picks the checkpoint questions, checks each answer and decides when the reading
// is finished (migrations 011, 014 and 018), so the browser never sees the correct answers.
// Materials are PDF decks and videos. Videos have no checkpoints and no minimum time: each
// one counts as soon as it's opened (the database records it, so a reload keeps it).
// Each PDF deck has its own minimum reading time (the deck's read_seconds, or the course's
// read_seconds when the deck has none: migration 019), counted while that deck
// is open. The clock keeps running while a reading question is waiting for an answer.
// `review` is set once the learner has finished the material: the page is then for looking
// back at it, with no new session, timer or questions.
export default function ReadingGateClient({ course, materials, review = false, certificateId = null }) {
  const [supabase] = useState(createClient);
  const router = useRouter();
  const startedRef = useRef(false);
  const sectionRef = useRef(null);
  // Seconds spent on each PDF deck, by material id.
  const [deckSeconds, setDeckSeconds] = useState({});
  const [sessionId, setSessionId] = useState(null);
  const [readingQuestions, setReadingQuestions] = useState([]);
  const [questionsLoading, setQuestionsLoading] = useState(!review);
  const [answeredIds, setAnsweredIds] = useState([]);
  // Furthest page reached in the open deck; checkpoints open when the reader gets to them.
  const [furthestPage, setFurthestPage] = useState(1);
  const [deckIndex, setDeckIndex] = useState(0);
  const [openedDecks, setOpenedDecks] = useState([0]);
  // Ids of the videos opened, as recorded by the database.
  const [openedVideos, setOpenedVideos] = useState([]);
  const [selectedAnswer, setSelectedAnswer] = useState(undefined);
  // The database's verdict on the selected answer: { correct, explanation }, or null.
  const [feedback, setFeedback] = useState(null);
  const [checking, setChecking] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [progressError, setProgressError] = useState("");
  // Saving can be retried, unlike failing to load the session or checkpoints.
  const [saveError, setSaveError] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [showProgress, setShowProgress] = useState(false);

  // Minimum seconds for a PDF deck: its own time if an admin set one, else the course's.
  const needFor = (material) => material?.read_seconds ?? course.read_seconds;
  const videos = materials.filter(isVideo);
  const pdfDecks = materials.map((material, index) => ({ material, index })).filter(({ material }) => !isVideo(material));
  const viewOnly = course.view_only;
  const deck = materials[deckIndex];
  const onPdf = Boolean(deck) && !isVideo(deck);
  const multiDeck = materials.length > 1;
  const multiPdf = pdfDecks.length > 1;
  const timeOn = (material) => Math.min(deckSeconds[material.id] || 0, needFor(material));
  // A deck is read once it has been opened and has had its minimum time.
  const deckDone = (material, index) => (isVideo(material) ? openedVideos.includes(material.id) : openedDecks.includes(index) && timeOn(material) >= needFor(material));
  const decksRead = pdfDecks.filter(({ material, index }) => openedDecks.includes(index) && timeOn(material) >= needFor(material)).length;
  const decksLeft = pdfDecks.length - decksRead;
  const deckTimeLeft = onPdf ? needFor(deck) - timeOn(deck) : 0;
  const timing = !review && deckTimeLeft > 0;
  const unopenedVideos = videos.filter((video) => !openedVideos.includes(video.id)).length;
  const remainingQuestions = readingQuestions.length - answeredIds.length;
  const orderedQuestions = useMemo(() => [...readingQuestions].sort((a, b) => a.page_number - b.page_number), [readingQuestions]);
  // The next checkpoint is the earliest unanswered one in the deck being read.
  const unanswered = orderedQuestions.find((question) => question.material_id === deck?.id && !answeredIds.includes(question.id));
  // The checkpoint stays open until answered, even if the reader scrolls back.
  const activeQuestion = unanswered && furthestPage >= unanswered.page_number ? unanswered : null;
  // A course with no material yet can't be finished: there's nothing to have gone through.
  const empty = materials.length === 0;
  const done = !empty && decksLeft === 0 && remainingQuestions === 0 && unopenedVideos === 0;
  const questionProgress = questionsLoading ? 0 : readingQuestions.length ? Math.round((answeredIds.length / readingQuestions.length) * 100) : 100;

  // Saves that a video was opened (mark_video_watched, migration 014). A failure can be
  // retried by refreshing the page.
  async function recordVideoOpened(session, material) {
    const { data, error } = await supabase.rpc("mark_video_watched", { p_session_id: session, p_material_id: material.id });
    if (error) {
      setSaveError("Couldn’t save that. Refresh the page.");
      return;
    }
    setSaveError("");
    setOpenedVideos(data.watched_videos || []);
  }

  // The first material is open from the start, so a video there counts right away.
  const recordFirstVideo = useEffectEvent((session, opened) => {
    if (isVideo(materials[0]) && !opened.includes(materials[0].id)) recordVideoOpened(session, materials[0]);
  });

  // Once per mount: a ref, unlike state, survives React Strict Mode's second effect run.
  // (start_reading reuses an open session, but two calls at once could each create one.)
  useEffect(() => {
    if (review || startedRef.current) return;
    startedRef.current = true;
    startReading(supabase, course.id)
      .then((data) => {
        setSessionId(data.session_id);
        setReadingQuestions(data.questions.map((question) => shuffleOptions(question)));
        setAnsweredIds(data.questions.filter((question) => question.answered).map((question) => question.id));
        const opened = data.watched_videos || [];
        setOpenedVideos(opened);
        recordFirstVideo(data.session_id, opened);
      })
      .catch(() => setProgressError("Couldn’t start. Refresh the page."))
      .finally(() => setQuestionsLoading(false));
  }, [supabase, course.id, review]);

  // Counts time on the open deck until it has had its minimum.
  const timedDeckId = timing ? deck.id : null;
  const timedDeckNeed = timing ? needFor(deck) : 0;
  useEffect(() => {
    if (!timedDeckId) return;
    const timer = setInterval(() => setDeckSeconds((seconds) => ({ ...seconds, [timedDeckId]: Math.min((seconds[timedDeckId] || 0) + 1, timedDeckNeed) })), 1000);
    return () => clearInterval(timer);
  }, [timedDeckId, timedDeckNeed]);

  function openDeck(index) {
    if (index === deckIndex || activeQuestion) return;
    setDeckIndex(index);
    setFurthestPage(1);
    setOpenedDecks((opened) => (opened.includes(index) ? opened : [...opened, index]));
    if (!review && isVideo(materials[index]) && sessionId && !openedVideos.includes(materials[index].id)) recordVideoOpened(sessionId, materials[index]);
  }

  // Bring the new material's top back into view.
  function goTo(index) {
    openDeck(index);
    sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function proceed() {
    if (!sessionId || completing) return;
    setCompleting(true);
    setSaveError("");
    const { data, error } = await supabase.rpc("finish_reading", { p_session_id: sessionId, p_acknowledged: viewOnly && acknowledged });
    if (error) {
      setSaveError(/minimum reading time/i.test(error.message) ? "Not enough reading time yet."
        : /watch every video/i.test(error.message) ? "Open every video, then try again."
        : /acknowledgement/i.test(error.message) ? "Tick the box first."
        : "Couldn’t save. Try again.");
      setCompleting(false);
      return;
    }
    if (!viewOnly) {
      router.push(routes.quiz(course.id));
      return;
    }
    // The database issues the certificate when the reading of a reading-only course is finished.
    router.push(data?.certificate_id ? routes.certificate(data.certificate_id) : routes.courses);
    router.refresh();
  }

  async function handleAnswerAction() {
    if (!feedback) {
      setChecking(true);
      const { data, error } = await supabase.rpc("answer_reading_question", { p_session_id: sessionId, p_question_id: activeQuestion.id, p_selected_index: selectedAnswer });
      setChecking(false);
      if (error) {
        setSaveError("Couldn’t check that. Try again.");
        return;
      }
      setSaveError("");
      setFeedback(data);
      return;
    }
    if (feedback.correct) setAnsweredIds((ids) => [...ids, activeQuestion.id]);
    setSelectedAnswer(undefined);
    setFeedback(null);
  }

  function questionLocation(question) {
    const deckNumber = materials.findIndex((material) => material.id === question.material_id) + 1;
    return `${multiDeck ? `PDF ${deckNumber}, ` : ""}page ${question.page_number}`;
  }

  const timeLeftLabel = timing ? `${formatMinutes(deckTimeLeft)} left` : "";

  // What's left before the material is done, in a few words: the next thing that's missing.
  function leftLabel() {
    if (empty) return "No material yet";
    if (done) return "Done ✓";
    if (activeQuestion) return "Answer the question";
    if (timing) return timeLeftLabel;
    if (remainingQuestions > 0) return `${plural(remainingQuestions, "question")} left`;
    if (decksLeft > 0) return `${plural(decksLeft, "PDF")} left`;
    return `${plural(unopenedVideos, "video")} to open`;
  }

  // The footer button says what's left too; it becomes the way on once done.
  function footerLabel() {
    if (completing) return "Saving…";
    if (done) return <>{viewOnly ? "Get certificate" : "Start assessment"} <Arrow /></>;
    return leftLabel();
  }

  // Beside the button: only errors, or a tick once everything's done.
  const footerMessage = progressError || saveError || (done ? "Done" : "");

  const checkpointCard = (
    <CheckpointCard
      loading={questionsLoading}
      questionCount={readingQuestions.length}
      answeredCount={answeredIds.length}
      activeQuestion={activeQuestion}
      location={activeQuestion ? questionLocation(activeQuestion) : ""}
      selectedAnswer={selectedAnswer}
      feedback={feedback}
      checking={checking}
      onSelect={setSelectedAnswer}
      onAction={handleAnswerAction}
    />
  );

  // Where a finished course's review page leads: the certificate, or the assessment.
  const reviewNext = certificateId
    ? { href: routes.certificate(certificateId), label: "View certificate", arrow: true }
    : !viewOnly ? { href: routes.quiz(course.id), label: "Go to assessment", arrow: true } : { href: routes.courses, label: "Back to courses" };

  const progress = {
    status: empty ? "No material yet" : done ? "Complete" : activeQuestion ? "Answer the question" : "In progress",
    time: onPdf && needFor(deck) > 0 ? { label: multiPdf ? "Time on this PDF" : "Time", left: deckTimeLeft, percent: Math.round((timeOn(deck) / needFor(deck)) * 100) } : null,
    questionProgress,
    answeredCount: answeredIds.length,
    questionCount: readingQuestions.length,
    decks: multiPdf ? { read: decksRead, total: pdfDecks.length } : null,
    videos: videos.length ? { opened: videos.length - unopenedVideos, total: videos.length } : null,
  };

  // What to do next (move on), or what went wrong. Only shown when there's something to say; what's
  // left while reading is in the Progress card. In the top row on bigger screens, at the bottom on phones.
  const action = (review || done || completing || progressError || saveError) && (review ? (
    <>
      <span className="reading-footer__done"><BigTick size={28} label="Course material complete" /> Done</span>
      <Link href={reviewNext.href} className={`tp-btn ${certificateId ? "tp-btn-success" : "tp-btn-primary"}`}>{reviewNext.label}{reviewNext.arrow && <Arrow />}</Link>
    </>
  ) : (
    <>
      {done && viewOnly && !progressError
        // Reading-only courses end with the learner's statement (saved by finish_reading).
        ? <label className="reading-acknowledge">
            <input type="checkbox" checked={acknowledged} disabled={completing} onChange={(event) => { setAcknowledged(event.target.checked); setSaveError(""); }} />
            <span>{saveError || "I have read and understand the information"}</span>
          </label>
        : done && !progressError && !saveError
        ? <span className="reading-footer__done"><BigTick size={28} label="Course material complete" /> {footerMessage}</span>
        : <span>{footerMessage}</span>}
      <button type="button" className="tp-btn tp-btn-primary" disabled={!done || !sessionId || completing || Boolean(progressError) || (viewOnly && !acknowledged)} onClick={proceed}>
        {footerLabel()}
      </button>
    </>
  ));

  return (
    // On laptops the reader fills the rest of the screen (learner.css .fills-screen).
    <main className="reading-shell tp-fade-in fills-screen">
      {/* Phones only (learner.css): one slim bar in place of the site header, back link and title. */}
      <div className="reading-phonebar">
        <Link href={routes.courses} className="reading-phonebar__back" aria-label="Back to courses"><Arrow direction="left" /></Link>
        <span className="reading-phonebar__title">{course.title}</span>
        {!review && (
          <button type="button" className={`reading-phonebar__progress${done ? " is-done" : ""}`} aria-expanded={showProgress} aria-controls="reading-progress-panel"
            aria-label={`Progress: ${leftLabel()}`} onClick={() => setShowProgress((open) => !open)}>
            {leftLabel()}
          </button>
        )}
        {/* The Progress card, which sits beside the reader on bigger screens, drops down from here on
            phones. A tap on it closes it again; the toggle above does the same from the keyboard. */}
        {showProgress && !review && (
          <div id="reading-progress-panel" className="reading-phonebar__panel" role="region" aria-label="Progress" onClick={() => setShowProgress(false)}>
            <ReadingProgressCard {...progress} />
          </div>
        )}
      </div>
      {/* One slim row above the reader: back, title, and the next step (or where you are). */}
      <header className="reading-header">
        <Link href={routes.courses} className="reading-header__back" aria-label="Back to courses" title="Back to courses"><Arrow direction="left" /></Link>
        <h1 className="tp-display" title={course.title}>{course.title}</h1>
        {action
          ? <div className="reading-header__action">{action}</div>
          : !review && (
            <>
              <div className="reading-header__step"><span>1</span> Course material <Arrow className="reading-header__arrow" /> <span>2</span> {viewOnly ? "Certificate" : "Assessment"}</div>
              {/* Tablets (learner.css): what's left, opening the Progress card, as on phones. */}
              <button type="button" className={`reading-phonebar__progress reading-header__progress${done ? " is-done" : ""}`} aria-expanded={showProgress} aria-controls="reading-progress-panel-top"
                aria-label={`Progress: ${leftLabel()}`} onClick={() => setShowProgress((open) => !open)}>
                {leftLabel()}
              </button>
            </>
          )}
        {showProgress && !review && (
          <div id="reading-progress-panel-top" className="reading-phonebar__panel reading-header__panel" role="region" aria-label="Progress" onClick={() => setShowProgress(false)}>
            <ReadingProgressCard {...progress} />
          </div>
        )}
      </header>

      <div className={`reading-workspace${review ? " is-review" : ""}`}>
        <section ref={sectionRef}>
          {/* Material tabs with Previous/Next on the same row, above the reader, so they're visible
              without scrolling. What's left to do is in the footer, not repeated up here. */}
          {multiDeck && (
            <div className="deck-bar">
              {/* Phones: a picker in place of the tabs, which get cut off there (learner.css). */}
              <label className="deck-picker">
                <span className="tp-sr-only">Course material</span>
                <select value={deckIndex} disabled={Boolean(activeQuestion)} onChange={(event) => goTo(Number(event.target.value))}>
                  {materials.map((material, index) => (
                    <option key={material.id} value={index}>
                      {index + 1}. {material.title}{!review && index !== deckIndex && deckDone(material, index) ? " ✓" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <div className="deck-tabs" role="group" aria-label="Course materials">
                {materials.map((material, index) => (
                  <button
                    key={material.id}
                    type="button"
                    aria-current={index === deckIndex ? "true" : undefined}
                    className={index === deckIndex ? "deck-tab is-active" : "deck-tab"}
                    disabled={Boolean(activeQuestion) && index !== deckIndex}
                    title={activeQuestion ? "Answer the reading question first" : material.title}
                    onClick={() => openDeck(index)}
                  >
                    {!review && index !== deckIndex && deckDone(material, index)
                      ? <span className="deck-tab__number is-done" aria-label="Done">✓</span>
                      : <span className="deck-tab__number">{index + 1}</span>}
                    <span className="deck-tab__title">{material.title}</span>
                  </button>
                ))}
              </div>
              <nav className="deck-nav" aria-label="Move between course materials">
                <button type="button" className="tp-btn tp-btn-ghost tp-btn--compact" disabled={deckIndex === 0 || Boolean(activeQuestion)} onClick={() => goTo(deckIndex - 1)}>
                  <Arrow direction="left" /> <span className="deck-nav__word">Previous</span>
                </button>
                <span className="deck-nav__count">{deckIndex + 1} of {materials.length}</span>
                {deckIndex < materials.length - 1
                  ? (
                    <button type="button" className="tp-btn tp-btn-primary tp-btn--compact deck-nav__next" disabled={Boolean(activeQuestion)} title={`Next: ${materials[deckIndex + 1].title}`} onClick={() => goTo(deckIndex + 1)}>
                      <span className="deck-nav__word">Next</span> <Arrow />
                    </button>
                  )
                  : <span className="deck-nav__last">Last one</span>}
              </nav>
            </div>
          )}
          <div className="tp-card reader-frame">
            {isVideo(deck)
              ? <VideoReader key={deck.id} url={deck.video_url} title={deck.title} />
              : (
                <PdfReader
                  key={deck?.id || "none"}
                  url={deck?.pdf_url}
                  title={deck?.title || course.title}
                  onPageChange={(page) => setFurthestPage((furthest) => Math.max(furthest, page))}
                  fullscreenStatus={activeQuestion ? "Reading question" : timeLeftLabel}
                  fullscreenPanel={activeQuestion ? checkpointCard : null}
                />
              )}
          </div>
        </section>

        {!review && (
          <aside className="reading-question-panel">
            <ReadingProgressCard {...progress} />
            {checkpointCard}
          </aside>
        )}
      </div>

      {/* Phones only (learner.css): the same next step, at the bottom. */}
      {action && <div className="reading-footer" data-covers-pdf>{action}</div>}
    </main>
  );
}
