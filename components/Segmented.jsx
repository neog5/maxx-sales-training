"use client";

// One choice out of a few, as a row of joined buttons (a segmented control). Each option is a
// real radio button underneath, so keyboards and screen readers treat it as a radio group.
//   <Segmented label="Who can see this course" name="access" value={value} onChange={setValue}
//     options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} />
export default function Segmented({ label, name, options, value, onChange, disabled = false }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={String(option.value)} className={`segmented__option${option.value === value ? " is-selected" : ""}`}>
          <input type="radio" name={name} checked={option.value === value} disabled={disabled} onChange={() => onChange(option.value)} />
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  );
}
