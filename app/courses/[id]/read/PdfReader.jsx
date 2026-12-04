"use client";

import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import Skeleton from "@/components/Skeleton";
import { loadPdfjs } from "@/components/pdfjs";
import Arrow from "@/components/Arrow";

// Zoom out goes to 50%, or further if that's what it takes to see a whole page at once.
const MIN_ZOOM = 0.5;
const LOWEST_ZOOM = 0.1;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.1;
// Pinch zoom previews instantly with a CSS scale, then re-draws the pages sharply once the
// fingers stop for this long.
const PINCH_SETTLE_MS = 220;
// Keep each page canvas within what browsers draw reliably (and within memory) at high zoom.
const MAX_CANVAS_SIDE = 4096;
// Visibility steps for working out which page is being read.
const TRACK_THRESHOLDS = Array.from({ length: 51 }, (_, index) => index / 50);
const noSubscribe = () => () => {};
const clampZoom = (value, minZoom = MIN_ZOOM) => Math.min(MAX_ZOOM, Math.max(minZoom, value));
// The + and − buttons move between 10% steps, so after a pinch they land back on round numbers.
// The last step out stops at the lowest zoom (a whole page in view).
const stepZoom = (zoom, direction, minZoom) => clampZoom(direction > 0
  ? (Math.floor(zoom / ZOOM_STEP + 1e-6) + 1) * ZOOM_STEP
  : (Math.ceil(zoom / ZOOM_STEP - 1e-6) - 1) * ZOOM_STEP, minZoom);
// The zoom slider, as in Word: 100% in the middle, the lowest zoom at the left end, the highest
// at the right. Positions run 0–100.
const zoomToSlider = (zoom, minZoom) => (zoom <= 1
  ? ((zoom - minZoom) / (1 - minZoom)) * 50
  : 50 + ((zoom - 1) / (MAX_ZOOM - 1)) * 50);
const sliderToZoom = (position, minZoom) => (position <= 50
  ? minZoom + (1 - minZoom) * (position / 50)
  : 1 + (MAX_ZOOM - 1) * ((position - 50) / 50));
// Side gutter, and top + bottom padding, around the pages (learner.css .pdf-pages).
const pageGutter = (readerWidth) => (readerWidth < 600 ? 24 : 56);
const pagePadding = (readerWidth) => (readerWidth < 600 ? 44 : 62);

function ToolbarButton({ children, className = "", ...props }) {
  return <button type="button" className={`pdf-toolbar-button ${className}`} {...props}>{children}</button>;
}

