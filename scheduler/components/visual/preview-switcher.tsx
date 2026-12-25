"use client";

import { type ReactNode, useEffect, useId, useRef } from "react";

import { PostPreview, type PostPreviewData } from "@simple-post/preview-react";

import { useUiTranslation } from "@/lib/i18n/client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { attributionPreview } from "@/lib/posts/attribution-preview";

import { PlatformIcon } from "../platform-icon";

import "./preview-switcher.css";

export type PreviewItem = {
  id: string;
  platform: string;
  platformLabel: string;
  accountLabel: string;
  data?: PostPreviewData;
  customPreview?: ReactNode;
  accessibleLabel?: string;
};

/** Shared by scheduled-post review and the live editor. */
export function PreviewSwitcher({
  items,
  selectedId,
  onSelect,
}: {
  items: PreviewItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const { locale, t } = useUiTranslation();
  const id = useId();
  const tabs = useRef<HTMLDivElement>(null);
  const activeIndex = Math.max(
    0,
    items.findIndex((item) => item.id === selectedId),
  );
  const active = items[activeIndex];
  const preview = useRef<React.ComponentRef<typeof PostPreview>>(null);
  useEffect(() => {
    // Image errors inside the preview element don't cross its shadow boundary.
    const root = preview.current?.shadowRoot;
    if (!root || !active?.data) return;
    const files = [...(active.data.media ?? []), ...(active.data.thread ?? []).flatMap((t) => t.media ?? [])];
    function recover(event: Event) {
      const image = event.target;
      if (!(image instanceof HTMLImageElement) || image.dataset.recovered) return;
      const file = files.find((f) => f.type === "image" && f.url === image.src);
      if (!file || !image.src.startsWith("https://")) return;
      image.dataset.recovered = "true";
      image.src = file.thumbnailUrl?.startsWith("https://") ? file.thumbnailUrl : image.src;
    }
    root.addEventListener("error", recover, true);
    return () => root.removeEventListener("error", recover, true);
  }, [active]);
  const { copy } = useUiCopy();
  const attribution = attributionPreview(active?.data?.options, copy);
  let panelContent: ReactNode = <p className="preview-empty">{t("selectDestinations")}</p>;
  if (active?.customPreview) {
    panelContent = <div data-testid={`platform-preview-${active.platform}`}>{active.customPreview}</div>;
  } else if (active?.data) {
    panelContent = (
      <div data-testid={`platform-preview-${active.platform}`}>
        <PostPreview ref={preview} key={active.id} data={{ ...active.data, locale }} />
      </div>
    );
  }
  return (
    <div className="simplepost-preview">
      <div
        ref={tabs}
        className="platform-switcher"
        role="tablist"
        aria-label={t("previewPlatform")}
        onKeyDown={(event) => {
          if (items.length === 0) return;
          let index: number;
          const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
          switch (
            rtl && event.key === "ArrowLeft"
              ? "ArrowRight"
              : rtl && event.key === "ArrowRight"
                ? "ArrowLeft"
                : event.key
          ) {
            case "ArrowRight":
            case "ArrowDown": {
              index = (activeIndex + 1) % items.length;
              break;
            }
            case "ArrowLeft":
            case "ArrowUp": {
              index = (activeIndex + items.length - 1) % items.length;
              break;
            }
            case "Home": {
              index = 0;
              break;
            }
            case "End": {
              index = items.length - 1;
              break;
            }
            default: {
              return;
            }
          }
          event.preventDefault();
          onSelect(items[index].id);
          tabs.current?.querySelectorAll<HTMLButtonElement>("button")[index]?.focus();
        }}>
        {items.map((item, index) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`${id}-tab-${index}`}
            data-platform={item.platform}
            aria-selected={index === activeIndex}
            aria-controls={`${id}-panel`}
            aria-label={
              item.accessibleLabel ?? t("previewAccount", { platform: item.platformLabel, account: item.accountLabel })
            }
            data-testid={`preview-platform-${item.platform}`}
            title={`${item.platformLabel} · ${item.accountLabel}`}
            tabIndex={index === activeIndex ? 0 : -1}
            onClick={() => onSelect(item.id)}>
            <PlatformIcon platform={item.platform} className="platform-logo" />
            {index === activeIndex && <span className="text-xs font-medium wrap-anywhere">{item.platformLabel}</span>}
          </button>
        ))}
      </div>
      <div
        id={`${id}-panel`}
        className="preview-frame"
        data-testid="post-preview-frame"
        role="tabpanel"
        aria-labelledby={active ? `${id}-tab-${activeIndex}` : undefined}>
        {panelContent}
        {attribution.length > 0 && (
          <ul aria-label={copy("Tags and mentions")} className="preview-attribution">
            {attribution.map((line, i) => (
              <li key={i}>
                <bdi>{line}</bdi>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
