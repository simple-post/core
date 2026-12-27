import { useId, useState, type Ref } from "react";

import { Feature } from "@prisma/client";
import { Link2, X } from "lucide-react";

import { MediaUpload, type MediaUploadHandle } from "@/components/media-upload";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MediaAddStripLabel, mediaAddStripClassName } from "@/components/visual/media-add-strip";
import { useFeatures } from "@/hooks/use-features";
import { useUiTranslation } from "@/lib/i18n/client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";
import type { MediaFile } from "@/types";

export function EditorMedia({
  media,
  uploadRef,
  onChange,
  onImport,
  upload,
  onUploadingChange,
  allowPdf = false,
}: {
  media: MediaFile[];
  uploadRef?: Ref<MediaUploadHandle>;
  onChange: (media: MediaFile[]) => void;
  onImport: (url: string) => Promise<void>;
  upload?: (file: File) => Promise<MediaFile>;
  onUploadingChange?: (busy: boolean) => void;
  allowPdf?: boolean;
}) {
  const id = useId();
  const { t } = useUiTranslation();
  const { copy } = useUiCopy();
  const pdfEnabled = useFeatures().hasFeature(Feature.BIGBANG);
  const [expanded, setExpanded] = useState(false);
  const [url, setUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  async function addMedia() {
    setUploading(true);
    setError("");
    try {
      await onImport(url.trim());
      setUrl("");
      setExpanded(false);
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : String(error_));
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="space-y-2">
      {upload ? (
        <MediaUpload
          ref={uploadRef}
          media={media}
          onMediaChange={onChange}
          storeFile={upload}
          onUploadingChange={onUploadingChange}
          pdfEnabled={pdfEnabled}
          allowPdf={allowPdf}
          compact
        />
      ) : (
        media.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {media.map((file) => (
              <div key={file.id} className="group relative overflow-hidden rounded-lg border border-border">
                <div className="aspect-square bg-muted">
                  {file.type === "video" && !file.thumbnailUrl ? (
                    <video src={file.url} muted playsInline preload="metadata" className="size-full object-cover" />
                  ) : file.type === "document" && !file.thumbnailUrl ? (
                    <div className="flex size-full items-center justify-center text-xs font-semibold uppercase text-muted-foreground">
                      PDF
                    </div>
                  ) : (
                    <img
                      src={file.thumbnailUrl || file.url}
                      alt={file.altText?.trim() || file.filename}
                      className="size-full object-cover"
                    />
                  )}
                </div>
                <Button
                  variant="destructive"
                  size="sm"
                  className="absolute top-2 end-2 h-6 w-6 p-0 sm:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                  aria-label={copy("Remove {{filename}}", { filename: file.filename })}
                  disabled={uploading}
                  onClick={() => onChange(media.filter((item) => item.id !== file.id))}>
                  <X className="h-3 w-3" />
                </Button>
              </div>
            ))}
          </div>
        )
      )}
      <button
        type="button"
        className={cn(mediaAddStripClassName, "w-full border-border hover:border-border/80")}
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        disabled={uploading}
        onClick={() => setExpanded(!expanded)}>
        {upload ? (
          <>
            <Link2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="text-xs text-muted-foreground">{t("mediaUrl")}</span>
          </>
        ) : (
          <MediaAddStripLabel uploading={uploading} allowPdf={allowPdf} />
        )}
      </button>
      {expanded && (
        <div id={id} className="space-y-2">
          <Label htmlFor={id + "-url"}>{t("mediaUrl")}</Label>
          <div className="flex flex-wrap gap-2">
            <Input
              id={id + "-url"}
              type="url"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://…"
              disabled={uploading}
              className="min-w-36 flex-1"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!url.trim() || uploading}
              onClick={() => void addMedia()}>
              {t("importMedia")}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t("importChatMedia")}</p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
