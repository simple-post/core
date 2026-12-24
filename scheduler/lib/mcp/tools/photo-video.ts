import { after } from "next/server";

import { type CallToolResult, type McpServer } from "@modelcontextprotocol/server";
import { speechSchema } from "@simple-post/video-core";
import { z } from "zod";

import { hasPhotoVideoAccess } from "@/lib/photo-video/access";
import { assetSchema, filesSchema, photoBytes, photoLimit, settingsSchema } from "@/lib/photo-video/project";
import {
  createPhotoVideo,
  generateHostedPhotoVideoVoiceover,
  importPhotoVideoAudio,
  preparePhotoVideoDepth,
  preparePhotoVideoUpload,
  queuePhotoVideo,
  readPhotoVideo,
  readPhotoVideoAsset,
  runPhotoVideoQueue,
  updatePhotoVideo,
  type PhotoVideoView,
} from "@/lib/photo-video/service";
import { videoVoiceoverAccess } from "@/lib/photo-video/voiceover";
import { BadRequestError, ForbiddenError } from "@/lib/utils/errors";

import { registerMeasuredTool } from "../registration";
import { PHOTO_VIDEO_WIDGET_URI } from "../ui/resources";

import type { McpToolAuthContext } from "../server";

const input = z.object({ videoId: z.uuid() });
const revisionInput = input.extend({ expectedRevision: z.number().int().nonnegative() });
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

