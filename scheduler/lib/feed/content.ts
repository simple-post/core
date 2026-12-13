import type { AddFeedPostInput } from "./schemas";
import type { PostPreviewData, PreviewEmbeddedPost, PreviewMedia } from "@simple-post/preview-react";

/** Stored in FeedItem.content. It mirrors the agent's input, minus platform references. */
export interface FeedContent {
  author: AddFeedPostInput["author"];
  text: string;
  media?: AddFeedPostInput["media"];
  thread?: AddFeedPostInput["thread"];
  replyTo?: AddFeedPostInput["replyTo"];
  quote?: AddFeedPostInput["quote"];
}

type Author = FeedContent["author"];
type Media = NonNullable<FeedContent["media"]>[number];
type Embedded = NonNullable<FeedContent["quote"]>;
type Parent = NonNullable<FeedContent["replyTo"]>[number];

export function feedContent(input: AddFeedPostInput): FeedContent {
  return {
    author: input.author,
    text: input.text,
    ...(input.media?.length ? { media: input.media } : {}),
    ...(input.thread?.length ? { thread: input.thread } : {}),
    ...(input.replyTo?.length ? { replyTo: input.replyTo } : {}),
    ...(input.quote ? { quote: input.quote } : {}),
  };
}

function previewAccount(author: Author, platform: string) {
  return {
    platform,
    displayName: author.displayName ?? null,
    username: author.username ?? null,
    profilePicture: author.profilePictureUrl ?? null,
  };
}

function previewMedia(media: Media[] | undefined): PreviewMedia[] {
  return (media ?? []).map((file) => ({
    type: file.type,
    url: file.url,
    thumbnailUrl: file.thumbnailUrl ?? null,
    width: file.width,
    height: file.height,
    alt: file.alt,
  }));
}

function previewEmbedded(post: Embedded | Parent, platform: string): PreviewEmbeddedPost {
  return {
    account: previewAccount(post.author, platform),
    message: post.text,
    media: previewMedia(post.media),
    publishedAt: post.publishedAt,
    unavailable: post.unavailable,
    ...("quote" in post && post.quote ? { quote: previewEmbedded(post.quote, platform) } : {}),
  };
}

/** Renders a stored Feed post as the original platform shows it. */
export function feedPreviewData(
  item: { platform: string; publishedAt: string | Date; content: FeedContent },
  options: { locale?: string; theme?: "dark" | "light" } = {},
): PostPreviewData {
  const { content, platform } = item;
  return {
    platform,
    locale: options.locale,
    theme: options.theme,
    account: previewAccount(content.author, platform),
    message: content.text,
    media: previewMedia(content.media),
    thread: content.thread?.map((part) => ({ message: part.text, media: previewMedia(part.media) })),
    replyTo: content.replyTo?.map((post) => previewEmbedded(post, platform)),
    quote: content.quote ? previewEmbedded(content.quote, platform) : undefined,
    publishedAt: item.publishedAt,
    threadLayout: "expand",
  };
}
