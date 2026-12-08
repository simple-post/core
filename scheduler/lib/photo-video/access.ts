import { hasMcpScope } from "@/lib/mcp/config";

export const PHOTO_VIDEO_TOOLS = new Set([
  "create_photo_video",
  "get_photo_video",
  "show_photo_video_editor",
  "update_photo_video",
  "save_photo_video_editor",
  "render_photo_video",
]);

export function photoVideoEnabled(): boolean {
  return (
    process.env.PHOTO_VIDEO_ENABLED === "true" && Boolean(process.env.VIDEO_DEPTH_URL && process.env.VIDEO_DEPTH_TOKEN)
  );
}

export function canCreatePhotoVideo(scope?: string | null): boolean {
  return photoVideoEnabled() && hasMcpScope(scope, "posts:write");
}
