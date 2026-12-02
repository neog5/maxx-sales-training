"use client";

import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import Skeleton from "@/components/Skeleton";
import { loadPdfjs } from "@/components/pdfjs";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.25;
// Pinch zoom previews instantly with a CSS scale, then re-draws the pages sharply once the
// fingers stop for this long.
const PINCH_SETTLE_MS = 220;
// Keep each page canvas within what browsers draw reliably (and within memory) at high zoom.
const MAX_CANVAS_SIDE = 4096;
const noSubscribe = () => () => {};
const clampZoom = (value) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
// The + and − buttons move between 25% steps, so after a pinch they land back on round numbers.
const stepZoom = (zoom, direction) => clampZoom(direction > 0
  ? (Math.floor(zoom / ZOOM_STEP + 1e-6) + 1) * ZOOM_STEP
  : (Math.ceil(zoom / ZOOM_STEP - 1e-6) - 1) * ZOOM_STEP);

function ToolbarButton({ children, className = "", ...props }) {
  return <button type="button" className={`pdf-toolbar-button ${className}`} {...props}>{children}</button>;
}

// In full screen the rest of the reading page is hidden, so the page passes `fullscreenPanel`
// (the open reading question) to show beside the pages, and `fullscreenStatus` (time left).
export default function PdfReader({ url, title, onPageChange, fullscreenPanel = null, fullscreenStatus = "" }) {
  const scrollRef = useRef(null);
  const pagesRef = useRef(null);
  const renderRunRef = useRef(0);
  const currentPageRef = useRef(1);
  const panRef = useRef(null);
  const [status, setStatus] = useState(url ? "loading" : "empty");
  const [error, setError] = useState("");
  const [pdfDocument, setPdfDocument] = useState(null);
  const [zoom, setZoom] = useState(1);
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
  const sidePanel = isFullscreen && fullscreenPanel ? fullscreenPanel : null;
  const hasSidePanel = Boolean(sidePanel);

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
      renderRunRef.current += 1;
      setPdfDocument(null);
      loadingTask?.destroy();
    };
  }, [url, reloadKey]);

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

  // Draws the pages. The first time, empty placeholders of the right size go in, then each page
  // is drawn. When the zoom or the reader's width changes, the pages already there are resized
  // in place (their old drawing stretched for a moment), the view is put back on the same spot,
  // and the pages are re-drawn sharply, starting with the one being read and working outwards.
  // Nothing is emptied, so the scroll position (and the page count) never jumps back to page 1.
  const captureAnchorEvent = useEffectEvent(captureAnchor);
  const applyAnchorEvent = useEffectEvent(applyAnchor);
  useEffect(() => {
    if (!pdfDocument) return;
    const run = ++renderRunRef.current;

    async function renderPdf() {
      const pageContainer = pagesRef.current;
      const reader = scrollRef.current;
      if (!pageContainer || !reader) return;
      const resizing = pageContainer.children.length === pdfDocument.numPages;
      const anchor = resizing ? (anchorRef.current || captureAnchorEvent()) : null;
      anchorRef.current = null;
      if (!resizing) {
        setStatus("loading");
        setError("");
        pageContainer.replaceChildren();
      }
      const gutter = reader.clientWidth < 600 ? 24 : 56;
      const availableWidth = Math.max(reader.clientWidth - gutter, 280);

      try {
        const layout = [];
        for (let number = 1; number <= pdfDocument.numPages; number += 1) {
          const page = await pdfDocument.getPage(number);
          if (renderRunRef.current !== run) return;
          const baseViewport = page.getViewport({ scale: 1 });
          layout.push({ page, viewport: page.getViewport({ scale: (availableWidth / baseViewport.width) * zoom }) });
        }

        // Size every page first: new blank placeholders, or the existing pages stretched.
        pageContainer.style.transform = "";
        layout.forEach(({ viewport }, index) => {
          let pageElement = pageContainer.children[index];
          if (!pageElement) {
            pageElement = document.createElement("section");
            pageElement.dataset.page = index + 1;
            pageElement.className = "pdf-page";
            pageElement.setAttribute("aria-label", `Page ${index + 1} of ${pdfDocument.numPages}`);
            const pageLabel = document.createElement("span");
            pageLabel.className = "pdf-page-label";
            pageLabel.textContent = `${index + 1}`;
            pageElement.append(document.createElement("canvas"), pageLabel);
            pageContainer.append(pageElement);
          }
          const canvas = pageElement.querySelector("canvas");
          canvas.style.width = `${Math.floor(viewport.width)}px`;
          canvas.style.height = `${Math.floor(viewport.height)}px`;
        });
        if (anchor) applyAnchorEvent(anchor);
        setStatus("ready");

        // Then draw them sharply, nearest the page being read first. Each finished drawing
        // replaces the old one, so a page is never blank while it's redrawn.
        const first = Math.min(Math.max(Number(anchor?.page) || currentPageRef.current, 1), layout.length);
        const order = layout.map((_, index) => index + 1).sort((a, b) => Math.abs(a - first) - Math.abs(b - first) || a - b);
        for (const number of order) {
          const { page, viewport } = layout[number - 1];
          const outputScale = Math.min(window.devicePixelRatio || 1, 2, MAX_CANVAS_SIDE / Math.max(viewport.width, viewport.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width * outputScale);
          canvas.height = Math.floor(viewport.height * outputScale);
          canvas.style.width = `${Math.floor(viewport.width)}px`;
          canvas.style.height = `${Math.floor(viewport.height)}px`;
          await page.render({ canvasContext: canvas.getContext("2d"), viewport, transform: outputScale === 1 ? null : [outputScale, 0, 0, outputScale, 0, 0] }).promise;
          if (renderRunRef.current !== run) return;
          pageContainer.children[number - 1]?.querySelector("canvas")?.replaceWith(canvas);
        }
      } catch (cause) {
        if (renderRunRef.current === run) {
          setError(cause.message || "The PDF could not be rendered.");
          setStatus("error");
        }
      }
    }

    renderPdf();
    return () => {
      if (renderRunRef.current === run) renderRunRef.current += 1;
    };
    // Full screen and the question panel change the reader's width, so pages are re-rendered to fit.
  }, [pdfDocument, zoom, isFullscreen, hasSidePanel]);

  // Pinch to zoom: a trackpad pinch arrives as a wheel event with ctrlKey (Chrome, Edge, Firefox,
  // Safari), a touch screen pinch as two touches. While the gesture runs the pages are scaled with
  // CSS around the pinch point; when it settles the zoom is committed and the pages are resized
  // and re-drawn with that point kept where it was.
  const zoomRef = useRef(zoom);
  const pinchRef = useRef({ target: null, timer: 0, touchStart: null, anchor: null });
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);

  // `clientX` / `clientY`: the pinch point on screen.
  const previewZoom = useEffectEvent((target, clientX, clientY) => {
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
    pinch.target = clampZoom(target);
    pages.style.transform = `scale(${pinch.target / zoomRef.current})`;
    window.clearTimeout(pinch.timer);
    pinch.timer = window.setTimeout(() => {
      const next = Math.round(pinch.target * 100) / 100;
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
  });

  useEffect(() => {
    const reader = scrollRef.current;
    if (!reader) return;
    const pinch = pinchRef.current;
    const touchDistance = (touches) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

    function onWheel(event) {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const from = pinch.target ?? zoomRef.current;
      previewZoom(from * Math.exp(-event.deltaY * 0.01), event.clientX, event.clientY);
    }
    function onTouchStart(event) {
      if (event.touches.length !== 2) return;
      pinch.touchStart = { distance: touchDistance(event.touches), zoom: pinch.target ?? zoomRef.current };
    }
    function onTouchMove(event) {
      if (event.touches.length !== 2 || !pinch.touchStart) return;
      event.preventDefault();
      const [first, second] = event.touches;
      previewZoom(pinch.touchStart.zoom * (touchDistance(event.touches) / pinch.touchStart.distance), (first.clientX + second.clientX) / 2, (first.clientY + second.clientY) / 2);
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

  function trackPage() {
    const reader = scrollRef.current;
    const pages = pagesRef.current?.children;
    if (!reader || !pages?.length) return;
    const readerMidpoint = reader.scrollTop + reader.clientHeight / 2;
    let closest = pages[0];
    let distance = Infinity;
    Array.from(pages).forEach((page) => {
      const midpoint = page.offsetTop + page.offsetHeight / 2;
      const nextDistance = Math.abs(midpoint - readerMidpoint);
      if (nextDistance < distance) {
        closest = page;
        distance = nextDistance;
      }
    });
    selectPage(Number(closest.dataset.page));
  }

  function scrollToPage(pageNumber, behavior = "smooth") {
    const reader = scrollRef.current;
    const page = pagesRef.current?.querySelector(`[data-page="${pageNumber}"]`);
    if (!reader || !page) return;
    reader.scrollTo({ top: Math.max(page.offsetTop - 20, 0), behavior });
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
            <ToolbarButton aria-label="Previous page" title="Previous page" disabled={status !== "ready" || currentPage <= 1} onClick={() => scrollToPage(currentPage - 1)}>‹</ToolbarButton>
            <span className="pdf-page-counter" aria-live="polite"><b>{currentPage}</b><span>/</span>{pageCount || "—"}</span>
            <ToolbarButton aria-label="Next page" title="Next page" disabled={status !== "ready" || currentPage >= pageCount} onClick={() => scrollToPage(currentPage + 1)}>›</ToolbarButton>
          </div>
          <div className="pdf-toolbar-divider" />
          <div className="pdf-control-group" aria-label="Zoom controls">
            <ToolbarButton aria-label="Zoom out" title="Zoom out (or pinch)" disabled={status !== "ready" || zoom <= MIN_ZOOM} onClick={() => setZoom((value) => stepZoom(value, -1))}>−</ToolbarButton>
            <ToolbarButton className="pdf-zoom-value" aria-label="Fit page to width" title="Fit to width" disabled={status !== "ready" || zoom === 1} onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</ToolbarButton>
            <ToolbarButton aria-label="Zoom in" title="Zoom in (or pinch)" disabled={status !== "ready" || zoom >= MAX_ZOOM} onClick={() => setZoom((value) => stepZoom(value, 1))}>+</ToolbarButton>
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
        onScroll={trackPage}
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
