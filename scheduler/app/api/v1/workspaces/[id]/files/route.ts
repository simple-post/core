import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { type NextRequest, NextResponse } from "next/server";

import { serverMessage } from "@/lib/i18n/server";
import { API_UPLOAD_MAX_BYTES } from "@/lib/media-limits";
import { prisma } from "@/lib/prisma";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { authorize, membership } from "@/lib/workspaces/access";
import { saveFile } from "@/lib/workspaces/files";
import { requireTeamWorkspaceSession } from "@/lib/workspaces/session";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  let directory: string | undefined;
  try {
    const { user } = await requireTeamWorkspaceSession(req);
    const { id } = await params;
    authorize(await membership(prisma, id, user.id), "editPost");
    if (!req.body) throw new BadRequestError("Choose a file");

    directory = await mkdtemp(path.join(tmpdir(), "simplepost-workspace-"));
    const filename = path.join(directory, "upload");
    let size = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.byteLength;
        if (size > API_UPLOAD_MAX_BYTES) {
          callback(
            new BadRequestError(
              serverMessage("File too large. Maximum size is {{value1}} MiB", {
                value1: String(API_UPLOAD_MAX_BYTES / (1024 * 1024)),
              }),
            ),
          );
          return;
        }
        callback(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(req.body as Parameters<typeof Readable.fromWeb>[0]),
      limit,
      createWriteStream(filename, { mode: 0o600 }),
    );
    const saved = await saveFile(
      user,
      id,
      req.nextUrl.searchParams.get("name") || "media",
      filename,
      API_UPLOAD_MAX_BYTES,
    );
    return NextResponse.json(saved, { status: 201 });
  } catch (error) {
    return handleApiError(error, req);
  } finally {
    if (directory) await rm(directory, { force: true, recursive: true }).catch(() => {});
  }
}
