import { readFile } from "node:fs/promises";
import path from "node:path";

import { NextResponse } from "next/server";

export const runtime = "nodejs";

let cachedWorkerBytes: Buffer | null = null;

async function getWorkerBytes(): Promise<Buffer> {
  if (cachedWorkerBytes) return cachedWorkerBytes;
  // Use Node's runtime resolver so Webpack treats the ESM worker as a file, not a server import.
  const nodeRequire = process.getBuiltinModule("node:module").createRequire(path.join(process.cwd(), "package.json"));
  const workerPath = nodeRequire.resolve("pdfjs-dist/build/pdf.worker.min.mjs");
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
