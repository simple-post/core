import { type NextRequest, NextResponse } from "next/server";

import { Feature } from "@prisma/client";
import { canFitImageIssue, IMAGE_FIT_HELP } from "@simple-post/sdk";

import { recordPostStep, sessionInterface } from "@/lib/analytics/post-steps";
import { hasFeature, requireBigBang } from "@/lib/features";
import { localeFromRequestHeaders } from "@/lib/i18n/locales";
import { createServerCopy } from "@/lib/i18n/server";
import { validationDisplay } from "@/lib/i18n/validation-display";
import { resolveCampaignUtm } from "@/lib/link-utm/access";
import { tagPostContent } from "@/lib/link-utm/apply";
import { withoutYouTube, youtubeMcpHint } from "@/lib/mcp/youtube-access";
import { ingestPostMedia } from "@/lib/media-ingestion";
import { requireAuth } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";
import { handleApiError } from "@/lib/utils/errors";
import { queueStorageDeletion } from "@/lib/utils/storage-lifecycle";
import { hasDocumentMedia } from "@/lib/validation/document-content";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";
import { validationRequestSchema } from "@/lib/validations/posts";
import { assertSupportedAccounts, isExternalRestSession } from "@/lib/youtube/api-access";

export async function POST(req: NextRequest) {
  try {
    const session = await requireAuth(req);
    const body = await req.json();
    const mediaPreflight = req.nextUrl.searchParams.get("mediaPreflight") === "1";

    let validated = validationRequestSchema.parse(body);

    if (hasDocumentMedia(validated)) {
      await requireBigBang(session.user.id);
    }

    const skipped =
      session.session?.token === "mcp" &&
      req.headers.get("X-SimplePost-WebMCP") === "1" &&
      (await withoutYouTube(session.user.id, validated));
    if (isExternalRestSession(session)) await assertSupportedAccounts(session.user.id, validated.accountIds);

    // Fitting derives new images from the sources and returns them for the
    // caller to persist, so the sources come into owned storage first — the
    // same order the create and update routes use. Plain validation stays a
    // read-only preflight and imports nothing.
    if (validated.imageFit) {
      validated = await ingestPostMedia(session.user.id, validated, {
        onUploaded: async (url) => {
          // A review may be abandoned, so imports are registered for retention
          // exactly like the fitted derivatives. Saving the post spares them.
          await prisma.$transaction((tx) => queueStorageDeletion(tx, session.user.id, url));
        },
      });
    }

    const utm = await resolveCampaignUtm(session.user.id, validated.utm);
    const tagged = tagPostContent(
      {
        message: validated.message,
        thread: validated.thread,
        accountOverrides: validated.accountOverrides,
      },
      utm,
    );
    const validation = await validatePostForAccounts({
      checkAccountReadiness: !mediaPreflight,
      imageFit: validated.imageFit,
      userId: session.user.id,
      message: tagged.message,
      media: validated.media,
      accountIds: validated.accountIds,
      accountOptions: validated.accountOptions,
      accountOverrides: tagged.accountOverrides || {},
      thread: tagged.thread,
      firstComment: validated.firstComment,
    });
    const fittingIssues = [...validation.summary.errors, ...validation.summary.warnings].filter((issue) =>
      canFitImageIssue(issue),
    );
    const imageFitHelp =
      fittingIssues.length > 0 && (await hasFeature(session.user.id, Feature.IMAGE_FITTING))
        ? IMAGE_FIT_HELP
        : undefined;

    // The composer runs this check beside its per-network preview. A media-only preflight is not a preview.
    if (!mediaPreflight && !validated.imageFit && validated.accountIds.length > 0)
      await recordPostStep(session.user.id, "previewed", sessionInterface(session));
    const locale = localeFromRequestHeaders(req.headers);
    const copy = createServerCopy(locale);
    return NextResponse.json({
      ...validationDisplay(validation, locale),
      ...(skipped && { notice: youtubeMcpHint }),
      ...(imageFitHelp ? { imageFitHelp: copy(imageFitHelp) } : {}),
      ...(validated.imageFit
        ? {
            fittedContent: {
              media: validated.media,
              accountOverrides: validated.accountOverrides,
              accountOptions: validated.accountOptions,
              thread: validated.thread,
            },
          }
        : {}),
    });
  } catch (error) {
    return handleApiError(error, req);
  }
}
