"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { ChevronLeft, ChevronRight, FileText, Loader2 } from "lucide-react";

import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { loadPdfDocument, type PdfDocumentHandle, type RenderedPdfPage } from "@/lib/pdf/pdf-renderer";
import type { MediaFile } from "@/types";

export interface LinkedInPdfCarouselAccount {
  displayName: string;
  profilePicture?: string | null;
}

export interface LinkedInPdfCarouselPreviewProps {
  account: LinkedInPdfCarouselAccount;
  message: string;
  document: MediaFile;
  documentTitle?: string;
}

function getDocumentDisplayTitle(document: MediaFile, overrideTitle?: string): string {
  const explicit = document.title?.trim() || overrideTitle?.trim();
  if (explicit) return explicit;
  const stripped = document.filename.replace(/\.pdf$/i, "").trim();
  return stripped || document.filename;
}

function getAvatarFallback(displayName: string): string {
  return displayName.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() || "S";
}

export function LinkedInPdfCarouselPreview({
  account,
  message,
  document,
  documentTitle,
}: LinkedInPdfCarouselPreviewProps) {
  const { copy, locale } = useUiCopy();
  const [numPages, setNumPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pages, setPages] = useState<Record<number, RenderedPdfPage>>({});
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<boolean>(false);

  const docRef = useRef<PdfDocumentHandle | null>(null);
  const renderingRef = useRef<Set<number>>(new Set());
  const pointerStartX = useRef<number | null>(null);

  const displayTitle = getDocumentDisplayTitle(document, documentTitle);
  const activeSlide = pages[currentPage];
  const firstSlide = pages[1];
  const slideAspect =
    activeSlide && activeSlide.width > 0 && activeSlide.height > 0
      ? Math.max(0.65, Math.min(1.91, activeSlide.width / activeSlide.height))
      : firstSlide && firstSlide.width > 0 && firstSlide.height > 0
        ? Math.max(0.65, Math.min(1.91, firstSlide.width / firstSlide.height))
        : 0.8;

  const ensurePageRendered = useCallback(async (pageNumber: number) => {
    const handle = docRef.current;
    if (!handle || pageNumber < 1 || pageNumber > handle.numPages) return;
    if (renderingRef.current.has(pageNumber)) return;

    renderingRef.current.add(pageNumber);
    try {
      const rendered = await handle.renderPage(pageNumber, 900);
      if (docRef.current === handle) {
        setPages((prev) => (prev[pageNumber] ? prev : { ...prev, [pageNumber]: rendered }));
      }
    } catch {
      // Ignore individual page failures if the document was destroyed or aborted.
    } finally {
      renderingRef.current.delete(pageNumber);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    setLoading(true);
    setError(false);
    setNumPages(0);
    setCurrentPage(1);
    setPages({});
    renderingRef.current.clear();

    const previousDoc = docRef.current;
    docRef.current = null;
    if (previousDoc) {
      void previousDoc.destroy().catch(() => {});
    }

    void (async () => {
      try {
        const handle = await loadPdfDocument(document.url, controller.signal);
        if (cancelled) {
          await handle.destroy().catch(() => {});
          return;
        }
        docRef.current = handle;
        setNumPages(handle.numPages);
        if (handle.numPages >= 1) {
          const first = await handle.renderPage(1, 900);
          if (!cancelled && docRef.current === handle) {
            setPages({ 1: first });
          }
        }
        if (!cancelled) {
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setError(true);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      const handle = docRef.current;
      docRef.current = null;
      renderingRef.current.clear();
      if (handle) {
        void handle.destroy().catch(() => {});
      }
    };
  }, [document.url]);

  useEffect(() => {
    if (numPages < 1) return;
    const targets = [currentPage, currentPage + 1, currentPage - 1].filter(
      (page) => page >= 1 && page <= numPages && !pages[page],
    );
    for (const page of targets) {
      void ensurePageRendered(page);
    }
  }, [currentPage, numPages, pages, ensurePageRendered]);

  const goToPage = useCallback(
    (next: number) => {
      if (numPages < 1) return;
      setCurrentPage(Math.max(1, Math.min(numPages, next)));
    },
    [numPages],
  );

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (numPages <= 1) return;
    switch (event.key) {
      case "ArrowRight": {
        event.preventDefault();
        goToPage(currentPage + 1);
        break;
      }
      case "ArrowLeft": {
        event.preventDefault();
        goToPage(currentPage - 1);
        break;
      }
      case "Home": {
        event.preventDefault();
        goToPage(1);
        break;
      }
      case "End": {
        event.preventDefault();
        goToPage(numPages);
        break;
      }
    }
  };

  const handlePointerDown = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    pointerStartX.current = event.clientX;
  };

  const handlePointerUp = (event: React.PointerEvent) => {
    if (pointerStartX.current === null) return;
    const deltaX = event.clientX - pointerStartX.current;
    pointerStartX.current = null;
    if (Math.abs(deltaX) < 32) return;
    if (deltaX < 0) goToPage(currentPage + 1);
    else goToPage(currentPage - 1);
  };

  const progressPercent = numPages > 0 ? (currentPage / numPages) * 100 : 0;

  return (
    <div
      className="w-full overflow-hidden text-[#fafafa] bg-[#111827]"
      style={{ fontFamily: "Arial, Helvetica, sans-serif", padding: "12px 0" }}
      data-testid="linkedin-pdf-carousel-preview">
      {/* LinkedIn post header */}
      <div className="flex items-start gap-2.5 px-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-full border border-white/15 bg-[#525252] text-xs font-bold text-white">
          {account.profilePicture ? (
            <img src={account.profilePicture} alt="" className="h-full w-full object-cover" />
          ) : (
            getAvatarFallback(account.displayName)
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold">
            {account.displayName} <span className="font-normal text-[#a3a3a3]">• {copy("3rd+")}</span>
          </p>
          <p className="text-[11px] text-[#a3a3a3]">{copy("1m")} •</p>
        </div>
        <span className="self-start text-[11px] font-semibold text-[#71b7fb]">{copy("Follow")}</span>
      </div>

      {/* LinkedIn post commentary */}
      <p dir="auto" className="whitespace-pre-wrap break-words px-3 pb-3 pt-2 text-[13px] leading-[18px]">
        {message || <span className="text-[#a3a3a3]">{copy("Your post will appear here...")}</span>}
      </p>

      {/* LinkedIn Document Carousel Container */}
      <section
        aria-label={copy("LinkedIn PDF carousel preview")}
        aria-roledescription={copy("carousel")}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        className="mx-0 border-y border-[#374151] bg-[#0f172a] focus-visible:outline-2 focus-visible:outline-[#3b82f6] focus-visible:outline-offset-[-2px]">
        {/* Carousel top title bar */}
        <div className="flex items-center justify-between gap-2 border-b border-[#374151] bg-[#1f2937] px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <FileText className="h-3.5 w-3.5 shrink-0 text-[#71b7fb]" aria-hidden="true" />
            <p className="truncate text-xs font-semibold text-[#f3f4f6]" data-testid="pdf-carousel-title">
              {displayTitle}
            </p>
          </div>
          {numPages > 0 ? (
            <span className="shrink-0 text-[11px] text-[#9ca3af]" data-testid="pdf-carousel-page-count">
              {numPages === 1 ? copy("1 page") : copy("{{count, number}} pages", { count: numPages })}
            </span>
          ) : (
            <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#d1d5db]">
              PDF
            </span>
          )}
        </div>

        {/* Slide stage */}
        <div
          className="relative flex w-full select-none items-center justify-center overflow-hidden bg-[#1e293b]"
          style={{ aspectRatio: String(slideAspect), maxHeight: "460px" }}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}>
          {loading ? (
            <div className="relative flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center">
              {document.thumbnailUrl ? (
                <img
                  src={document.thumbnailUrl}
                  alt={displayTitle}
                  className="absolute inset-0 h-full w-full object-contain opacity-30"
                />
              ) : null}
              <Loader2 className="relative h-6 w-6 animate-spin text-[#71b7fb]" />
              <span className="relative text-xs text-[#d1d5db]">{copy("Rendering PDF pages…")}</span>
            </div>
          ) : error || numPages === 0 ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center">
              {document.thumbnailUrl ? (
                <img src={document.thumbnailUrl} alt={displayTitle} className="max-h-full max-w-full object-contain" />
              ) : (
                <>
                  <FileText className="h-10 w-10 text-[#9ca3af]" />
                  <p className="text-xs font-medium text-[#e5e7eb]">{displayTitle}</p>
                  <p className="text-[11px] text-[#9ca3af]">{copy("Could not render PDF pages for preview.")}</p>
                </>
              )}
            </div>
          ) : activeSlide ? (
            <img
              src={activeSlide.dataUrl}
              alt={copy("Page {{page, number}} of {{total, number}}", { page: currentPage, total: numPages })}
              className="h-full w-full object-contain bg-white"
              draggable={false}
              data-testid="pdf-carousel-slide-image"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-[#71b7fb]" />
            </div>
          )}

          {/* Top-right page badge */}
          {numPages > 0 ? (
            <span
              className="pointer-events-none absolute right-2.5 top-2.5 rounded-full bg-black/75 px-2.5 py-0.5 text-[11px] font-semibold text-white"
              data-testid="pdf-carousel-counter">
              {new Intl.NumberFormat(locale).format(currentPage)} / {new Intl.NumberFormat(locale).format(numPages)}
            </span>
          ) : null}

          {/* Previous / Next slide controls */}
          {numPages > 1 ? (
            <>
              <button
                type="button"
                aria-label={copy("Previous page")}
                disabled={currentPage <= 1}
                onClick={() => goToPage(currentPage - 1)}
                data-testid="pdf-carousel-prev"
                className="absolute left-2.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full bg-black/75 text-white shadow transition hover:bg-black/90 disabled:pointer-events-none disabled:opacity-0">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label={copy("Next page")}
                disabled={currentPage >= numPages}
                onClick={() => goToPage(currentPage + 1)}
                data-testid="pdf-carousel-next"
                className="absolute right-2.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full bg-black/75 text-white shadow transition hover:bg-black/90 disabled:pointer-events-none disabled:opacity-0">
                <ChevronRight className="h-4 w-4" />
              </button>
            </>
          ) : null}
        </div>

        {/* Bottom progress bar & page controls */}
        {numPages > 0 ? (
          <div className="bg-[#1f2937] px-3 py-2">
            <div
              className="h-1 w-full overflow-hidden rounded-full bg-white/15"
              role="progressbar"
              aria-valuemin={1}
              aria-valuemax={numPages}
              aria-valuenow={currentPage}
              aria-label={copy("PDF carousel progress")}>
              <div
                className="h-full rounded-full bg-[#71b7fb] transition-all duration-200"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#9ca3af]">
              <span>{copy("Page {{page, number}} of {{total, number}}", { page: currentPage, total: numPages })}</span>
              {numPages > 1 ? (
                <div className="flex items-center gap-1" aria-hidden="true">
                  {Array.from({ length: Math.min(numPages, 7) }, (_, idx) => {
                    const start = Math.max(1, Math.min(currentPage - 3, numPages - 6));
                    const pageNum = numPages <= 7 ? idx + 1 : start + idx;
                    return (
                      <button
                        key={pageNum}
                        type="button"
                        tabIndex={-1}
                        onClick={() => goToPage(pageNum)}
                        className={`h-1.5 rounded-full transition-all ${
                          pageNum === currentPage ? "w-3 bg-[#71b7fb]" : "w-1.5 bg-white/30 hover:bg-white/50"
                        }`}
                      />
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        <span className="sr-only" aria-live="polite">
          {numPages > 0
            ? copy("Page {{page, number}} of {{total, number}}", { page: currentPage, total: numPages })
            : ""}
        </span>
      </section>
    </div>
  );
}
