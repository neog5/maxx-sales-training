"use client";

import { GENERATION_LIMITS } from "@/lib/question-suggestions";

// Picks the deck and how many questions to generate, then starts generation.
// `folded` hides it on phones until "Suggest with AI" is tapped; bigger screens always show it.
export default function SuggestionLauncher({ materials, deckId, onDeckChange, counts, onCountChange, onGenerate, folded = false }) {
  const total = Number(counts.reading) + Number(counts.main);
  return (
    <div className={`suggestion-launch${folded ? " is-folded" : ""}`}>
      {materials.length > 1 ? (
        <label className="suggestion-launch__deck">
          <b>Generate from PDF</b>
          <select className="tp-input" value={deckId} onChange={(event) => onDeckChange(event.target.value)}>
            {materials.map((material, index) => <option key={material.id} value={material.id}>{material.number ?? index + 1}. {material.title}</option>)}
          </select>
        </label>
      ) : <span>Generate from this course’s PDF</span>}
      <label><b>Reading checkpoints</b><input className="tp-input" type="number" min="0" max={GENERATION_LIMITS.reading.max} value={counts.reading} onChange={(event) => onCountChange("reading", event.target.value)} /></label>
      <label><b>Assessment questions</b><input className="tp-input" type="number" min="0" max={GENERATION_LIMITS.main.max} value={counts.main} onChange={(event) => onCountChange("main", event.target.value)} /></label>
      <button type="button" className="tp-btn tp-btn-ghost" onClick={onGenerate} disabled={!(total > 0)}>Suggest questions</button>
    </div>
  );
}