// In full screen the rest of the reading page is hidden, so the page passes `fullscreenPanel`
// (the open reading question) to show beside the pages, and `fullscreenStatus` (time left).
export default function PdfReader({ url, title, onPageChange, fullscreenPanel = null, fullscreenStatus = "" }) {
  const scrollRef = useRef(null);
  const pagesRef = useRef(null);
  const builtPagesRef = useRef(null);
  const currentPageRef = useRef(1);
  const panRef = useRef(null);
  const [status, setStatus] = useState(url ? "loading" : "empty");
  const [error, setError] = useState("");
  const [pdfDocument, setPdfDocument] = useState(null);
  const [loadedPages, setLoadedPages] = useState(null);
  const [readerWidth, setReaderWidth] = useState(0);
  const [readerHeight, setReaderHeight] = useState(0);
  // null until the learner picks a zoom: then it's fit page (below), which follows the reader's size.
  const [chosenZoom, setZoom] = useState(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [isPanning, setIsPanning] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const shellRef = useRef(null);
  const canFullscreen = useSyncExternalStore(
    noSubscribe,
    () => Boolean(document.fullscreenEnabled || document.webkitFullscreenEnabled),
    () => false,
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const pageCount = pdfDocument?.numPages || 0;
  const pages = loadedPages?.pdfDocument === pdfDocument ? loadedPages.pages : null;
  const sidePanel = isFullscreen && fullscreenPanel ? fullscreenPanel : null;
  // Fit page: the zoom at which the tallest page fits the reader's height, so a whole page can
  // be seen (never more than fit width, 100%). It's where a PDF opens, and zoom out goes at least
  // that far.
  let fitPageZoom = 1;
  if (pages && readerWidth && readerHeight) {
    const availableWidth = Math.max(readerWidth - pageGutter(readerWidth), 280);
    const tallest = Math.max(...pages.map((page) => {
      const viewport = page.getViewport({ scale: 1 });
      return viewport.height / viewport.width;
    }));
    const fitPage = Math.floor(((readerHeight - pagePadding(readerWidth)) / (availableWidth * tallest)) * 100) / 100;
    fitPageZoom = Math.max(LOWEST_ZOOM, Math.min(1, fitPage));
  }
  const zoom = chosenZoom ?? fitPageZoom;
  const minZoom = Math.min(MIN_ZOOM, fitPageZoom);
  // The % button switches between fit width and fit page. Fit page lines up the top of the page
  // being read with the top of the reader, so that page is the one shown whole.
  const toFitPage = zoom === 1 && fitPageZoom < 1;
  function toggleFit() {
    if (!toFitPage) {
      setZoom(1);
      return;
    }
    const reader = scrollRef.current;
    if (reader) anchorRef.current = { page: String(currentPageRef.current), x: 0.5, y: 0, fx: reader.clientWidth / 2, fy: pagePadding(readerWidth) / 2 };
    setZoom(null);
  }

  // Fullscreen uses the browser's own API (Esc also exits). It's for laptops and tablets:
  // phones hide the whole toolbar, since the reader already fills the screen there.
  useEffect(() => {
    function syncFullscreen() {
      const element = document.fullscreenElement || document.webkitFullscreenElement;
      setIsFullscreen(Boolean(element) && element === shellRef.current);
    }
    document.addEventListener("fullscreenchange", syncFullscreen);
    document.addEventListener("webkitfullscreenchange", syncFullscreen);
    return () => {
      document.removeEventListener("fullscreenchange", syncFullscreen);
      document.removeEventListener("webkitfullscreenchange", syncFullscreen);
    };
  }, []);

  function toggleFullscreen() {
    const shell = shellRef.current;
    if (!shell) return;
    if (isFullscreen) {
      (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
    } else {
      const request = shell.requestFullscreen || shell.webkitRequestFullscreen;
      Promise.resolve(request?.call(shell)).catch(() => {});
    }
  }

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    let loadingTask;

    async function loadPdf() {
      setStatus("loading");
      setError("");
      try {
        const { getDocument } = await loadPdfjs();
        if (cancelled) return;
        loadingTask = getDocument({ url });
        const loadedDocument = await loadingTask.promise;
        if (!cancelled) setPdfDocument(loadedDocument);
      } catch (cause) {
        if (!cancelled) {
          setError(cause.message || "The PDF could not be loaded.");
          setStatus("error");
        }
      }
    }

    loadPdf();
    return () => {
      cancelled = true;
      setPdfDocument(null);
      loadingTask?.destroy();
    };
  }, [url, reloadKey]);

  // Every page's size is needed up front so the placeholders hold the full scroll height.
  useEffect(() => {
    if (!pdfDocument) return;
    let cancelled = false;
    const numbers = Array.from({ length: pdfDocument.numPages }, (_, index) => index + 1);
    Promise.all(numbers.map((number) => pdfDocument.getPage(number))).then(
      (list) => { if (!cancelled) setLoadedPages({ pdfDocument, pages: list }); },
      (cause) => {
        if (cancelled) return;
        setError(cause.message || "The PDF could not be loaded.");
        setStatus("error");
      },
    );
    return () => { cancelled = true; };
  }, [pdfDocument]);

  // Pages fit the reader's width, so they're re-fitted when it changes (window resize, phone
  // rotation, full screen, the question panel). The height only sets how far zoom out goes:
  // the reader's height, or the screen's when the reader is taller (a phone held sideways),
  // less any bar pinned over the bottom of the screen (the reading page's `data-covers-pdf`).
  useEffect(() => {
    const reader = scrollRef.current;
    if (!reader) return;
    function measure() {
      let screenHeight = window.innerHeight;
      const fullscreen = document.fullscreenElement || document.webkitFullscreenElement;
      for (const bar of document.querySelectorAll("[data-covers-pdf]")) {
        if ((fullscreen && !fullscreen.contains(bar)) || !bar.offsetHeight) continue;
        const style = getComputedStyle(bar);
        if (style.position === "sticky" || style.position === "fixed") screenHeight -= bar.offsetHeight + (parseFloat(style.bottom) || 0);
      }
      // Rounded down: with display scaling the width can be fractional, and rounding up made the
      // pages a fraction of a pixel too wide, which showed a horizontal scrollbar.
      setReaderWidth(Math.floor(reader.getBoundingClientRect().width) - (reader.offsetWidth - reader.clientWidth));
      setReaderHeight(Math.round(Math.min(reader.clientHeight, screenHeight)));
    }
    const observer = new ResizeObserver(measure);
    observer.observe(reader);
    // The page grows when the bar appears.
    observer.observe(document.body);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [url]);

  // Zooming keeps the spot being looked at in place. An anchor is a point on a page (as a
  // fraction of the page) and where it sits in the reader's view; after the pages change size
  // the reader scrolls so the same point is back in the same place. `focus` is in pixels from
  // the reader's top-left corner (the pinch point), or the middle of the reader when left out.
  const anchorRef = useRef(null);

  function captureAnchor(focus) {
    const reader = scrollRef.current;
    const pages = pagesRef.current?.children;
    if (!reader || !pages?.length) return null;
    const box = reader.getBoundingClientRect();
    const fx = focus ? focus.x : reader.clientWidth / 2;
    const fy = focus ? focus.y : reader.clientHeight / 2;
    const pointY = box.top + fy;
    let page = pages[0];
    let gap = Infinity;
    for (const element of pages) {
      const rect = element.getBoundingClientRect();
      const distance = pointY < rect.top ? rect.top - pointY : pointY > rect.bottom ? pointY - rect.bottom : 0;
      if (distance < gap) { page = element; gap = distance; }
      if (distance === 0) break;
    }
    const rect = page.getBoundingClientRect();
    return { page: page.dataset.page, x: (box.left + fx - rect.left) / rect.width, y: (pointY - rect.top) / rect.height, fx, fy };
  }

  function applyAnchor(anchor) {
    const reader = scrollRef.current;
    const page = pagesRef.current?.querySelector(`[data-page="${anchor.page}"]`);
    if (!reader || !page) return;
    const box = reader.getBoundingClientRect();
    const rect = page.getBoundingClientRect();
    reader.scrollLeft += rect.left - box.left + anchor.x * rect.width - anchor.fx;
    reader.scrollTop += rect.top - box.top + anchor.y * rect.height - anchor.fy;
  }

  // Lays out and draws the pages. The first time, empty placeholders of the right size go in.
  // When the zoom or the reader's width changes, the pages already there are resized in place
  // (their old drawing stretched for a moment) and the view is put back on the same spot, so the
  // scroll position never jumps back to page 1. Only pages within about a screen of the view
  // are drawn; pages further away are emptied to save memory and drawn again on the way back.
  const captureAnchorEvent = useEffectEvent(captureAnchor);
  const fitPageModeEvent = useEffectEvent(() => chosenZoom === null);
  const applyAnchorEvent = useEffectEvent(applyAnchor);
  const selectPageEvent = useEffectEvent((pageNumber) => selectPage(pageNumber));
  const renderFailed = useEffectEvent((cause) => {
    setError(cause.message || "The PDF could not be rendered.");
    setStatus("error");
  });
  useEffect(() => {
    const pageContainer = pagesRef.current;
    const reader = scrollRef.current;
    if (!pages || !readerWidth || !pageContainer || !reader) return;

    const rebuilding = builtPagesRef.current !== pages;
    // At fit page (no zoom picked), a resize keeps the page being read whole: its top lines up
    // with the top of the reader. Otherwise the spot in the middle stays put.
    const anchor = rebuilding ? null : (anchorRef.current || (fitPageModeEvent()
      ? { page: String(currentPageRef.current), x: 0.5, y: 0, fx: reader.clientWidth / 2, fy: pagePadding(readerWidth) / 2 }
      : captureAnchorEvent()));
    anchorRef.current = null;
    if (rebuilding) {
      pageContainer.replaceChildren();
      builtPagesRef.current = pages;
    }
    const availableWidth = Math.max(readerWidth - pageGutter(readerWidth), 280);
    const viewports = pages.map((page) => page.getViewport({ scale: (availableWidth / page.getViewport({ scale: 1 }).width) * zoom }));

    // Size every page first: new blank placeholders, or the existing pages stretched.
    pageContainer.style.transform = "";
    const elements = viewports.map((viewport, index) => {
      let pageElement = pageContainer.children[index];
      if (!pageElement) {
        pageElement = document.createElement("section");
        pageElement.dataset.page = index + 1;
        pageElement.className = "pdf-page";
        pageElement.setAttribute("aria-label", `Page ${index + 1} of ${pages.length}`);
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 0;
        const pageLabel = document.createElement("span");
        pageLabel.className = "pdf-page-label";
        pageLabel.textContent = `${index + 1}`;
        pageElement.append(canvas, pageLabel);
        pageContainer.append(pageElement);
      }
      const canvas = pageElement.querySelector("canvas");
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      return pageElement;
    });
    if (anchor) applyAnchorEvent(anchor);
    setStatus("ready");

    // Pages drawn at this size, and drawings in progress. A finished drawing replaces the old
    // canvas, so a page isn't blank while it's redrawn.
    const drawn = new Set();
    const tasks = new Map();
    let stopped = false;

    function draw(number) {
      if (drawn.has(number) || tasks.has(number)) return;
      const page = pages[number - 1];
      const viewport = viewports[number - 1];
      const outputScale = Math.min(window.devicePixelRatio || 1, 2, MAX_CANVAS_SIDE / Math.max(viewport.width, viewport.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width * outputScale);
      canvas.height = Math.floor(viewport.height * outputScale);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      const task = page.render({ canvasContext: canvas.getContext("2d"), viewport, transform: outputScale === 1 ? null : [outputScale, 0, 0, outputScale, 0, 0] });
      tasks.set(number, task);
      task.promise.then(
        () => {
          if (stopped || tasks.get(number) !== task) {
            canvas.width = canvas.height = 0;
            return;
          }
          tasks.delete(number);
          drawn.add(number);
          const old = elements[number - 1].querySelector("canvas");
          old.replaceWith(canvas);
          old.width = old.height = 0;
        },
        (cause) => {
          canvas.width = canvas.height = 0;
          if (tasks.get(number) === task) tasks.delete(number);
          if (stopped || cause?.name === "RenderingCancelledException") return;
          renderFailed(cause);
        },
      );
    }

    function release(number) {
      tasks.get(number)?.cancel();
      tasks.delete(number);
      drawn.delete(number);
      const canvas = elements[number - 1].querySelector("canvas");
      if (canvas.width || canvas.height) canvas.width = canvas.height = 0;
      // Waits for a cancelled drawing to stop before freeing the page's data.
      pages[number - 1].cleanup();
    }

    // Draws pages within a screen of the view, nearest the page being read first.
    const near = new Set();
    const renderObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const number = Number(entry.target.dataset.page);
        if (entry.isIntersecting) {
          near.add(number);
        } else {
          near.delete(number);
          release(number);
        }
      }
      const first = currentPageRef.current;
      [...near]
        .sort((a, b) => Math.abs(a - first) - Math.abs(b - first) || a - b)
        .forEach(draw);
    }, { root: reader, rootMargin: "100% 100%" });

    // The page being read is the one taking up most of the view. When several fit whole, the
    // middle one counts, as the old midpoint check did.
    const visible = new Map();
    const pageObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const number = Number(entry.target.dataset.page);
        if (entry.isIntersecting) visible.set(number, entry.intersectionRect.height);
        else visible.delete(number);
      }
      if (!visible.size) return;
      const most = Math.max(...visible.values());
      const leading = [...visible.keys()].filter((number) => visible.get(number) >= most - 1).sort((a, b) => a - b);
      selectPageEvent(leading[Math.floor((leading.length - 1) / 2)]);
    }, { root: reader, threshold: TRACK_THRESHOLDS });

    for (const element of elements) {
      renderObserver.observe(element);
      pageObserver.observe(element);
    }

    return () => {
      stopped = true;
      renderObserver.disconnect();
      pageObserver.disconnect();
      for (const task of tasks.values()) task.cancel();
      tasks.clear();
    };
  }, [pages, zoom, readerWidth]);

  // Pinch to zoom: a trackpad pinch arrives as a wheel event with ctrlKey (Chrome, Edge, Firefox,
  // Safari), a touch screen pinch as two touches. While the gesture runs the pages are scaled with
  // CSS around the pinch point; when it settles the zoom is committed and the pages are resized
  // and re-drawn with that point kept where it was.
  const zoomRef = useRef(zoom);
  const minZoomRef = useRef(minZoom);
  const pinchRef = useRef({ target: null, timer: 0, touchStart: null, anchor: null });
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);
  useEffect(() => { minZoomRef.current = minZoom; }, [minZoom]);

  // The zoom shown on the slider and the % while a pinch or slider drag is under way.
  const [previewValue, setPreviewValue] = useState(null);
  const shownZoom = previewValue ?? zoom;

  // `clientX` / `clientY`: the pinch point on screen (the slider zooms around the reader's middle).
  function previewZoom(target, clientX, clientY) {
    const pinch = pinchRef.current;
    const pages = pagesRef.current;
    const reader = scrollRef.current;
    if (!pages || !reader || status !== "ready") return;
    if (pinch.target === null) {
      const box = reader.getBoundingClientRect();
      const pagesBox = pages.getBoundingClientRect();
      pinch.anchor = captureAnchor({ x: clientX - box.left, y: clientY - box.top });
      pages.style.transformOrigin = `${clientX - pagesBox.left}px ${clientY - pagesBox.top}px`;
    }
    pinch.target = clampZoom(target, minZoomRef.current);
    pages.style.transform = `scale(${pinch.target / zoomRef.current})`;
    setPreviewValue(pinch.target);
    window.clearTimeout(pinch.timer);
    pinch.timer = window.setTimeout(() => {
      const next = Math.round(pinch.target * 100) / 100;
      setPreviewValue(null);
      if (next === zoomRef.current) {
        if (pagesRef.current) pagesRef.current.style.transform = "";
      } else {
        // The CSS scale stays on until the pages are resized, so nothing flashes back.
        anchorRef.current = pinch.anchor;
        setZoom(next);
      }
      pinch.target = null;
      pinch.anchor = null;
    }, PINCH_SETTLE_MS);
  }
  const previewZoomEvent = useEffectEvent(previewZoom);

  function slideZoom(event) {
    const reader = scrollRef.current;
    if (!reader) return;
    const box = reader.getBoundingClientRect();
    previewZoom(sliderToZoom(Number(event.target.value), minZoom), box.left + reader.clientWidth / 2, box.top + reader.clientHeight / 2);
  }

  useEffect(() => {
    const reader = scrollRef.current;
    if (!reader) return;
    const pinch = pinchRef.current;
    const touchDistance = (touches) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

    function onWheel(event) {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const from = pinch.target ?? zoomRef.current;
      previewZoomEvent(from * Math.exp(-event.deltaY * 0.01), event.clientX, event.clientY);
    }
    function onTouchStart(event) {
      if (event.touches.length !== 2) return;
      pinch.touchStart = { distance: touchDistance(event.touches), zoom: pinch.target ?? zoomRef.current };
    }
    function onTouchMove(event) {
      if (event.touches.length !== 2 || !pinch.touchStart) return;
      event.preventDefault();
      const [first, second] = event.touches;
      previewZoomEvent(pinch.touchStart.zoom * (touchDistance(event.touches) / pinch.touchStart.distance), (first.clientX + second.clientX) / 2, (first.clientY + second.clientY) / 2);
    }
    function onTouchEnd(event) {
      if (event.touches.length < 2) pinch.touchStart = null;
    }

    reader.addEventListener("wheel", onWheel, { passive: false });
    reader.addEventListener("touchstart", onTouchStart, { passive: true });
    reader.addEventListener("touchmove", onTouchMove, { passive: false });
    reader.addEventListener("touchend", onTouchEnd);
    reader.addEventListener("touchcancel", onTouchEnd);
    return () => {
      window.clearTimeout(pinch.timer);
      reader.removeEventListener("wheel", onWheel);
      reader.removeEventListener("touchstart", onTouchStart);
      reader.removeEventListener("touchmove", onTouchMove);
      reader.removeEventListener("touchend", onTouchEnd);
      reader.removeEventListener("touchcancel", onTouchEnd);
    };
  }, []);

  function selectPage(pageNumber) {
    if (pageNumber === currentPageRef.current) return;
    currentPageRef.current = pageNumber;
    setCurrentPage(pageNumber);
    onPageChange(pageNumber);
  }

  function scrollToPage(pageNumber, behavior = "smooth") {
    const reader = scrollRef.current;
    const page = pagesRef.current?.querySelector(`[data-page="${pageNumber}"]`);
    if (!reader || !page) return;
    // Measured inside the reader (offsetTop counts from the web page, which overshot by everything above it).
    const top = reader.scrollTop + page.getBoundingClientRect().top - reader.getBoundingClientRect().top - pagePadding(readerWidth) / 2;
    reader.scrollTo({ top: Math.max(top, 0), behavior });
    selectPage(pageNumber);
  }

  function startPan(event) {
    const reader = scrollRef.current;
    if (zoom <= 1 || status !== "ready" || !reader || !event.target.closest("[data-page]")) return;
    panRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      scrollLeft: reader.scrollLeft,
      scrollTop: reader.scrollTop,
    };
    reader.setPointerCapture(event.pointerId);
    setIsPanning(true);
  }

  function panDocument(event) {
    const reader = scrollRef.current;
    const pan = panRef.current;
    if (!reader || !pan || pan.pointerId !== event.pointerId) return;
    event.preventDefault();
    reader.scrollLeft = pan.scrollLeft - (event.clientX - pan.x);
    reader.scrollTop = pan.scrollTop - (event.clientY - pan.y);
  }

  function stopPan(event) {
    const reader = scrollRef.current;
    if (!panRef.current || panRef.current.pointerId !== event.pointerId) return;
    if (reader?.hasPointerCapture(event.pointerId)) reader.releasePointerCapture(event.pointerId);
    panRef.current = null;
    setIsPanning(false);
  }

  if (!url) {
    return (
      <div className="pdf-empty-state">
        <div className="pdf-state-icon" aria-hidden="true">▤</div>
        <strong>No course material yet</strong>
        <span>Check back later.</span>
      </div>
    );
  }

  return (
    <div ref={shellRef} className={`pdf-viewer-shell${isFullscreen ? " is-fullscreen" : ""}`}>
      <div className="pdf-toolbar">
        <div className="pdf-document-meta">
          <div className="pdf-document-icon" aria-hidden="true">PDF</div>
          <div className="pdf-document-copy">
            <strong title={title}>{title}</strong>
            <span>
              {pageCount ? `${pageCount} page${pageCount === 1 ? "" : "s"}` : "Preparing document…"}
              {isFullscreen && fullscreenStatus && <b className="pdf-fullscreen-status"> · {fullscreenStatus}</b>}
            </span>
          </div>
        </div>

        <div className="pdf-toolbar-actions" aria-label="PDF controls">
          <div className="pdf-control-group" aria-label="Page navigation">
            <ToolbarButton aria-label="Previous page" title="Previous page" disabled={status !== "ready" || currentPage <= 1} onClick={() => scrollToPage(currentPage - 1)}><Arrow direction="left" chevron /></ToolbarButton>
            <span className="pdf-page-counter" aria-live="polite"><b>{currentPage}</b><span>/</span>{pageCount || "—"}</span>
            <ToolbarButton aria-label="Next page" title="Next page" disabled={status !== "ready" || currentPage >= pageCount} onClick={() => scrollToPage(currentPage + 1)}><Arrow chevron /></ToolbarButton>
          </div>
          <div className="pdf-toolbar-divider" />
          <div className="pdf-control-group" aria-label="Zoom controls">
            <ToolbarButton aria-label="Zoom out" title="Zoom out (or pinch)" disabled={status !== "ready" || zoom <= minZoom} onClick={() => setZoom(stepZoom(zoom, -1, minZoom))}>−</ToolbarButton>
            <input
              type="range"
              className="pdf-zoom-slider"
              min="0"
              max="100"
              step="0.5"
              aria-label="Zoom"
              aria-valuetext={`${Math.round(shownZoom * 100)}%`}
              title="Zoom"
              disabled={status !== "ready"}
              value={zoomToSlider(clampZoom(shownZoom, minZoom), minZoom)}
              onChange={slideZoom}
            />
            <ToolbarButton aria-label="Zoom in" title="Zoom in (or pinch)" disabled={status !== "ready" || zoom >= MAX_ZOOM} onClick={() => setZoom(stepZoom(zoom, 1, minZoom))}>+</ToolbarButton>
            <ToolbarButton className="pdf-zoom-value" aria-label={toFitPage ? "Fit page" : "Fit width"} title={toFitPage ? "Fit page" : "Fit width"} disabled={status !== "ready" || (zoom === 1 && !toFitPage)} onClick={toggleFit}>{Math.round(shownZoom * 100)}%</ToolbarButton>
          </div>
          {canFullscreen && (
            <button type="button" className="pdf-open-link pdf-fullscreen-button" onClick={toggleFullscreen} aria-pressed={isFullscreen} title={isFullscreen ? "Exit full screen (Esc)" : "View full screen"}>
              {isFullscreen ? "Exit full screen" : "Full screen"} <span aria-hidden="true">{isFullscreen ? "⤡" : "⤢"}</span>
            </button>
          )}
          <a className="pdf-open-link" href={url} target="_blank" rel="noreferrer" title="Open the original PDF in a new tab">Open PDF <span aria-hidden="true">↗</span></a>
        </div>
      </div>

      <div className="pdf-progress-track" aria-hidden="true"><span style={{ width: pageCount ? `${(currentPage / pageCount) * 100}%` : "0%" }} /></div>

      <div className="pdf-stage">
      <div
        ref={scrollRef}
        className={`pdf-scroll-region ${zoom > 1 ? "is-pannable" : ""} ${isPanning ? "is-panning" : ""}`}
        onPointerDown={startPan}
        onPointerMove={panDocument}
        onPointerUp={stopPan}
        onPointerCancel={stopPan}
        aria-label={`${title} PDF reader`}
      >
        {status === "loading" && (
          <div className="pdf-loading-skeleton" aria-busy="true" aria-label="Loading PDF">
            <div className="pdf-loading-copy"><span className="pdf-loading-spinner" /><span>Preparing your document…</span></div>
            <Skeleton className="pdf-loading-page" />
            <span className="tp-sr-only" role="status">Loading PDF…</span>
          </div>
        )}
        {status === "error" && (
          <div className="pdf-error-state" role="alert">
            <div className="pdf-state-icon" aria-hidden="true">!</div>
            <strong>We couldn’t display this PDF</strong>
            <span>{error}</span>
            <button type="button" className="pdf-retry-button" onClick={() => setReloadKey((value) => value + 1)}>Try again</button>
          </div>
        )}
        <div ref={pagesRef} className={status === "ready" ? "pdf-pages is-ready" : "pdf-pages"} />
      </div>
      {/* Phones only (learner.css): the toolbar is hidden there (pinch zooms, scrolling turns
          pages, and full screen / Open PDF would leave the reading questions behind), so the
          page count floats over the pages instead. */}
      {status === "ready" && <span className="pdf-page-pill" aria-hidden="true">{currentPage} / {pageCount}</span>}
      {sidePanel && <div className="pdf-fullscreen-panel">{sidePanel}</div>}
      </div>
    </div>
  );
}
