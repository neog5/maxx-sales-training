// A small arrow drawn as an icon, so it sits on the middle of the line. Text arrows (← → ‹ ›)
// sit at the font's own height and look a little low or high next to words.
// `direction`: "left" or "right". `chevron`: an open ‹ › shape instead of a full arrow.
const PATHS = {
  arrow: { right: "M4 10h12M11 5l5 5-5 5", left: "M16 10H4M9 5l-5 5 5 5" },
  chevron: { right: "M7.5 4l6 6-6 6", left: "M12.5 4l-6 6 6 6" },
};

export default function Arrow({ direction = "right", chevron = false, className = "" }) {
  return (
    <svg className={`tp-arrow ${className}`} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d={PATHS[chevron ? "chevron" : "arrow"][direction]} />
    </svg>
  );
}
