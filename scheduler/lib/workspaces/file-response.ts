import { Readable } from "node:stream";

import { type NextRequest, NextResponse } from "next/server";

import { fileStream } from "./files";
export function fileResponse(req: NextRequest, file: Parameters<typeof fileStream>[0]) {
  const total = file.size;
  const headers = new Headers({
    "Content-Type": file.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition": "inline; filename*=UTF-8''" + encodeURIComponent(file.filename),
  });
  const range = req.headers.get("range");
  if (!range) {
    headers.set("Content-Length", String(total));
    return new NextResponse(Readable.toWeb(fileStream(file)) as ReadableStream<Uint8Array>, { headers });
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const start = match?.[1] ? Number(match[1]) : Math.max(0, total - Number(match?.[2]));
  const end = match?.[1] && match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
  if (!match || (!match[1] && !match[2]) || start > end || start >= total || !Number.isSafeInteger(start)) {
    headers.set("Content-Range", `bytes */${total}`);
    return new NextResponse(null, { headers, status: 416 });
  }
  headers.set("Content-Range", `bytes ${start}-${end}/${total}`);
  headers.set("Content-Length", String(end - start + 1));
  return new NextResponse(Readable.toWeb(fileStream(file, start, end + 1)) as ReadableStream<Uint8Array>, {
    headers,
    status: 206,
  });
}