export function registerPhotoVideoTools(
  server: McpServer,
  context: McpToolAuthContext,
  errorResult: ResultError,
  modelVisible: boolean,
) {
  const commonMeta = {
    securitySchemes: [{ type: "oauth2", scopes: ["posts:write"] }],
    "openai/widgetAccessible": true,
    ui: { visibility: modelVisible ? ["model", "app"] : ["app"] },
  };
  const widgetMeta = {
    ...commonMeta,
    ui: { ...commonMeta.ui, resourceUri: PHOTO_VIDEO_WIDGET_URI },
    "openai/outputTemplate": PHOTO_VIDEO_WIDGET_URI,
  };
  const guard = async <T>(execute: () => T | Promise<T>, reply: (value: T) => CallToolResult) => {
    try {
      if (!modelVisible || !(await hasPhotoVideoAccess(context.userId))) throw new ForbiddenError();
      return reply(await execute());
    } catch (error) {
      return errorResult(error, context);
    }
  };
  const videoResult = (execute: () => Promise<PhotoVideoView>) => guard(execute, result);
  const appMeta = { ...commonMeta, ui: { visibility: ["app"] } };

  registerMeasuredTool(
    context,
    server,
    "create_photo_video",
    {
      title: "Create a photo video project",
      description:
        "Use Simple Video when the user asks to turn photos into a video. Creates and opens a standalone editor from 2–12 ordered JPEG, PNG, or WebP photos. Pass the current chat's registered attachments unchanged in files, or use authorized direct links in photoUrls. The server renders depth-based parallax by default. Also supports stills, zoom and pan. Call render_photo_video for a playable MP4. A free SimplePost connection is enough. Never creates a post. Project media is accessible to anyone with its link. Use a new requestKey for new inputs and reuse it for retries.",
      annotations: { ...write, openWorldHint: true },
      _meta: { ...widgetMeta, "openai/fileParams": ["files"] },
      inputSchema: z.object({
        requestKey: z.string().min(1).max(128),
        files: z
          .array(filesSchema)
          .min(2)
          .max(photoLimit)
          .optional()
          .describe("Current chat photo attachments provided by the client. Never construct or reuse file references."),
        photoUrls: z.array(z.string().url().max(4096)).min(2).max(photoLimit).optional(),
        settings: settingsSchema.omit({ order: true }).optional(),
      }).shape,
    },
    ({ requestKey, files, photoUrls, settings }) =>
      videoResult(() => {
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
    ({ videoId }) => videoResult(() => readPhotoVideo(context.userId, videoId)),
  );

  registerMeasuredTool(
    context,
    server,
    "show_photo_video_editor",
    {
      title: "Open the Simple Video editor",
      description:
        "Use when the user asks to open the video editor. Omit videoId to open the standalone Simple Video editor and choose photos, or pass an existing project ID to open that project's edits and MP4. Works without a social post or active SimplePost trial.",
      annotations: read,
      _meta: widgetMeta,
      inputSchema: input.partial().shape,
    },
    ({ videoId }) =>
      videoId
        ? videoResult(() => readPhotoVideo(context.userId, videoId))
        : guard(
            () => ({ kind: "photo_video_start" }),
            (launch) => ({
              structuredContent: launch,
              content: [{ type: "text", text: "Simple Video is ready. Choose photos to start a project." }],
            }),
          ),
  );

  registerMeasuredTool(
    context,
    server,
    "prepare_photo_video_depth",
    {
      title: "Prepare parallax preview",
      description: "Estimate depth on the server for a photo in the current Simple Video project.",
      annotations: read,
      _meta: appMeta,
      inputSchema: input.extend({ assetId: z.string().max(128), lama: z.boolean().optional() }).shape,
    },
    ({ videoId, assetId, lama }) =>
      guard(
        () => preparePhotoVideoDepth(context.userId, videoId, assetId, lama),
        (depthPng) => ({ _meta: { depthPng }, content: [{ type: "text", text: "Depth map is ready." }] }),
      ),
  );

  registerMeasuredTool(
    context,
    server,
    "read_photo_video_asset",
    {
      title: "Read a Simple Video preview asset",
      description: "Read a portion of a photo or soundtrack from the user's current Simple Video project.",
      annotations: read,
      _meta: appMeta,
      inputSchema: input.extend({
        assetId: z.string().max(128),
        offset: z
          .number()
          .int()
          .min(0)
          .max(photoBytes - 1),
      }).shape,
    },
    ({ videoId, assetId, offset }) =>
      guard(
        () => readPhotoVideoAsset(context.userId, videoId, assetId, offset),
        (chunk) => ({ _meta: chunk, content: [{ type: "text", text: "Preview media is ready." }] }),
      ),
  );

  registerMeasuredTool(
    context,
    server,
    "prepare_photo_video_upload",
    {
      title: "Prepare a Simple Video upload",
      description:
        "Import a registered audio attachment or reserve a temporary upload URL for the Simple Video editor.",
      annotations: { ...write, idempotentHint: false },
      _meta: { ...appMeta, "openai/fileParams": ["file"] },
      inputSchema: z.object({
        type: z.string().max(40).optional(),
        size: z.number().int().positive().max(photoBytes).optional(),
        videoId: z.uuid().optional(),
        file: filesSchema.optional(),
      }).shape,
    },
    ({ type, size, videoId, file }) =>
      guard(
        () => {
          if (file && videoId && type === undefined && size === undefined)
            return importPhotoVideoAudio(context.userId, videoId, file.download_url);
          if (!file && !videoId && type && size !== undefined)
            return preparePhotoVideoUpload(context.userId, type, size);
          throw new BadRequestError(
            "Provide a registered audio file with its video project, or an upload type and size.",
          );
        },
        (upload) => ({ _meta: upload, content: [{ type: "text", text: "Media is ready." }] }),
      ),
  );

  registerMeasuredTool(
    context,
    server,
    "get_photo_video_voiceover_access",
    {
      title: "Check AI voiceover availability",
      description: "Check whether the signed-in customer can generate voiceovers and read their monthly limit.",
      annotations: read,
      _meta: appMeta,
      inputSchema: z.object({}).shape,
    },
    () =>
      guard(
        () => videoVoiceoverAccess(context.userId),
        (access) => ({ _meta: access, content: [{ type: "text", text: "Voiceover availability checked." }] }),
      ),
  );

  registerMeasuredTool(
    context,
    server,
    "generate_photo_video_voiceover",
    {
      title: "Generate an AI voiceover",
      description:
        "Narrate a script into an audio track for the selected photo video. Uses the paid plan's monthly audio allowance.",
      annotations: { ...write, openWorldHint: true, idempotentHint: false },
      _meta: appMeta,
      inputSchema: input.extend({ speech: speechSchema }).shape,
    },
    ({ videoId, speech }) =>
      guard(
        () => generateHostedPhotoVideoVoiceover(context.userId, videoId, speech),
        (asset) => ({ _meta: asset, content: [{ type: "text", text: "AI voiceover is ready." }] }),
      ),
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
      videoResult(() => updatePhotoVideo(context.userId, videoId, expectedRevision, settings, undefined)),
  );

  registerMeasuredTool(
    context,
    server,
    "save_photo_video_editor",
    {
      title: "Save manual video edits",
      description: "Save the current edit from the Simple Video widget at its expected revision.",
      annotations: { ...write, destructiveHint: true, idempotentHint: false },
      _meta: appMeta,
      inputSchema: revisionInput.extend({
        project: z.record(z.string(), z.unknown()),
        addedAudio: z.array(assetSchema).max(2).optional(),
      }).shape,
    },
    ({ videoId, expectedRevision, project, addedAudio }) =>
      videoResult(() => updatePhotoVideo(context.userId, videoId, expectedRevision, undefined, project, addedAudio)),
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
      videoResult(async () => {
        const video = await queuePhotoVideo(context.userId, videoId, expectedRevision);
        if (video.status === "queued") after(() => runPhotoVideoQueue(video.id).catch(() => undefined));
        return video;
      }),
  );
}
