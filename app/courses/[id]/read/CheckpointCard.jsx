"use client";

import { useState } from "react";
import BigTick from "@/components/BigTick";
import Skeleton from "@/components/Skeleton";
import StatusBadge from "@/components/StatusBadge";

function CheckpointSkeleton() {
  return (
    <div className="checkpoint-skeleton" aria-busy="true" aria-label="Loading course material">
      <Skeleton className="checkpoint-skeleton__count" />
      <Skeleton className="checkpoint-skeleton__badge" />
      <Skeleton className="checkpoint-skeleton__question" />
      <Skeleton className="checkpoint-skeleton__option" />
      <Skeleton className="checkpoint-skeleton__option" />
      <Skeleton className="checkpoint-skeleton__option" />
      <span className="tp-sr-only" role="status">Loading course material…</span>
    </div>
  );
}

// `feedback` is the database’s verdict on the selected answer ({ correct, explanation }), or
// null before checking. A wrong answer only marks the chosen option; the right one isn’t revealed.
function ActiveCheckpoint({ question, location, selectedAnswer, feedback, checking, onSelect, onAction }) {
  const answerChecked = Boolean(feedback);
  const actionLabel = checking ? "Checking…" : !answerChecked ? "Check answer" : feedback.correct ? "Continue reading" : "Try again";
  return (
    <div className="tp-fade-in">
      <StatusBadge tone="warn" className="checkpoint-badge">Reading question · {location}</StatusBadge>
      <div className="checkpoint-question">{question.question_text}</div>
      {question.image_url && <img className="question-media question-media--reading" src={question.image_url} alt="Reference for this question" />}
      <div className="checkpoint-options">
        {question.shuffled.map((option) => {
          const selected = selectedAnswer === option.originalIndex;
          const isCorrect = answerChecked && selected && feedback.correct;
          const isWrong = answerChecked && selected && !feedback.correct;
          const stateClass = isCorrect ? "is-correct" : isWrong ? "is-wrong" : !answerChecked && selected ? "sel" : "";
          return (
            <button
              type="button"
              key={option.originalIndex}
              className={`tp-opt checkpoint-option ${stateClass}`}
              aria-pressed={selected}
              disabled={answerChecked || checking}
              onClick={() => onSelect(option.originalIndex)}
            >
              <span className="checkpoint-option__text">{option.text}</span>
              {isCorrect && <span className="answer-mark" aria-hidden="true">✓</span>}
              {isWrong && <span className="answer-mark" aria-hidden="true">×</span>}
            </button>
          );
        })}
      </div>
      <div aria-live="polite">
        {answerChecked && (
          <div className={feedback.correct ? "answer-feedback is-correct" : "answer-feedback is-wrong"}>
            {feedback.correct ? "Correct. " : "That answer is incorrect. "}{feedback.explanation}
          </div>
        )}
      </div>
      <div className="checkpoint-actions">
        <button type="button" className="tp-btn tp-btn-primary" disabled={selectedAnswer === undefined || checking} onClick={onAction}>{actionLabel}</button>
      </div>
    </div>
  );
}

// The side panel that asks a question when the reader reaches its page.
// `location` describes where the active question sits, e.g. "deck 2, page 4".
// Not shown at all for a course without reading questions.
export default function CheckpointCard({ loading, questionCount, answeredCount, activeQuestion, location, selectedAnswer, feedback, checking, onSelect, onAction }) {
  // Phones: the question sheet can be tucked away to look at the page, then brought back.
  // Stored by question id, so the next question always opens in full.
  const [hiddenId, setHiddenId] = useState(null);
  if (loading) {
    return <div className="tp-card reading-question-card"><CheckpointSkeleton /></div>;
  }

  if (!questionCount) return null;

  const allAnswered = questionCount > 0 && answeredCount === questionCount;
  // On phones the open question slides up over the reader (see learner.css), so nobody has to
  // know to scroll down for it; the idle and finished states are hidden there.
  const state = activeQuestion ? "is-active" : allAnswered ? "is-complete" : "is-idle";
  const tucked = Boolean(activeQuestion) && hiddenId === activeQuestion.id;
  return (
    <div className={`tp-card reading-question-card ${state}${tucked ? " is-tucked" : ""}`} role={activeQuestion ? "dialog" : undefined} aria-label={activeQuestion ? "Reading question" : undefined}>
      {activeQuestion && (
        <button type="button" className="checkpoint-sheet-toggle" aria-expanded={!tucked}
          onClick={() => setHiddenId(tucked ? null : activeQuestion.id)}>
          {tucked ? "Show question ▴" : "Hide ▾"}
        </button>
      )}
      {activeQuestion ? (
        <ActiveCheckpoint
          question={activeQuestion}
          location={location}
          selectedAnswer={selectedAnswer}
          feedback={feedback}
          checking={checking}
          onSelect={onSelect}
          onAction={onAction}
        />
      ) : allAnswered ? (
        <div className="reading-question-complete tp-fade-in">
          <BigTick size={64} />
          <div className="tp-display">All questions answered</div>
        </div>
      ) : (
        <div className="tp-fade-in">
          <div className="checkpoint-idle__copy">
            Questions appear here as you read.
          </div>
        </div>
      )}
    </div>
  );
}
