"use client";

import type React from "react";
import {
  forwardRef,
  useContext,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { normalizeContentType } from "@simple-post/sdk/media-types";
import { Upload, X, Video, ImageIcon, FileText, AlertCircle, Info, Loader2 } from "lucide-react";

import { PartnerUserContext, MediaContext } from "@/components/partner-context";
import { PartnerLibrary, PartnerLibraryButton } from "@/components/partner-library";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { UiCopy } from "@/components/ui-copy";
import { MediaAddStripLabel, mediaAddStripClassName } from "@/components/visual/media-add-strip";
import { SectionLink as Link } from "@/components/visual/section-link";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { logClientError, logClientInfo, logClientWarning } from "@/lib/logger/client";
import { WEB_PDF_UPLOAD_MAX_BYTES, WEB_UPLOAD_MAX_BYTES, WEB_UPLOAD_MAX_FILES } from "@/lib/media-limits";
import { cacheLocalPdfFile, inspectLocalPdfPageCount } from "@/lib/pdf/pdf-renderer";
import { generateThumbnail } from "@/lib/utils/client-thumbnail";
import type { MediaFile } from "@/types";

const DEFAULT_ACCEPTED_TYPES = ["image/*", "video/*"];
const LINKEDIN_MAX_PDF_PAGES = 300;

interface UploadingFile {
  id: string;
  filename: string;
  progress: number;
  type: "image" | "video" | "document";
}

interface MediaUploadProps {
  postText?: string;
  media: MediaFile[];
  onMediaChange: (media: MediaFile[]) => void;
  maxFiles?: number;
  maxFileSize?: number; // in bytes
  acceptedTypes?: string[];
  /** Whether the user has access to the LinkedIn PDF carousel feature (BIGBANG). */
  pdfEnabled?: boolean;
  /** Whether the currently selected destination accounts allow PDF uploads (LinkedIn-only). */
  allowPdf?: boolean;
  storeFile?: (file: File) => Promise<MediaFile>;
  onUploadingChange?: (busy: boolean) => void;
  compact?: boolean;
}

export interface MediaUploadHandle {
  processFiles: (files: FileList | File[]) => Promise<void>;
}

const IMAGE_TYPE_TO_EXTENSION: Record<string, string> = {
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const resolveContentType = (file: File) => normalizeContentType(file.type || "", file.name);

// Like normalizeContentType, but always yields a string for startsWith checks.
const contentTypeOf = (type: string, name = "") => normalizeContentType(type, name) ?? "";

const withClipboardImageName = (file: File, index: number) => {
  if (file.name) {
    return file;
  }

  const contentType = contentTypeOf(file.type || "image/png", file.name) || "image/png";
  const extension = IMAGE_TYPE_TO_EXTENSION[contentType] ?? "png";

  return new File([file], `pasted-image-${Date.now()}-${index + 1}.${extension}`, {
    type: contentType,
    lastModified: file.lastModified,
  });
};

async function getVideoDurationSec(file: File, contentType: string): Promise<number | undefined> {
  if (!contentType.startsWith("video/")) {
    return undefined;
  }

  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement("video");
    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
      video.removeAttribute("src");
      video.load();
    };

    video.preload = "metadata";
    video.addEventListener("loadedmetadata", () => {
      const duration = Number.isFinite(video.duration) ? video.duration : undefined;
      cleanup();
      resolve(duration);
    });
    video.addEventListener("error", () => {
      cleanup();
      resolve(undefined);
    });
    video.src = objectUrl;
  });
}

export function getClipboardImageFiles(clipboardData: DataTransfer): File[] {
  const itemFiles = [...clipboardData.items]
    .filter((item) => item.kind === "file" && contentTypeOf(item.type).startsWith("image/"))
    .map((item, index) => {
      const file = item.getAsFile();
      return file ? withClipboardImageName(file, index) : null;
    })
    .filter((file): file is File => file !== null);

  if (itemFiles.length > 0) {
    return itemFiles;
  }

  return [...clipboardData.files]
    .filter((file) => contentTypeOf(file.type, file.name).startsWith("image/"))
    .map((file, index) => withClipboardImageName(file, index));
}

