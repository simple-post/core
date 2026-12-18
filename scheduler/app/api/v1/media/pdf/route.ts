import { type NextRequest, NextResponse } from "next/server";

import { getOwnedStorageKeyFromUrl } from "@simple-post/sdk";
import { mediaHeaderMatchesContentType } from "@simple-post/sdk/media-types";

import { requireBigBang } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { requireReadAuth } from "@/lib/middleware/auth";
import { BadRequestError, ForbiddenError, handleApiError, NotFoundError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

const MAX_PDF_PROXY_BYTES = 100 * 1024 * 1024;

/**
 * Authenticated same-origin proxy for rendering user-owned PDF files in the
 * LinkedIn carousel preview without requiring cross-origin R2 GET CORS.
 */
export async function GET(req: NextRequest) {
  try {
    const session = await requireReadAuth(req, { action: "preview_pdf" });
    await requireBigBang(session.user.id);
    const rawUrl = req.nextUrl.searchParams.get("url");

    if (!rawUrl) {
      throw new BadRequestError(serverMessage("PDF URL is required."));
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new BadRequestError(serverMessage("Invalid PDF URL."));
    }

    if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
      throw new BadRequestError(serverMessage("Invalid PDF URL."));
    }

    const ownedKey = getOwnedStorageKeyFromUrl(parsedUrl.toString(), session.user.id);
    if (!ownedKey) {
      throw new ForbiddenError(serverMessage("You can only preview PDF files stored in your account."));
    }

    const upstream = await fetch(parsedUrl.toString(), { cache: "no-store", redirect: "error" });
    if (upstream.status === 404) {
      throw new NotFoundError(serverMessage("PDF file not found."));
    }
    if (!upstream.ok) {
      throw new BadRequestError(serverMessage("Could not load the PDF file for preview."));
    }

    const contentLength = Number(upstream.headers.get("content-length") ?? "0");
    if (Number.isFinite(contentLength) && contentLength > MAX_PDF_PROXY_BYTES) {
      throw new BadRequestError(serverMessage("PDF file exceeds the maximum preview size."));
    }

    const bytes = new Uint8Array(await upstream.arrayBuffer());
    if (bytes.byteLength > MAX_PDF_PROXY_BYTES) {
      throw new BadRequestError(serverMessage("PDF file exceeds the maximum preview size."));
    }

    if (!mediaHeaderMatchesContentType(bytes, "application/pdf")) {
      throw new BadRequestError(serverMessage("The requested file is not a valid PDF document."));
    }

    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return handleApiError(error, req);
  }
}
