"use client";

import dynamic from "next/dynamic";

import { useFeatures } from "@/hooks/use-features";

import { PostContentEditorFields, type PostContentEditorProps } from "./post-content-editor-fields";

const ComposerVideo = dynamic(() => import("./create-video").then((module) => module.ComposerVideo));

export function PostContentEditor({
  onScheduleVideo,
  ...props
}: PostContentEditorProps & { onScheduleVideo?: () => void }) {
  const { hasFeature } = useFeatures();
  return (
    <PostContentEditorFields
      {...props}
      videoTools={
        hasFeature("VIDEO_EDITOR") && (
          <ComposerVideo
            media={props.media}
            onMediaChange={props.onMediaChange}
            storeFile={props.uploadProps?.storeFile}
            onUploadingChange={props.uploadProps?.onUploadingChange}
            onScheduleVideo={onScheduleVideo}
          />
        )
      }
    />
  );
}
