import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

import { NextResponse } from "next/server";

export const runtime = "nodejs";

let cachedWorkerBytes: Buffer | null = null;

async function getWorkerBytes(): Promise<Buffer> {
  if (cachedWorkerBytes) return cachedWorkerBytes;
  const require = createRequire(import.meta.url);
  const workerPath = require.resolve("pdfjs-dist/build/pdf.worker.min.mjs");
  cachedWorkerBytes = await readFile(workerPath);
  return cachedWorkerBytes;
}

export async function GET() {
  const bytes = await getWorkerBytes();
  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
