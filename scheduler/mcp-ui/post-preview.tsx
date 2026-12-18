import { useEffect, useState } from "react";

import { type PostPreviewData, type PreviewPlatform } from "@simple-post/preview-react";
import { createRoot } from "react-dom/client";

import { UiLocaleProvider } from "../lib/i18n/client";

import { PreviewSwitcher } from "./preview-switcher";
import { useMcpToolData } from "./use-mcp-tool-data";
import "./post-preview.css";

type RenderedPreview = {
  accountId: string;
  platform: PreviewPlatform;
  platformLabel: string;
  accountLabel: string;
  placement?: "post" | "story" | "both";
  data: Omit<PostPreviewData, "previewDate"> & { previewDate: string };
};

type PostPreviewToolData = {
  kind: "post_preview";
  postId: string | null;
  status: "preview" | "draft" | "scheduled" | "pending" | "published" | "failed";
  scheduledFor: string | null;
  message: string;
  previews: RenderedPreview[];
  summary: {
    accountCount: number;
    platformCount: number;
    mediaCount: number;
    threadSegmentCount: number;
  };
};

function PostPreviewApp() {
  const { data, error, toolError, locale, messages, t } =
    useMcpToolData<PostPreviewToolData>("SimplePost Post Preview");
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const copy = (source: string) => messages[source] ?? source;
  const appBaseUrl = document.querySelector<HTMLMetaElement>('meta[name="simplepost-base-url"]')?.content;
  const logoUrl = appBaseUrl ? new URL("/simplepost-logo.png", appBaseUrl).toString() : null;

  useEffect(() => {
    if (data && !data.previews.some((preview) => preview.accountId === selectedAccountId)) {
      setSelectedAccountId(data.previews[0]?.accountId ?? null);
    }
  }, [data, selectedAccountId]);

  if (toolError || (error && !data)) {
    return <div className="preview-state error-card">{error?.message ?? toolError}</div>;
  }
  if (!data) {
    return <div className="preview-state">{t("buildPreviews")}</div>;
  }

  return (
    <UiLocaleProvider locale={locale} messages={messages}>
      <main className="preview-app">
        <header className="preview-brand">
          {logoUrl ? <img src={logoUrl} alt="" /> : <span className="brand-fallback">SP</span>}
          <strong>SimplePost</strong>
          <span>{t("preview")}</span>
        </header>

        <section className="preview-content" aria-label={t("postPreview")}>
          <PreviewSwitcher
            items={data.previews.map((preview) => ({
              id: preview.accountId,
              platform: preview.platform,
              platformLabel: preview.platformLabel,
              accountLabel:
                preview.placement === "story"
                  ? preview.accountLabel + " · " + copy("Story only")
                  : preview.placement === "both"
                    ? preview.accountLabel +
                      " · " +
                      (preview.platform === "instagram"
                        ? copy(
                            (preview.data.media ?? []).length > 0 &&
                              (preview.data.media ?? []).every((item) => item.type === "image")
                              ? "Feed and Story"
                              : "Reel and Story",
                          )
                        : copy("Page video and Story"))
                    : preview.accountLabel,
              data: { ...preview.data, threadLayout: "scroll", previewDate: new Date(preview.data.previewDate) },
            }))}
            selectedId={selectedAccountId}
            onSelect={setSelectedAccountId}
          />
        </section>
      </main>
    </UiLocaleProvider>
  );
}

export function mountPostPreviewWidget() {
  const rootElement = document.querySelector("#root");
  if (!rootElement) throw new Error("SimplePost post preview root element is missing.");
  createRoot(rootElement).render(<PostPreviewApp />);
}
