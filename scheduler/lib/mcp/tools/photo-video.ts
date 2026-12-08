import { after } from "next/server";

import { type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { canCreatePhotoVideo, hasPhotoVideoAccess } from "@/lib/photo-video/access";
import { filesSchema, photoLimit, settingsSchema } from "@/lib/photo-video/project";
import {
  createPhotoVideo,
  queuePhotoVideo,
  readPhotoVideo,
  runPhotoVideoQueue,
  updatePhotoVideo,
  type PhotoVideoView,
} from "@/lib/photo-video/service";
import { BadRequestError, ForbiddenError } from "@/lib/utils/errors";

import { registerMeasuredTool } from "../registration";
import { PHOTO_VIDEO_WIDGET_URI } from "../ui/resources";

import type { McpToolAuthContext } from "../server";

const input = z.object({ videoId: z.uuid() });
const revisionInput = input.extend({ expectedRevision: z.number().int().nonnegative() });
const commonMeta = {
  securitySchemes: [{ type: "oauth2", scopes: ["posts:write"] }],
  ui: { visibility: ["model", "app"] },
};
const widgetMeta = {
  ...commonMeta,
  ui: { ...commonMeta.ui, resourceUri: PHOTO_VIDEO_WIDGET_URI },
  "openai/outputTemplate": PHOTO_VIDEO_WIDGET_URI,
};
const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true };
const write = { ...read, readOnlyHint: false };

type ResultError = (
  error: unknown,
  context: McpToolAuthContext,
) => {
  content: Array<{ type: "text"; text: string }>;
  isError: boolean;
  _meta: Record<string, unknown>;
};

function result(video: PhotoVideoView) {
  const text = video.video
    ? `Video ready. Download the MP4: ${video.downloadUrl}. To schedule or publish with SimplePost, open ${video.postUrl} or use the existing posting tools if the account is eligible.`
    : `Photo video ${video.id}, revision ${video.revision}, status ${video.status}. ${video.durationSec} seconds.`;
  return { structuredContent: video, content: [{ type: "text" as const, text }] };
}

export function registerPhotoVideoTools(server: McpServer, context: McpToolAuthContext, errorResult: ResultError) {
  if (!canCreatePhotoVideo(context.scope, context.videoEditorEnabled)) return;

  const guard = async (execute: () => Promise<PhotoVideoView>) => {
    try {
      if (!(await hasPhotoVideoAccess(context.userId))) throw new ForbiddenError();
      return result(await execute());
    } catch (error) {
      return errorResult(error, context);
    }
  };

  registerMeasuredTool(
    context,
    server,
    "create_photo_video",
    {
      title: "Create a photo video project",
      description:
        "Use Simple Video to create and open an editable project from 2–12 ordered JPEG, PNG, or WebP photos. Pass registered attachments in files or user-authorized direct links in photoUrls. Hosted motion supports still, zoom and pan. If the user asks for depth-based parallax, explain that it requires the browser editor and ask before substituting a hosted motion. Start render_photo_video when the user requests a playable video. Requires a free SimplePost connection and never creates a post. Project media is accessible to anyone with its link. Use a new requestKey for new inputs and reuse it for retries.",
      annotations: { ...write, openWorldHint: true },
      _meta: { ...widgetMeta, "openai/fileParams": ["files"] },
      inputSchema: z.object({
        requestKey: z.string().min(1).max(128),
        files: z.array(filesSchema).min(2).max(photoLimit).optional(),
        photoUrls: z.array(z.string().url().max(4096)).min(2).max(photoLimit).optional(),
        settings: settingsSchema.omit({ order: true }).optional(),
      }).shape,
    },
    ({ requestKey, files, photoUrls, settings }) =>
      guard(() => {
        if (Boolean(files) === Boolean(photoUrls))
          throw new BadRequestError("Provide either attached photos or photo URLs.");
        const sources = files?.map((file) => ({ file })) ?? photoUrls!.map((url) => ({ url }));
        return createPhotoVideo(context.userId, requestKey, sources, settings ?? {});
      }),
  );

  registerMeasuredTool(
    context,
    server,
    "get_photo_video",
    {
      title: "Get photo video status",
      description:
        "Read a Simple Video project or check a queued render until it is ready. Returns its current revision, shot IDs, and, once ready, an MP4 download and an optional link to schedule or publish in SimplePost.",
      annotations: read,
      _meta: commonMeta,
      inputSchema: input.shape,
    },
    ({ videoId }) => guard(() => readPhotoVideo(context.userId, videoId)),
  );

  registerMeasuredTool(
    context,
    server,
    "show_photo_video_editor",
    {
      title: "Open the Simple Video editor",
      description:
        "Open the visual editor for an existing Simple Video project, including its latest rendered video when ready. Works after the SimplePost trial. Does not create or publish a post.",
      annotations: read,
      _meta: widgetMeta,
      inputSchema: input.shape,
    },
    ({ videoId }) => guard(() => readPhotoVideo(context.userId, videoId)),
  );

  registerMeasuredTool(
    context,
    server,
    "update_photo_video",
    {
      title: "Edit a photo video by prompt",
      description:
        "Apply the user's requested changes to a Simple Video project using the current revision. Get the project first if needed. Send only settings to change, including aspect ratio, ordered shot IDs, captions, timing, or motion. Then render the new revision when a playable result is requested. Leaves any social post alone.",
      annotations: { ...write, destructiveHint: true, idempotentHint: false },
      _meta: commonMeta,
      inputSchema: revisionInput.extend({ settings: settingsSchema }).shape,
    },
    ({ videoId, expectedRevision, settings }) =>
      guard(() => updatePhotoVideo(context.userId, videoId, expectedRevision, settings, undefined)),
  );

  registerMeasuredTool(
    context,
    server,
    "save_photo_video_editor",
    {
      title: "Save manual video edits",
      description: "Save the current edit from the Simple Video widget at its expected revision.",
      annotations: { ...write, destructiveHint: true, idempotentHint: false },
      _meta: { ...commonMeta, ui: { visibility: ["app"] } },
      inputSchema: revisionInput.extend({ project: z.record(z.string(), z.unknown()) }).shape,
    },
    ({ videoId, expectedRevision, project }) =>
      guard(() => updatePhotoVideo(context.userId, videoId, expectedRevision, undefined, project)),
  );

  registerMeasuredTool(
    context,
    server,
    "render_photo_video",
    {
      title: "Render an MP4 with Simple Video",
      description:
        "Render the exact current revision of a Simple Video project as a downloadable MP4. Reuse the same revision on retry. Returns queued or ready. Check get_photo_video for the finished download. Use show_photo_video_editor if the user wants to see, preview, or continue editing the project in this chat. Does not create or schedule a social post.",
      annotations: write,
      _meta: commonMeta,
      inputSchema: revisionInput.shape,
    },
    ({ videoId, expectedRevision }) =>
      guard(async () => {
        const video = await queuePhotoVideo(context.userId, videoId, expectedRevision);
        if (video.status === "queued") after(() => runPhotoVideoQueue(video.id).catch(() => undefined));
        return video;
      }),
  );
}
