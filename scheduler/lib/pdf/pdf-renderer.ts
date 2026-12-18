"use client";

/**
 * Browser-side PDF loading and page rendering via pdfjs-dist.
 *
 * Freshly uploaded PDFs are cached in memory by URL so the LinkedIn carousel
 * preview renders immediately without waiting on cross-origin fetches. Saved
 * PDFs fall back to the authenticated same-origin `/api/v1/media/pdf` proxy
 * when direct cross-origin fetches are blocked by bucket CORS.
 */

import type * as PdfJsModule from "pdfjs-dist";

export interface RenderedPdfPage {
  pageNumber: number;
  dataUrl: string;
  width: number;
  height: number;
}

export interface PdfDocumentHandle {
  numPages: number;
  renderPage: (pageNumber: number, maxWidth?: number) => Promise<RenderedPdfPage>;
  destroy: () => Promise<void>;
}

const MAX_CACHED_LOCAL_PDFS = 8;
const localPdfByteCache = new Map<string, Uint8Array>();

let pdfjsPromise: Promise<typeof PdfJsModule> | null = null;

async function getPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist").then((pdfjs) => {
      if (pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
        pdfjs.GlobalWorkerOptions.workerSrc = "/api/pdf-worker";
      }
      return pdfjs;
    });
  }
  return pdfjsPromise;
}

/** Cache uploaded PDF bytes by their resulting URL so previews render instantly. */
export async function cacheLocalPdfFile(url: string, file: File): Promise<void> {
  try {
    const buffer = await file.arrayBuffer();
    if (localPdfByteCache.size >= MAX_CACHED_LOCAL_PDFS) {
      const oldestKey = localPdfByteCache.keys().next().value;
      if (oldestKey) localPdfByteCache.delete(oldestKey);
    }
    localPdfByteCache.set(url, new Uint8Array(buffer));
  } catch {
    // Best-effort cache; preview falls back to network fetch.
  }
}

export function getCachedPdfBytes(url: string): Uint8Array | undefined {
  const bytes = localPdfByteCache.get(url);
  // Copy before handing off because PDF.js transfers the ArrayBuffer to its worker.
  return bytes ? new Uint8Array(bytes) : undefined;
}

async function fetchPdfBytes(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  const cached = getCachedPdfBytes(url);
  if (cached) return cached;

  const tryFetch = async (target: string): Promise<Uint8Array> => {
    const response = await fetch(target, { signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  };

  // Same-origin URLs (workspace files, relative paths) and blob URLs fetch directly.
  const isRelativeOrBlob = url.startsWith("/") || url.startsWith("blob:") || url.startsWith("data:");
  if (isRelativeOrBlob) {
    return tryFetch(url);
  }

  try {
    return await tryFetch(url);
  } catch (directError) {
    if (signal?.aborted) throw directError;
    // Cross-origin R2 GETs without CORS headers fall back to the authenticated same-origin proxy.
    return tryFetch(`/api/v1/media/pdf?url=${encodeURIComponent(url)}`);
  }
}

async function openPdfFromBytes(bytes: Uint8Array): Promise<PdfDocumentHandle> {
  const pdfjs = await getPdfJs();
  const loadingTask = pdfjs.getDocument({ data: bytes });
  const doc = await loadingTask.promise;

  return {
    numPages: doc.numPages,
    async renderPage(pageNumber: number, maxWidth = 900): Promise<RenderedPdfPage> {
      const page = await doc.getPage(pageNumber);
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = baseViewport.width > 0 ? Math.min(2, maxWidth / baseViewport.width) : 1;
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));

      const context = canvas.getContext("2d");
      if (!context) {
        throw new Error("Canvas 2D context is unavailable");
      }

      // White page background so transparent PDFs stay crisp on dark previews.
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvas,
        canvasContext: context,
        viewport,
      }).promise;

      const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
      page.cleanup();
      return {
        pageNumber,
        dataUrl,
        width: canvas.width,
        height: canvas.height,
      };
    },
    async destroy() {
      await loadingTask.destroy();
    },
  };
}

/** Loads a PDF document from memory cache, direct URL, or the same-origin proxy. */
export async function loadPdfDocument(url: string, signal?: AbortSignal): Promise<PdfDocumentHandle> {
  const bytes = await fetchPdfBytes(url, signal);
  return openPdfFromBytes(bytes);
}

/** Inspects a local PDF File and returns its page count, or null if unreadable. */
export async function inspectLocalPdfPageCount(file: File): Promise<number | null> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const handle = await openPdfFromBytes(bytes);
    const { numPages } = handle;
    await handle.destroy();
    return numPages;
  } catch {
    return null;
  }
}

/** Renders the first page of a PDF File as a JPEG thumbnail Blob. */
export async function renderPdfCoverThumbnail(file: File, maxSize = 400): Promise<Blob | null> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const pdfjs = await getPdfJs();
    const loadingTask = pdfjs.getDocument({ data: bytes });
    const doc = await loadingTask.promise;
    try {
      if (doc.numPages < 1) return null;
      const page = await doc.getPage(1);
      const baseViewport = page.getViewport({ scale: 1 });
      const longestSide = Math.max(baseViewport.width, baseViewport.height, 1);
      const scale = Math.min(2, maxSize / longestSide);
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));

      const context = canvas.getContext("2d");
      if (!context) return null;

      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvas, canvasContext: context, viewport }).promise;
      page.cleanup();

      return await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.8);
      });
    } finally {
      await loadingTask.destroy();
    }
  } catch {
    return null;
  }
}
