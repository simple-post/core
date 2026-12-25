import type * as PdfJsModule from "pdfjs-dist";

/** The web app serves the PDF.js worker itself. MCP App widgets replace this module. */
export async function configurePdfWorker(pdfjs: typeof PdfJsModule) {
  if (pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = "/api/pdf-worker";
  }
}
