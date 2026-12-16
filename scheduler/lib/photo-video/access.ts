import { hostedConfig } from "../../hosted-config/runtime";
import { Feature } from "@prisma/client";

import { hasFeature } from "@/lib/features";
import { hasMcpScope } from "@/lib/mcp/config";

export const PHOTO_VIDEO_TOOLS = new Set([
  "create_photo_video",
  "get_photo_video",
  "show_photo_video_editor",
  "prepare_photo_video_depth",
  "read_photo_video_asset",
  "prepare_photo_video_upload",
  "get_photo_video_voiceover_access",
  "generate_photo_video_voiceover",
  "update_photo_video",
  "save_photo_video_editor",
  "render_photo_video",
]);

export function photoVideoEnabled(): boolean {
  return (
    hostedConfig.PHOTO_VIDEO_ENABLED === "true" &&
    Boolean(hostedConfig.VIDEO_DEPTH_URL && hostedConfig.VIDEO_DEPTH_TOKEN)
  );
}

export function canCreatePhotoVideo(scope: string | null | undefined, videoEditorEnabled?: boolean): boolean {
  return videoEditorEnabled === true && photoVideoEnabled() && hasMcpScope(scope, "posts:write");
}

export async function hasPhotoVideoAccess(userId: string): Promise<boolean> {
  return photoVideoEnabled() && (await hasFeature(userId, Feature.VIDEO_EDITOR));
}
