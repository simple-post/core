// A sandboxed frame cannot start a worker from the app's origin. PDF.js runs its
// worker code on the main thread when it is already loaded.
export async function configurePdfWorker() {
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs" as string);
  Object.assign(globalThis, { pdfjsWorker: worker });
}