async function getPresignedUrl(
  filename: string,
  contentType: string,
  size: number,
  copy: SourceCopy,
  isThumbnail: boolean = false,
): Promise<{ uploadUrl: string; publicUrl: string }> {
  const response = await fetch("/api/v1/upload/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename, contentType, size, isThumbnail }),
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || data.message || copy("Failed to get presigned URL"));
  }

  return response.json();
}

async function uploadToR2(uploadUrl: string, file: File | Blob, contentType: string, copy: SourceCopy): Promise<void> {
  try {
    const response = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body: file,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        copy("Upload failed ({{status}}): {{reason}}", {
          status: response.status,
          reason: text || response.statusText,
        }),
      );
    }
  } catch (error) {
    if (error instanceof TypeError) {
      // Browsers cannot distinguish CORS rejection from a network failure.
      throw new TypeError("DIRECT_UPLOAD_NETWORK_ERROR");
    }
    throw error;
  }
}

export async function uploadViaServer(
  file: File | Blob,
  filename: string,
  copy: SourceCopy,
): Promise<{ url: string; thumbnailUrl?: string }> {
  const formData = new FormData();
  formData.append("file", file, filename);

  const response = await fetch("/api/v1/upload", {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || data.message || copy("Failed to upload file"));
  }

  return response.json();
}

function CircularProgress({ progress, type }: { progress: number; type: "image" | "video" | "document" }) {
  const { locale } = useUiCopy();
  const radius = 20;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (progress / 100) * circumference;

  let icon = <Video className="h-4 w-4 text-muted-foreground" />;
  if (type === "image") {
    icon = <ImageIcon className="h-4 w-4 text-muted-foreground" />;
  } else if (type === "document") {
    icon = <FileText className="h-4 w-4 text-muted-foreground" />;
  }

  return (
    <div className="relative flex items-center justify-center">
      <svg className="h-14 w-14 -rotate-90" viewBox="0 0 48 48">
        <circle
          cx="24"
          cy="24"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          className="text-muted-foreground/20"
        />
        <circle
          cx="24"
          cy="24"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          className="text-foreground transition-all duration-300"
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        {icon}
        <span className="text-[10px] text-muted-foreground mt-0.5">
          {new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(progress / 100)}
        </span>
      </div>
    </div>
  );
}

