# Post-launch features

Features agreed with the product owner and deliberately left until after the production launch.
Each entry says why it's wanted, what it should do, and what to watch out for.

## Phone slide viewer

**Why.** Most course PDFs are landscape slides. On a phone held upright a slide is about 330px
wide, so tables and small labels (e.g. "Flexion Extension Gaps" in Freedom Knee) can't be read.
Pinch zoom works, but then the learner pans around a box on a small screen. Raised in the
phone review of 1 Dec 2026.

**What it should do (phones only, `max-width: 680px`).**
- Tapping a page opens it in a full-screen viewer drawn over the app (a fixed overlay, not the
  browser's Fullscreen API, which iPhone Safari doesn't support for pages).
- One slide at a time, as large as the screen allows. Swipe left/right moves between slides.
  Pinch zooms within the slide; double-tap toggles fit and 2×.
- When the phone is upright and the slide is landscape, show a small "Turn your phone" hint the
  first time; turning the phone fills the screen with the slide.
- A close button (and the phone's back gesture) returns to the reader on the same page.
- Reading questions still appear: the question sheet slides up over the viewer when the learner
  reaches a checkpoint page, exactly as it does over the reader.
- The page reached in the viewer counts as reached in the reader (`onPageChange`), and the
  reading timer keeps running.

**Notes for building it.**
- The reader already draws every page to a canvas (`app/courses/[id]/read/PdfReader.jsx`). The
  viewer can re-render one page at the screen's size with pdf.js rather than scaling the
  existing canvas, so text stays sharp.
- Render only the current slide and its neighbours; phones run out of canvas memory if every
  page is drawn at full-screen size.
- Swipes must not fight the pinch zoom: only change slides when the slide isn't zoomed in.
- Respect `prefers-reduced-motion` for the slide transition.
- Test on a real iPhone (Safari) and Android (Chrome), upright and sideways.

## Move AI question suggestions off OpenRouter

**Why.** GitHub issue #7. A direct Claude or Gemini integration could be cheaper or more reliable,
and it would let suggestions work from videos (transcripts). Decided on 2 Dec 2026 to keep
OpenRouter for the launch, with a paid OpenRouter API key on production.

**What it should do.** Same suggestion flow as today (pick a PDF, choose how many reading and
assessment questions, review, add). Only the provider behind
`app/api/admin/question-suggestions/route.js` and `lib/question-suggestions.js` changes.

**Notes for building it.** Keep the strict JSON checks and the one repair retry. Re-check the PDF
size limits for the new provider, and keep PDFs passed by signed URL so the Worker never downloads them.

## Favicon

**Why.** Browser tabs and bookmarks show a blank icon. Moved after launch on 3 Dec 2026.

**What it should do.** A square Maxx mark as `app/icon.png` (and `app/apple-icon.png` for phone home screens). Next.js picks both up without code. Needs a square version of the logo from the brand files; the wide wordmark doesn't read at 16px.

## Private question images

**Why.** The `question-images` bucket is public, so anyone with an image's address can see it (listed under [Security → Still open](developer/security.md#still-open)). Accepted for launch on 3 Dec 2026: the images are product diagrams, not personal data.

**What it should do.** Make the bucket private and hand out signed links, like course PDFs (migration 013). Past attempts store the public address in their question snapshots, so attempt reviews need the same signing.
