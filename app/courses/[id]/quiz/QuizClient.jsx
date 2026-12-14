"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import AskForAttempts from "@/app/courses/AskForAttempts";
import BackToCourses from "@/components/BackToCourses";
import Notice from "@/components/Notice";
import { AssessmentSkeleton } from "@/components/Skeleton";
import { attemptResult, shuffleOptions } from "@/lib/assessment";
import { MAX_ATTEMPTS } from "@/lib/attempts";
import { createClient } from "@/lib/supabase/client";
import usePhone from "@/hooks/usePhone";
import QuizResults from "./QuizResults";
import Arrow from "@/components/Arrow";

const OUT_OF_ATTEMPTS = /no attempts left/i;

// Answers live on this device until submitted, keyed by attempt, so a reload (phones often
// reload a tab after switching apps) resumes the attempt with its answers instead of a blank
// form. Storage can be unavailable (private mode); then answers just aren't kept.
const savedKey = (attemptId) => `assessment-answers:${attemptId}`;
function loadSaved(attemptId, questions) {
  try {
    const saved = JSON.parse(window.localStorage.getItem(savedKey(attemptId)) || "{}");
    const ids = new Set(questions.map((question) => question.id));
    return Object.fromEntries(Object.entries(saved).filter(([id, index]) => ids.has(id) && Number.isInteger(index)));
  } catch {
    return {};
  }
}
function storeSaved(attemptId, answers) {
  try {
    if (answers) window.localStorage.setItem(savedKey(attemptId), JSON.stringify(answers));
    else window.localStorage.removeItem(savedKey(attemptId));
  } catch { /* nothing to do */ }
}

function LockedNotice({ course, askedAt }) {
  return (
    <div className="assessment-page assessment-locked tp-fade-in">
      <div className="tp-display assessment-locked__title">Assessment locked</div>
      <p className="assessment-locked__copy">No attempts left.</p>
      <div className="assessment-locked__actions">
        <AskForAttempts courseId={course.id} askedAt={askedAt} />
      </div>
      <BackToCourses />
    </div>
  );
}