export const MediaUpload = forwardRef<MediaUploadHandle, MediaUploadProps>(function MediaUpload(
  {
    media,
    postText,
    onMediaChange,
    maxFiles = WEB_UPLOAD_MAX_FILES,
    maxFileSize = WEB_UPLOAD_MAX_BYTES,
    acceptedTypes = DEFAULT_ACCEPTED_TYPES,
    pdfEnabled = false,
    allowPdf = false,
    compact = false,
    storeFile,
    onUploadingChange,
  },
  ref,
) {
  const { copy, locale } = useUiCopy();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [uploading, setUploading] = useState<UploadingFile[]>([]);

  const canUploadPdf = pdfEnabled && allowPdf;
  const effectiveAcceptedTypes = useMemo(
    () => (canUploadPdf ? [...new Set([...acceptedTypes, "application/pdf"])] : acceptedTypes),
    [acceptedTypes, canUploadPdf],
  );
  const inputAccept = canUploadPdf ? [...effectiveAcceptedTypes, ".pdf"].join(",") : effectiveAcceptedTypes.join(",");
  const pdfMaxFileSize = storeFile ? maxFileSize : Math.max(maxFileSize, WEB_PDF_UPLOAD_MAX_BYTES);

  const validateFile = useCallback(
    (file: File): string | null => {
      const resolvedType = resolveContentType(file);
      if (!resolvedType) {
        return copy("{{filename}} is not a supported file type.", { filename: file.name });
      }

      if (resolvedType === "application/pdf" && !canUploadPdf) {
        if (!pdfEnabled) {
          return copy("{{filename}} is not a supported file type.", { filename: file.name });
        }
        return copy(
          "PDF carousels are only supported for LinkedIn. Select only LinkedIn accounts or customize your LinkedIn post.",
        );
      }

      const fileLimit = resolvedType === "application/pdf" ? pdfMaxFileSize : maxFileSize;
      if (file.size > fileLimit) {
        return copy("{{filename}} is too large. Maximum size is {{size, number}} MiB.", {
          filename: file.name,
          size: Math.round(fileLimit / (1024 * 1024)),
        });
      }

      const isValidType = effectiveAcceptedTypes.some((type) => {
        if (type.endsWith("/*")) {
          return resolvedType.startsWith(type.slice(0, -1));
        }
        return resolvedType === type;
      });

      if (!isValidType) {
        return copy("{{filename}} is not a supported file type.", { filename: file.name });
      }

      return null;
    },
    [canUploadPdf, pdfEnabled, effectiveAcceptedTypes, maxFileSize, pdfMaxFileSize, copy],
  );

  const uploadFile = useCallback(
    async (file: File): Promise<MediaFile | null> => {
      const id = crypto.randomUUID();
      const resolvedContentType = resolveContentType(file);
      if (!resolvedContentType) {
        throw new Error(copy("Unsupported file type"));
      }
      let mediaType: "image" | "video" | "document" = "image";
      if (resolvedContentType.startsWith("video/")) {
        mediaType = "video";
      } else if (resolvedContentType === "application/pdf") {
        mediaType = "document";
      }
      const durationSec = await getVideoDurationSec(file, resolvedContentType);

      // Add to uploading state
      setUploading((prev) => [...prev, { id, filename: file.name, progress: 0, type: mediaType }]);

      try {
        if (storeFile) {
          const result = await storeFile(file);
          if (mediaType === "document") {
            await cacheLocalPdfFile(result.url, file);
          }
          setUploading((prev) => prev.filter((u) => u.id !== id));
          return result;
        }
        let publicUrl: string;
        let thumbnailUrl: string | undefined;

        // Try direct R2 upload first, fall back to server-side upload if needed
        try {
          // Step 1: Get presigned URL for main file (10% progress)
          setUploading((prev) => prev.map((u) => (u.id === id ? { ...u, progress: 10 } : u)));
          const { uploadUrl, publicUrl: presignedPublicUrl } = await getPresignedUrl(
            file.name,
            resolvedContentType,
            file.size,
            copy,
          );

          // Step 2: Upload main file to R2 (60% progress)
          setUploading((prev) => prev.map((u) => (u.id === id ? { ...u, progress: 30 } : u)));
          await uploadToR2(uploadUrl, file, resolvedContentType, copy);
          setUploading((prev) => prev.map((u) => (u.id === id ? { ...u, progress: 60 } : u)));
          publicUrl = presignedPublicUrl;

          // Step 3: Generate and upload thumbnail (90% progress)
          try {
            const thumbnailBlob = await generateThumbnail(file);
            if (thumbnailBlob) {
              setUploading((prev) => prev.map((u) => (u.id === id ? { ...u, progress: 75 } : u)));
              const { uploadUrl: thumbUploadUrl, publicUrl: thumbPublicUrl } = await getPresignedUrl(
                file.name,
                "image/jpeg",
                thumbnailBlob.size,
                copy,
                true,
              );
              await uploadToR2(thumbUploadUrl, thumbnailBlob, "image/jpeg", copy);
              thumbnailUrl = thumbPublicUrl;
            }
          } catch (error) {
            // Thumbnail generation failed, continue without it
            logClientWarning("Thumbnail generation failed", { filename: file.name, error });
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : "Unknown error";
          logClientWarning("Direct upload failed. Falling back to server upload.", {
            filename: file.name,
            uploadId: id,
            reason,
          });
          setUploading((prev) => prev.map((u) => (u.id === id ? { ...u, progress: 30 } : u)));
          const result = await uploadViaServer(file, file.name, copy).catch((fallbackError: unknown) => {
            logClientWarning("Server upload fallback failed", { uploadId: id, mediaType });
            throw fallbackError;
          });
          publicUrl = result.url;
          thumbnailUrl = result.thumbnailUrl;
          logClientInfo("Server upload fallback succeeded", { uploadId: id, mediaType });
          setUploading((prev) => prev.map((u) => (u.id === id ? { ...u, progress: 90 } : u)));
        }

        if (mediaType === "document") {
          await cacheLocalPdfFile(publicUrl, file);
        }

        setUploading((prev) => prev.map((u) => (u.id === id ? { ...u, progress: 100 } : u)));

        // Remove from uploading state
        setUploading((prev) => prev.filter((u) => u.id !== id));

        return {
          id,
          url: publicUrl,
          thumbnailUrl,
          type: mediaType,
          contentType: resolvedContentType,
          filename: file.name,
          size: file.size,
          durationSec,
        };
      } catch (error) {
        // Remove from uploading state
        setUploading((prev) => prev.filter((u) => u.id !== id));
        throw error;
      }
    },
    [copy, storeFile],
  );

  const partnerId = useContext(PartnerUserContext);
  const mediaService = useContext(MediaContext);
  const userId = mediaService?.userId ?? partnerId;
  const mediaEnabled = !!mediaService && !storeFile;
  const [saveUploads, save] = useState(false);
  const Picker = mediaEnabled ? mediaService.Picker : PartnerLibrary;
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [partnerImporting, setPartnerImporting] = useState(false);
  const latestMedia = useRef<{ media: MediaFile[]; onMediaChange: typeof onMediaChange } | null>(null);
  useLayoutEffect(() => {
    latestMedia.current = { media, onMediaChange };
    return () => {
      latestMedia.current = null;
    };
  }, [media, onMediaChange]);

  // Read both the current attachments and callback. A pending upload can
  // outlive a removal, a change in reply position, or the editor itself.
  const appendMedia = useCallback((files: MediaFile[]) => {
    const current = latestMedia.current;
    if (!current) return;
    current.media = [...current.media, ...files];
    current.onMediaChange(current.media);
  }, []);
  const privateUploadInFlight = useRef(false);
  const processFiles = useCallback(
    async (files: FileList | File[]) => {
      if (partnerImporting || (storeFile && privateUploadInFlight.current)) return;
      const newErrors: string[] = [];
      const filesToUpload: File[] = [];

      // Validate all files first
      for (const file of files) {
        if (media.length + uploading.length + filesToUpload.length >= maxFiles) {
          newErrors.push(copy("Maximum {{count, number}} files allowed.", { count: maxFiles }));
          break;
        }

        const error = validateFile(file);
        if (error) {
          newErrors.push(error);
          continue;
        }

        if (resolveContentType(file) === "application/pdf") {
          const pageCount = await inspectLocalPdfPageCount(file);
          if (pageCount !== null && pageCount > LINKEDIN_MAX_PDF_PAGES) {
            newErrors.push(
              copy(
                "{{filename}} has {{pages, number}} pages. LinkedIn PDF carousels support up to {{limit, number}} pages.",
                {
                  filename: file.name,
                  pages: pageCount,
                  limit: LINKEDIN_MAX_PDF_PAGES,
                },
              ),
            );
            continue;
          }
        }

        filesToUpload.push(file);
      }

      setErrors(newErrors);

      if (filesToUpload.length === 0) {
        return;
      }

      if (storeFile) privateUploadInFlight.current = true;
      onUploadingChange?.(true);
      try {
        // Upload files in parallel
        const uploadPromises = filesToUpload.map(async (file) => {
          try {
            const result = await uploadFile(file);
            if (result && result.type !== "document" && mediaEnabled && saveUploads) {
              try {
                await mediaService.save(file, result.url);
              } catch {
                setErrors((prev) => [...prev, copy("Attached to the post, but saving to Media failed.")]);
              }
            }
            return result;
          } catch (error) {
            logClientError(error, "Failed to upload media file", { filename: file.name, size: file.size });
            setErrors((prev) => [
              ...prev,
              copy("Failed to upload {{filename}}: {{reason}}", {
                filename: file.name,
                reason: error instanceof Error ? error.message : copy("Unknown error"),
              }),
            ]);
            return null;
          }
        });

        const results = await Promise.all(uploadPromises);
        const successfulUploads = results.filter((r): r is MediaFile => r !== null);

        if (successfulUploads.length > 0) {
          appendMedia(successfulUploads);
        }
      } finally {
        privateUploadInFlight.current = false;
        onUploadingChange?.(false);
      }
    },
    [
      media,
      partnerImporting,
      mediaEnabled,
      mediaService,
      saveUploads,
      uploading.length,
      maxFiles,
      appendMedia,
      uploadFile,
      validateFile,
      copy,
      onUploadingChange,
      storeFile,
    ],
  );

  useImperativeHandle(ref, () => ({ processFiles }), [processFiles]);

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      fileInputRef.current?.click();
    }
  };

  const handleFileInput = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (files) {
      processFiles(files);
    }
    // Reset input value to allow selecting the same file again
    event.target.value = "";
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);

    if (e.dataTransfer.files) {
      processFiles(e.dataTransfer.files);
    }
  };

  const removeMedia = (id: string) => {
    onMediaChange(media.filter((m) => m.id !== id));
    setErrors([]); // Clear errors when removing files
  };

  const updateDocumentTitle = (id: string, title: string) => {
    onMediaChange(media.map((m) => (m.id === id ? { ...m, title: title || undefined } : m)));
  };

  const formatFileSize = (bytes: number) => {
    if (bytes === 0) return copy("{{count, number}} bytes", { count: 0 });
    const k = 1024;
    const sizes = ["bytes", "KiB", "MiB", "GiB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return i === 0
      ? copy("{{count, number}} bytes", { count: bytes })
      : new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(bytes / Math.pow(k, i)) + " " + sizes[i];
  };

  const isUploading = uploading.length > 0 || partnerImporting;
  const totalFiles = media.length + uploading.length;

  const canAddMore = totalFiles < maxFiles && !isUploading;

  // Upload limits, kept beside the add control instead of on a line of their own.
  const uploadLimitsInfo = (className = "") => (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={copy("Upload limits")}
          className={`text-muted-foreground transition-colors hover:text-foreground ${className}`}>
          <Info className="h-3.5 w-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent>
        <UiCopy
          source="Up to {{size, number}} MiB per file. Platform limits also apply. <part1>Upload limits</part1>"
          values={{ size: Math.round(maxFileSize / (1024 * 1024)) }}
          components={{
            part1: (
              <Link
                href="https://docs.simplepost.social/publishing#upload-limits"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              />
            ),
          }}
        />
      </TooltipContent>
    </Tooltip>
  );

  // Compact add button (shown in grid when there's already media)
  const cannotAddMore = !canAddMore;
  const compactAddButton = (
    <div
      className={`relative aspect-square border border-dashed rounded-lg transition-colors ${
        dragActive ? "border-primary/50 bg-primary/5" : "border-border hover:border-border/80 bg-card"
      } ${cannotAddMore ? "pointer-events-none opacity-50" : ""}`}
      onDragEnter={handleDrag}
      onDragLeave={handleDrag}
      onDragOver={handleDrag}
      onDrop={handleDrop}
      aria-label={copy("Add media")}
      role="button"
      tabIndex={0}
      aria-disabled={cannotAddMore}
      onKeyDown={handleKeyDown}>
      <input
        aria-label={canUploadPdf ? copy("Upload images, videos, or PDF") : copy("Upload images or videos")}
        type="file"
        multiple
        accept={inputAccept}
        onChange={handleFileInput}
        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        disabled={cannotAddMore}
        ref={fileInputRef}
      />
      <div className="flex flex-col items-center justify-center h-full text-center p-2">
        <Upload className={`h-6 w-6 mb-1 ${dragActive ? "text-foreground" : "text-muted-foreground"}`} />
        <p className="text-xs text-muted-foreground">{copy("Add more")}</p>
      </div>
      {uploadLimitsInfo("absolute top-1.5 end-1.5 z-10")}
    </div>
  );

  // Large upload area (shown when no media)
  const largeUploadArea = (
    <div
      className={`relative border border-dashed rounded-xl transition-colors ${
        dragActive ? "border-primary/50 bg-primary/5" : "border-border hover:border-border/80 bg-card"
      } ${isUploading ? "pointer-events-none opacity-75" : ""}`}
      onDragEnter={handleDrag}
      onDragLeave={handleDrag}
      onDragOver={handleDrag}
      onDrop={handleDrop}
      aria-label={copy("Add media")}
      role="button"
      tabIndex={0}
      aria-disabled={isUploading || totalFiles >= maxFiles}
      onKeyDown={handleKeyDown}>
      <input
        aria-label={canUploadPdf ? copy("Upload images, videos, or PDF") : copy("Upload images or videos")}
        type="file"
        id="media-upload"
        multiple
        accept={inputAccept}
        onChange={handleFileInput}
        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        disabled={totalFiles >= maxFiles || isUploading}
        ref={fileInputRef}
      />
      <div className="flex flex-col items-center justify-center p-6 text-center">
        {isUploading ? (
          <Loader2 className="h-8 w-8 mb-3 text-muted-foreground animate-spin" />
        ) : (
          <Upload className={`h-8 w-8 mb-3 ${dragActive ? "text-foreground" : "text-muted-foreground"}`} />
        )}
        <p className="text-sm mb-1">
          {isUploading
            ? copy("Uploading...")
            : dragActive
              ? copy("Drop files here")
              : mediaEnabled
                ? copy("Upload from device")
                : copy("Click to upload or drag and drop")}
        </p>
        <p className="text-xs text-muted-foreground">
          {copy("Images and videos up to {{size, number}} MiB each", {
            size: Math.round(maxFileSize / (1024 * 1024)),
          })}{" "}
        </p>
        <p className="text-xs text-muted-foreground mt-1">
          {isUploading
            ? copy("{{count, number}}/{{limit, number}} files (uploading)", { count: totalFiles, limit: maxFiles })
            : copy("{{count, number}}/{{limit, number}} files selected", { count: totalFiles, limit: maxFiles })}
        </p>
      </div>
    </div>
  );

  // Strip upload area — used in compact mode when there's no media yet
  const stripUploadArea = (
    <div
      className={`${mediaAddStripClassName} ${
        dragActive ? "border-primary/50 bg-primary/5" : "border-border hover:border-border/80"
      } ${isUploading ? "pointer-events-none opacity-75" : "cursor-pointer"}`}
      onDragEnter={handleDrag}
      onDragLeave={handleDrag}
      onDragOver={handleDrag}
      onDrop={handleDrop}
      aria-label={copy("Add media")}
      role="button"
      tabIndex={0}
      onKeyDown={handleKeyDown}>
      <input
        aria-label={canUploadPdf ? copy("Upload images, videos, or PDF") : copy("Upload images or videos")}
        type="file"
        multiple
        accept={inputAccept}
        onChange={handleFileInput}
        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        disabled={isUploading}
        ref={fileInputRef}
      />
      {mediaEnabled && !isUploading && !canUploadPdf ? (
        <span className="text-xs">{copy("Upload from device")}</span>
      ) : (
        <MediaAddStripLabel uploading={isUploading} allowPdf={canUploadPdf} />
      )}
    </div>
  );

  const partnerButton = mediaEnabled ? (
    <Button type="button" size="sm" variant="outline" disabled={!canAddMore} onClick={() => setLibraryOpen(true)}>
      {copy("Choose from Media")}
    </Button>
  ) : !storeFile && userId ? (
    <PartnerLibraryButton disabled={!canAddMore} open={() => setLibraryOpen(true)} />
  ) : null;
  const addMediaRow = (
    <div className={mediaEnabled ? "flex flex-wrap items-center gap-2" : "flex items-center gap-2"}>
      <div className={mediaEnabled ? "min-w-36 flex-1" : "flex-1 min-w-0"}>{stripUploadArea}</div>
      {partnerButton}
      {uploadLimitsInfo()}
    </div>
  );
  return (
    <div className="space-y-4">
      {libraryOpen && userId && (
        <Picker
          {...(mediaEnabled
            ? {
                postText,
                ...(canUploadPdf
                  ? {
                      attachPdf: (file: File) => {
                        setLibraryOpen(false);
                        void processFiles([file]);
                      },
                    }
                  : {}),
              }
            : {})}
          userId={userId}
          remaining={maxFiles - totalFiles}
          close={() => setLibraryOpen(false)}
          setImporting={(busy) => {
            setPartnerImporting(busy);
            onUploadingChange?.(busy);
          }}
          add={appendMedia}
        />
      )}
      {mediaEnabled && (
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={saveUploads} onChange={(e) => save(e.target.checked)} />
          {copy("Save device uploads to Media")}
        </label>
      )}
      {/* Show upload area when no media and nothing uploading */}
      {media.length === 0 &&
        uploading.length === 0 &&
        (compact ? (
          addMediaRow
        ) : partnerButton ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-40 flex-1">{largeUploadArea}</div>
            {partnerButton}
          </div>
        ) : (
          largeUploadArea
        ))}

      {/* Error Messages */}
      {errors.length > 0 && (
        <div className="border border-destructive/50 bg-destructive/5 rounded p-3">
          <div className="flex items-start gap-2">
            <AlertCircle className="h-4 w-4 text-destructive mt-0.5 flex-shrink-0" />
            <div className="space-y-1">
              {errors.map((error, index) => (
                <p key={index} className="text-sm text-destructive">
                  {error}
                </p>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Media Preview Grid with uploading cards and compact add button */}
      {(media.length > 0 || uploading.length > 0) && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {media.map((file) => (
            <div key={file.id} className="relative group overflow-hidden border border-border rounded-lg">
              <div className="aspect-square bg-muted flex items-center justify-center overflow-hidden relative">
                {file.type === "image" ? (
                  <img
                    src={file.thumbnailUrl || file.url || "/placeholder.svg"}
                    alt={file.altText?.trim() || file.filename}
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      const target = e.target as HTMLImageElement;
                      target.src = "/broken-image.png";
                    }}
                  />
                ) : file.type === "document" ? (
                  <>
                    {file.thumbnailUrl ? (
                      <img
                        src={file.thumbnailUrl}
                        alt={file.title || file.filename}
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          const target = e.target as HTMLImageElement;
                          target.src = "/broken-image.png";
                        }}
                      />
                    ) : (
                      <div className="flex flex-col items-center justify-center gap-1.5 p-3 text-center">
                        <FileText className="h-8 w-8 text-muted-foreground" />
                        <span className="text-[11px] font-medium text-muted-foreground line-clamp-2 break-all">
                          {file.filename}
                        </span>
                      </div>
                    )}
                    <span className="absolute bottom-2 start-2 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                      PDF
                    </span>
                  </>
                ) : (
                  <>
                    {file.thumbnailUrl ? (
                      <img
                        src={file.thumbnailUrl}
                        alt={file.filename}
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          const target = e.target as HTMLImageElement;
                          target.src = "/broken-image.png";
                        }}
                      />
                    ) : (
                      <video
                        src={file.url}
                        className="w-full h-full object-cover"
                        muted
                        playsInline
                        onError={() => {}}
                      />
                    )}
                    <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                      <Video className="h-8 w-8 text-white drop-shadow-lg" />
                    </div>
                  </>
                )}
              </div>

              {/* File Info Overlay */}
              <div className="absolute bottom-0 left-0 right-0 bg-black/70 text-white p-2 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
                <p className="text-xs truncate">{file.filename}</p>
                <p className="text-xs text-gray-300">{formatFileSize(file.size)}</p>
              </div>

              {/* Remove Button */}
              <Button
                type="button"
                variant="destructive"
                size="sm"
                aria-label={copy("Remove {{filename}}", { filename: file.filename })}
                className="absolute top-2 end-2 h-6 w-6 p-0 sm:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 transition-opacity"
                onClick={() => removeMedia(file.id)}>
                <X className="h-3 w-3" />
              </Button>

              {/* File Type Icon */}
              <div className="absolute top-2 start-2 opacity-75">
                {file.type === "image" ? (
                  <ImageIcon className="h-3 w-3 text-white drop-shadow-sm" />
                ) : file.type === "document" ? (
                  <FileText className="h-3 w-3 text-white drop-shadow-sm" />
                ) : (
                  <Video className="h-3 w-3 text-white drop-shadow-sm" />
                )}
              </div>
            </div>
          ))}

          {/* Uploading cards with circular progress */}
          {uploading.map((file) => (
            <div key={file.id} className="relative overflow-hidden border border-border rounded-lg">
              <div className="aspect-square bg-muted/50 flex items-center justify-center">
                <CircularProgress progress={file.progress} type={file.type} />
              </div>
              <div className="absolute bottom-0 left-0 right-0 bg-black/70 text-white p-2">
                <p className="text-xs truncate">{file.filename}</p>
              </div>
            </div>
          ))}

          {/* Compact add button at the end of the grid */}
          {canAddMore && (partnerButton ? <div className="col-span-full">{addMediaRow}</div> : compactAddButton)}
        </div>
      )}

      {/* LinkedIn PDF carousel title editor */}
      {media
        .filter((file) => file.type === "document")
        .map((file) => (
          <div key={`title-${file.id}`} className="space-y-1.5">
            <label htmlFor={`document-title-${file.id}`} className="block text-xs font-medium text-muted-foreground">
              {copy("Carousel title")}
            </label>
            <Input
              id={`document-title-${file.id}`}
              type="text"
              maxLength={400}
              value={file.title ?? ""}
              onChange={(event) => updateDocumentTitle(file.id, event.target.value)}
              placeholder={file.filename.replace(/\.pdf$/i, "") || copy("Document title")}
              className="h-8 text-sm"
            />
          </div>
        ))}
    </div>
  );
});
