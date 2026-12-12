"use client";

import { createElement, useId, useRef, type ReactNode } from "react";

import { normalizePreviewPlatform } from "@simple-post/preview";
import { PostPreview, type PostPreviewData } from "@simple-post/preview-react";
import { parseWordPressMarkdown, type WordPressNode } from "@simple-post/sdk/validation";
import { lemmyTitle } from "@simple-post/sdk/validation";

import { useUiTranslation } from "@/lib/i18n/client";

import { PlatformIcon } from "../platform-icon";

import "./preview-switcher.css";

// New publishers can be enabled before the separate visual renderer supports them.
export type SwitcherData = Omit<PostPreviewData, "platform" | "account"> & {
  platform: string;
  account: Omit<PostPreviewData["account"], "platform"> & { platform: string };
};

function wordpressElement(node: WordPressNode, index: number): ReactNode {
  if (typeof node === "string") return node;
  const props = {
    key: index,
    ...(node.href && { href: node.href, target: "_blank", rel: "noopener noreferrer" }),
    ...(node.start !== undefined && { start: node.start }),
  };
  return createElement(
    node.tag,
    props,
    node.children.length > 0 ? node.children.map((child, key) => wordpressElement(child, key)) : undefined,
  );
}

function PreviewBody({ data, locale }: { data: SwitcherData; locale: PostPreviewData["locale"] }) {
  const platform = normalizePreviewPlatform(data.platform);
  if (platform) return <PostPreview data={{ ...data, platform, account: { ...data.account, platform }, locale }} />;
  const lemmy = data.platform === "lemmy";
  const options = data.options ?? {};
  const title = lemmy
    ? lemmyTitle({ text: data.message }, { title: typeof options.title === "string" ? options.title : undefined })
    : options.title;
  const altText = lemmy && typeof options.altText === "string" ? options.altText : undefined;
  const renderFile = (file: NonNullable<SwitcherData["media"]>[number]) =>
    file.type === "video" ? (
      <video
        key={file.id}
        style={{ maxWidth: "100%" }}
        src={file.url}
        poster={file.thumbnailUrl ?? undefined}
        controls
        preload="metadata"
      />
    ) : (
      <img
        key={file.id}
        style={{ maxWidth: "100%" }}
        src={file.url}
        alt={altText ?? file.filename ?? ""}
        loading="lazy"
      />
    );
  return (
    <article style={{ padding: 16, overflowWrap: "anywhere" }}>
      <strong>{data.account.displayName}</strong>
      {lemmy && options.sensitive === true && <span> · NSFW</span>}
      {typeof title === "string" && title && <h3>{title}</h3>}
      {lemmy && typeof options.link === "string" && <p dir="ltr">{options.link}</p>}
      {data.platform === "wordpress" && data.options?.bodyFormat === "markdown" ? (
        <div dir="auto" className="wordpress-markdown">
          {parseWordPressMarkdown(data.message ?? "").map((child, key) => wordpressElement(child, key))}
        </div>
      ) : (
        <p dir="auto" style={{ whiteSpace: "pre-wrap" }}>
          {data.message}
        </p>
      )}
      {data.media?.map(renderFile)}
      {data.platform === "slack" &&
        data.thread?.map((segment, index) => (
          <blockquote
            key={index}
            style={{ paddingInlineStart: 12, marginInline: 0, borderInlineStart: "2px solid currentColor" }}>
            <p dir="auto" style={{ whiteSpace: "pre-wrap" }}>
              {segment.message}
            </p>
            {segment.media?.map(renderFile)}
          </blockquote>
        ))}
    </article>
  );
}

export type PreviewItem = {
  id: string;
  platform: string;
  platformLabel: string;
  accountLabel: string;
  data?: SwitcherData;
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
          switch (event.key) {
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
          </button>
        ))}
      </div>
      <div
        id={`${id}-panel`}
        className="preview-frame"
        data-testid="post-preview-frame"
        role="tabpanel"
        aria-labelledby={active ? `${id}-tab-${activeIndex}` : undefined}>
        {active?.data ? (
          <div data-testid={`platform-preview-${active.platform}`}>
            <PreviewBody key={active.id} data={active.data} locale={locale} />
          </div>
        ) : (
          <p className="preview-empty">{t("selectDestinations")}</p>
        )}
      </div>
    </div>
  );
}