// The database picks the questions, stores the attempt, and grades it (migration 011):
// start_attempt sends the questions without answers, submit_attempt returns the result.
export default function QuizClient({ course, attemptsLeft: initialAttemptsLeft, askedAt = null }) {
  const [supabase] = useState(createClient);
  const router = useRouter();
  const [attemptsLeft, setAttemptsLeft] = useState(initialAttemptsLeft);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [attemptId, setAttemptId] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [answers, setAnswers] = useState({});
  const [result, setResult] = useState(null); // attemptResult() output
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const locked = attemptsLeft <= 0;
  const answeredCount = Object.keys(answers).length;
  const allAnswered = questions.length > 0 && questions.every((question) => answers[question.id] !== undefined);
  // Phones show one question at a time; bigger screens keep the whole list.
  const phone = usePhone();
  const [current, setCurrent] = useState(0);
  const firstUnanswered = questions.findIndex((question) => answers[question.id] === undefined);

  // Each round starts (or resumes) an attempt; retake() starts the next round.
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (locked) return;
    let current = true;
    supabase.rpc("start_attempt", { p_course_id: course.id }).then(({ data, error }) => {
      if (!current) return;
      if (error && OUT_OF_ATTEMPTS.test(error.message)) {
        setAttemptsLeft(0);
      } else {
        setLoadError(!error ? ""
          // The database says "Finish the reading…"; the app calls that step the course material.
          : /finish the reading/i.test(error.message) ? "Finish the course material before starting the assessment."
          : "Couldn’t load the questions. Refresh the page.");
        const loaded = (data?.questions || []).map((question) => shuffleOptions(question));
        setAttemptId(data?.attempt_id || null);
        setQuestions(loaded);
        if (data?.attempt_id) {
          // Pick up where the learner left off: the first question without a saved answer.
          const saved = loadSaved(data.attempt_id, loaded);
          const resumeAt = loaded.findIndex((question) => saved[question.id] === undefined);
          setAnswers(saved);
          setCurrent(resumeAt === -1 ? Math.max(loaded.length - 1, 0) : resumeAt);
        }
      }
      setLoading(false);
    });
    return () => {
      current = false;
    };
  }, [locked, supabase, course.id, round]);

  async function submit() {
    setSubmitting(true);
    setSubmitError("");
    const { data, error } = await supabase.rpc("submit_attempt", { p_attempt_id: attemptId, p_answers: answers });
    if (error) {
      setSubmitError(OUT_OF_ATTEMPTS.test(error.message)
        ? "No attempts left. Ask your admin for more."
        : "Couldn’t save your answers. Try again.");
      setSubmitting(false);
      return;
    }
    storeSaved(attemptId, null);
    setResult(attemptResult(data));
    setAttemptsLeft(data.attempts_left);
    setSubmitting(false);
  }

  function retake() {
    setResult(null);
    setAnswers({});
    setCurrent(0);
    setAttemptId(null);
    setLoading(true);
    setRound((value) => value + 1);
    router.refresh();
    window.scrollTo({ top: 0 });
  }

  function answer(questionId, index) {
    setAnswers((existing) => {
      const next = { ...existing, [questionId]: index };
      if (attemptId) storeSaved(attemptId, next);
      return next;
    });
  }

  function show(index) {
    setCurrent(index);
    window.scrollTo({ top: 0 });
  }

  if (result) {
    return <QuizResults course={course} result={result} attemptsLeft={attemptsLeft} onRetake={retake} />;
  }
  if (locked) return <LockedNotice course={course} askedAt={askedAt} />;
  if (loading) return <AssessmentSkeleton showNav={false} />;

  const shown = phone ? questions.slice(current, current + 1) : questions;
  const last = current === questions.length - 1;
  const submitLabel = submitting ? "Submitting…" : allAnswered ? "Submit assessment" : `Answer all to submit (${questions.length - answeredCount} left)`;

  return (
    <div className={`assessment-page tp-fade-in${phone ? " is-stepped" : ""}`}>
      <BackToCourses />
      <header className="assessment-header">
        <div className="tp-label">{course.title} · Step 2 of 2</div>
        <div className="assessment-header__title">
          <h1 className="tp-display">Assessment</h1>
          {questions.length > 0 && <span className="tp-mono">{phone ? `${current + 1} of ${questions.length}` : `${answeredCount} of ${questions.length} answered`}</span>}
        </div>
        {phone && questions.length > 1 ? (
          // One dot per question: filled once answered, ringed for the one on screen. Tap to jump.
          <div className="assessment-steps" role="group" aria-label="Questions">
            {questions.map((question, index) => (
              <button key={question.id} type="button" aria-label={`Question ${index + 1}${answers[question.id] !== undefined ? ", answered" : ""}`}
                aria-current={index === current ? "step" : undefined}
                className={`assessment-step${answers[question.id] !== undefined ? " is-answered" : ""}${index === current ? " is-current" : ""}`}
                onClick={() => show(index)} />
            ))}
          </div>
        ) : (
          <div className="assessment-progress" aria-label={`${answeredCount} of ${questions.length} questions answered`}>
            <span style={{ width: `${questions.length ? (answeredCount / questions.length) * 100 : 0}%` }} />
          </div>
        )}
        <p>
          Pass: {course.pass_threshold}%{questions.some((question) => question.is_mandatory) && <> and every <b>Mandatory</b> question right</>} · {attemptsLeft} of {MAX_ATTEMPTS} attempts left
        </p>
      </header>

      <Notice tone="error">{loadError}</Notice>
      {!loadError && questions.length === 0 && <Notice>No questions yet. Check back later.</Notice>}

      <div className="assessment-list">
        {shown.map((question) => {
          const index = questions.indexOf(question);
          return (
            <section key={question.id} className="tp-card assessment-card" aria-labelledby={`question-${question.id}`}>
              <div className="assessment-question">
                <span className="assessment-question__number">{String(index + 1).padStart(2, "0")}</span>
                <div>
                  {question.is_mandatory && <span className="tp-badge question-mandatory-badge">Mandatory</span>}
                  <h2 id={`question-${question.id}`}>{question.question_text}</h2>
                </div>
              </div>
              {question.image_url && <img className="question-media question-media--assessment" src={question.image_url} alt="Reference for this question" />}
              <div className="assessment-options" role="group" aria-labelledby={`question-${question.id}`}>
                {question.shuffled.map((option) => {
                  const selected = answers[question.id] === option.originalIndex;
                  return (
                    <button
                      type="button"
                      key={option.originalIndex}
                      className={selected ? "tp-opt sel" : "tp-opt"}
                      aria-pressed={selected}
                      onClick={() => answer(question.id, option.originalIndex)}
                    >
                      <span className="assessment-option__radio">{selected && <i />}</span>
                      <span>{option.text}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>

      <Notice tone="error" className="assessment-submit__error">{submitError}</Notice>
      {questions.length > 0 && (phone ? (
        <div className="assessment-submit">
          <button type="button" className="tp-btn tp-btn-ghost assessment-submit__back" aria-label="Previous question" disabled={current === 0} onClick={() => show(current - 1)}><Arrow direction="left" /></button>
          {!last
            ? <button type="button" className="tp-btn tp-btn-primary assessment-submit__button" onClick={() => show(current + 1)}>Next <Arrow /></button>
            : allAnswered
              ? <button type="button" className="tp-btn tp-btn-primary assessment-submit__button" disabled={!attemptId || submitting} onClick={submit}>{submitLabel}</button>
              : <button type="button" className="tp-btn tp-btn-primary assessment-submit__button" onClick={() => show(firstUnanswered)}>Go to question {firstUnanswered + 1}</button>}
        </div>
      ) : (
        <div className="assessment-submit">
          <button type="button" className="tp-btn tp-btn-primary assessment-submit__button" disabled={!allAnswered || !attemptId || submitting} onClick={submit}>
            {submitLabel}
          </button>
        </div>
      ))}
    </div>
  );
}
