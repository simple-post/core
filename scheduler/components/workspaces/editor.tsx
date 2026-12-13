import { useRef, useState, type ComponentProps, type ReactNode } from "react";

import {
  isQuoteCapablePlatform,
  isRepostCapablePlatform,
  isThreadCapablePlatform,
} from "@simple-post/sdk/platform-names";

import { AccountRowPicker } from "@/components/account-row-picker";
import { ComposerColumns } from "@/components/composer-columns";
import { PlatformIconBadge } from "@/components/platform-icons";
import { PostContentEditorFields, type PostContentEditorProps } from "@/components/post-content-editor-fields";
import { ScheduleDateTimePicker } from "@/components/schedule-date-time-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { normalizePlatformId } from "@/components/visual/platforms";
import { SectionLink as Link } from "@/components/visual/section-link";
import type { AccountOptionsComponent } from "@/features/platform-options/account-options";
import { VideoPlacement } from "@/features/platform-options/video-placement";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { WEB_UPLOAD_MAX_BYTES, WEB_UPLOAD_MAX_FILES } from "@/lib/media-limits";
import { preferredPostAccountIds, rememberPostAccountIds } from "@/lib/posting/account-selection";
import type { Variant } from "@/lib/workspaces/contracts";

import { WorkspacePreview, variantMedia, workspaceFileUrl, workspaceMedia, workspaceThread } from "./preview";
import {
  localTime,
  platformName,
  platforms,
  variantKey,
  workspaceAccountForVariant,
  type FileInfo,
  type Item,
  type Run,
  type Workspace,
} from "./types";
import { workspaceHref } from "./workspace-href";

function freshVariant(platform: Variant["platform"], accounts: Workspace["accounts"]): Variant {
  const matches = accounts.filter((account) => normalizePlatformId(account.platform) === platform);
  return {
    platform,
    caption: "",
    accountId: matches.length === 1 ? matches[0].id : null,
    destination: null,
    fileIds: [],
    options: {},
  };
}
export function PostEditor({
  workspace: w,
  post,
  run,
  close,
  plannedDay,
  uploadFile,
  onPreviewFile,
  renderAccountOptions,
  ContentEditor = PostContentEditorFields,
}: {
  workspace: Workspace;
  post?: Item;
  run: Run;
  close: () => void;
  plannedDay?: Date;
  uploadFile: (file: File) => Promise<FileInfo>;
  onPreviewFile?: (id: string) => void;
  ContentEditor?: (props: PostContentEditorProps) => ReactNode;
  renderAccountOptions?: (props: ComponentProps<typeof AccountOptionsComponent>) => ReactNode;
}) {
  const { copy } = useUiCopy();
  const [baseRevision] = useState(post?.revision);
  const connectedPlatforms = platforms.filter((platform) =>
    w.accounts.some((account) => normalizePlatformId(account.platform) === platform),
  );
  const [variants, setVariants] = useState<Variant[]>(() => {
    if (post) return post.variants;

    const firstPlatform = connectedPlatforms[0] ?? "instagram";
    const eligiblePlatforms = new Set<string>(connectedPlatforms);
    const accounts = w.accounts.filter((account) => eligiblePlatforms.has(normalizePlatformId(account.platform)));
    const accountIds = preferredPostAccountIds(accounts, w.member.userId, w.id);
    if (accountIds === undefined) return [freshVariant(firstPlatform, accounts)];
    if (accountIds.length === 0) return [{ ...freshVariant(firstPlatform, accounts), accountId: null }];

    return accountIds.flatMap((id) => {
      const account = accounts.find((candidate) => candidate.id === id);
      const platform = connectedPlatforms.find(
        (candidate) => candidate === normalizePlatformId(account?.platform ?? ""),
      );
      if (!account || !platform) return [];
      return [
        {
          ...freshVariant(platform, accounts),
          accountId: account.id,
          destination: {
            label: account.displayName || account.username || platformName[platform],
            platformAccountId: account.platformAccountId,
          },
        },
      ];
    });
  });
  const deselectedVariants = useRef<Record<string, Variant>>({});
  const [newFiles, setNewFiles] = useState<FileInfo[]>([]);
  const files = [...w.files, ...newFiles.filter((file) => !w.files.some((saved) => saved.id === file.id))];
  const [uploads, setUploads] = useState<Record<string, boolean>>({});
  const uploading = Object.values(uploads).some(Boolean);
  const [activeId, setActiveId] = useState(variants[0] && variantKey(variants[0]));
  const active = variants.find((v) => variantKey(v) === activeId) ?? variants[0];
  const key = active ? variantKey(active) : "";
  const media = variantMedia(w.id, files, active);
  const thread = active?.thread ?? [];
  const filesPath = `/api/v1/workspaces/${w.id}/files`;
  const thumbnail = files.find((file) => file.id === active?.thumbnailFileId);
  const optionValues = thumbnail
    ? { ...active?.options, thumbnailUrl: workspaceFileUrl(w.id, thumbnail) }
    : active?.options;
  const ownsConnections = w.member.userId === w.creatorId;
  const accounts = w.accounts.filter((account) => normalizePlatformId(account.platform) === active?.platform);
  const selectedAccount = active ? workspaceAccountForVariant(accounts, active) : undefined;
  const optionAccount = selectedAccount ? { ...selectedAccount, email: null } : undefined;
  const availableFiles = files.filter((file) => !active?.fileIds.includes(file.id));
  const draftChoices =
    connectedPlatforms.length === 0 ? platforms : variants.filter((v) => !v.accountId).map((v) => v.platform);
  const destinations: Array<{
    id: string;
    platform: Variant["platform"];
    label: string;
    accessibleLabel: string;
    accountId: string | null;
    destination: Variant["destination"];
  }> = [
    ...w.accounts.flatMap((account) => {
      const platform = platforms.find((value) => value === normalizePlatformId(account.platform));
      if (!platform) return [];
      const label = account.displayName || account.username || platformName[platform];
      const pickerLabel = account.displayName && account.username ? `${label} · ${account.username}` : label;
      return [
        {
          id: account.id,
          platform,
          label: pickerLabel,
          accessibleLabel: `${platformName[platform]} · ${pickerLabel}`,
          accountId: account.id,
          destination: { label, platformAccountId: account.platformAccountId },
        },
      ];
    }),
    ...draftChoices.map((platform) => ({
      id: `draft:${platform}`,
      platform,
      label: connectedPlatforms.length > 0 ? `${platformName[platform]} · Account needed` : platformName[platform],
      accessibleLabel: `${platformName[platform]} draft`,
      accountId: null,
      destination: null,
    })),
  ];
  for (const variant of variants) {
    if (variant.accountId && !workspaceAccountForVariant(w.accounts, variant)) {
      const label = variant.destination?.label ?? platformName[variant.platform];
      destinations.push({
        id: variantKey(variant),
        platform: variant.platform,
        label,
        accessibleLabel: label,
        accountId: variant.accountId,
        destination: variant.destination,
      });
    }
  }
  const selectedDestinations = variants.map((variant) => variantKey(variant));
  const [quotePostId, setQuotePostId] = useState(post?.quotePostId ?? "");
  const [repost, setRepost] = useState(post?.repost ?? { enabled: false, delayHours: 12 });
  const quoteSources = w.posts.flatMap(
    (item) =>
      item.reviews
        .find((review) => review.id === item.currentReviewId)
        ?.deliveries.filter(
          (delivery) =>
            ["scheduled", "published"].includes(delivery.status) &&
            delivery.accounts.some((account) =>
              variants.some(
                (variant) =>
                  normalizePlatformId(account.platform) === variant.platform &&
                  isQuoteCapablePlatform(variant.platform),
              ),
            ),
        )
        .map((delivery) => ({ id: delivery.id, title: item.title })) ?? [],
  );
  const canRepost = variants.some((variant) => isRepostCapablePlatform(variant.platform));
  const currentReview = post?.reviews.find((review) => review.id === post.currentReviewId);
  const [initialPlan] = useState(() => {
    if (post) return localTime(post.plannedAt);
    const next = new Date(Date.now() + 3_600_000);
    const day = new Date(plannedDay ?? Date.now() + 86_400_000);
    day.setHours(next.getHours(), next.getMinutes(), 0, 0);
    if (plannedDay && day < new Date() && day.toDateString() === new Date().toDateString())
      return localTime(next.toISOString());
    return localTime(day.toISOString());
  });
  const [date, setDate] = useState(initialPlan.split("T")[0]);
  const [time, setTime] = useState(initialPlan.split("T")[1]);
  const planned = date + "T" + time;
  const validDate = Number.isFinite(Date.parse(planned)) ? new Date(planned) : undefined;
  function selectDestinations(next: Variant[]) {
    setVariants(next);
    if (!post)
      rememberPostAccountIds(
        next.flatMap((variant) => (variant.accountId ? [variant.accountId] : [])),
        w.member.userId,
        w.id,
      );
  }
  function patch(id: string, change: Partial<Variant>) {
    setVariants((list) => list.map((v) => (variantKey(v) === id ? { ...v, ...change } : v)));
  }
  function setUpload(id: string, active: boolean) {
    setUploads((previous) => (Boolean(previous[id]) === active ? previous : { ...previous, [id]: active }));
  }
  function patchThread(index: number, update: Partial<NonNullable<Variant["thread"]>[number]>) {
    patch(key, { thread: thread.map((segment, i) => (i === index ? { ...segment, ...update } : segment)) });
  }
  function changeOptions(options: Record<string, Record<string, unknown> | undefined>) {
    if (!active?.accountId) return;
    const next = { ...options[active.accountId] } as Variant["options"];
    const thumbnailUrl = next.thumbnailUrl;
    const thumbnailFileId =
      files.find((file) => file.url && file.url === thumbnailUrl)?.id ??
      (thumbnailUrl?.startsWith(filesPath + "/") ? thumbnailUrl.slice(filesPath.length + 1) : null);
    if (thumbnailFileId) delete next.thumbnailUrl;
    patch(key, { options: next, thumbnailFileId });
  }
  async function storeThumbnail(file: File) {
    const uploadKey = key + ":thumbnail";
    setUpload(uploadKey, true);
    try {
      const thumbnail = await storeFile(file);
      return thumbnail.url;
    } finally {
      setUpload(uploadKey, false);
    }
  }
  async function storeFile(file: File) {
    const info = await uploadFile(file);
    setNewFiles((list) => [...list, info]);
    return workspaceMedia(w.id, info, file.size);
  }
  return (
    <ComposerColumns>
      <form
        className="space-y-6"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!validDate) return;
          const data = new FormData(e.currentTarget);
          const value = (k: string) => String(data.get(k) ?? "");
          const fields = {
            title: post?.deliveredAt
              ? post.title
              : value("title").trim() ||
                variants
                  .find((v) => v.caption.trim())
                  ?.caption.trim()
                  .slice(0, 80) ||
                "Untitled post",
            plannedAt: post && (post.deliveredAt || planned === initialPlan) ? post.plannedAt : validDate.toISOString(),
            dueAt: value("due") ? new Date(value("due")).toISOString() : null,
            ownerId: value("owner") || null,
            quotePostId: quotePostId || null,
            repost: repost.enabled ? repost : null,
            variants,
          };
          const saved = await run(
            post
              ? { action: "edit", postId: post.id, revision: baseRevision!, ...fields }
              : { action: "createPost", ...fields },
          );
          if (saved) {
            if (post) close();
            else
              rememberPostAccountIds(
                variants.flatMap((variant) => (variant.accountId ? [variant.accountId] : [])),
                w.member.userId,
                w.id,
              );
          }
        }}>
        <fieldset disabled={!!post?.deliveredAt || uploading} className="min-w-0 space-y-4">
          <div className="space-y-2">
            <h2 className="text-sm font-semibold">
              {connectedPlatforms.length > 0 ? copy("Workspace accounts") : copy("Draft channels")}
            </h2>
            <AccountRowPicker
              compact
              title={connectedPlatforms.length > 0 ? copy("Workspace accounts") : copy("Draft channels")}
              selectedIds={selectedDestinations}
              items={destinations.map((destination) => ({
                ...destination,
                avatar: <PlatformIconBadge platform={destination.platform} />,
              }))}
              onToggle={(id) => {
                const destination = destinations.find((entry) => entry.id === id);
                if (!destination) return;
                const { platform, accountId, destination: identity } = destination;
                const previous = variants.find((variant) => variantKey(variant) === id);
                if (previous) {
                  deselectedVariants.current[id] = previous;
                  selectDestinations(variants.filter((v) => variantKey(v) !== id));
                  return;
                }
                const placeholder = variants.find((variant) => variant.platform === platform && !variant.accountId);
                if (accountId && placeholder) {
                  selectDestinations(
                    variants.map((variant) =>
                      variant === placeholder ? { ...variant, accountId, destination: identity } : variant,
                    ),
                  );
                } else {
                  const draft = deselectedVariants.current[id] ?? {
                    ...freshVariant(platform, w.accounts),
                    caption: active?.caption ?? "",
                    fileIds: active?.fileIds ?? [],
                  };
                  selectDestinations([...variants, { ...draft, accountId, destination: identity }]);
                }
                setActiveId(id);
              }}
            />
          </div>
          {active && (
            <div className="space-y-4">
              {variants.length > 1 && (
                <Label>
                  {copy("Editing")}
                  <NativeSelect value={key} onChange={(e) => setActiveId(e.target.value)}>
                    {variants.map((v) => (
                      <option key={variantKey(v)} value={variantKey(v)}>
                        {platformName[v.platform]}
                        {v.destination ? ` · ${v.destination.label}` : ""}
                      </option>
                    ))}
                  </NativeSelect>
                </Label>
              )}
              <ContentEditor
                key={key}
                id="message"
                message={active.caption}
                onMessageChange={(caption) => patch(key, { caption })}
                media={media}
                onMediaChange={(media) => patch(key, { fileIds: media.map((f) => f.id) })}
                uploadProps={{
                  storeFile,
                  maxFileSize: WEB_UPLOAD_MAX_BYTES,
                  onUploadingChange: (busy) => setUpload(key, busy),
                }}
                thread={
                  isThreadCapablePlatform(active.platform)
                    ? {
                        segments: workspaceThread(w.id, files, active),
                        onAdd: () => patch(key, { thread: [...thread, { message: "", fileIds: [] }] }),
                        onRemove: (index) => patch(key, { thread: thread.filter((_, i) => index !== i) }),
                        onMessageChange: (index, message) => patchThread(index, { message }),
                        onMediaChange: (index, segmentMedia) =>
                          patchThread(index, { fileIds: segmentMedia.map((file) => file.id) }),
                        onUploadingChange: (index, busy) => setUpload(`${key}:${index}`, busy),
                      }
                    : undefined
                }
              />
              {!selectedAccount && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-3.5 py-3">
                  <p className="text-sm text-muted-foreground">
                    {accounts.length > 0
                      ? copy("Select a workspace account for {{platform}} above.", {
                          platform: platformName[active.platform],
                        })
                      : ownsConnections
                        ? copy("Connect a {{platform}} account to publish from this workspace.", {
                            platform: platformName[active.platform],
                          })
                        : copy("Ask the workspace owner to connect a {{platform}} account before publishing.", {
                            platform: platformName[active.platform],
                          })}
                  </p>
                  {accounts.length === 0 && ownsConnections && (
                    <Button variant="outline" size="sm" asChild>
                      <Link href={workspaceHref("/accounts", w.id)}>{copy("Open Accounts")}</Link>
                    </Button>
                  )}
                </div>
              )}
              {optionAccount && (
                <>
                  <VideoPlacement
                    accounts={[optionAccount]}
                    media={media}
                    overrides={{}}
                    options={{ [optionAccount.id]: optionValues }}
                    onChange={changeOptions}
                  />
                  {renderAccountOptions?.({
                    workspaceId: w.id,
                    storeThumbnail,
                    selectedAccountIds: [optionAccount.id],
                    options: { [optionAccount.id]: optionValues },
                    onOptionsChange: changeOptions,
                    media,
                  })}
                </>
              )}
              {active.fileIds.length > 1 && (
                <Label>
                  {copy("Media order")}
                  <NativeSelect
                    value=""
                    onChange={(e) => {
                      const id = e.target.value;
                      const ids = active.fileIds.filter((key) => key !== id);
                      patch(key, { fileIds: [id, ...ids] });
                    }}>
                    <option value="">{copy("Move file to first position")}</option>
                    {active.fileIds.slice(1).map((id) => (
                      <option key={id} value={id}>
                        {files.find((f) => f.id === id)?.filename}
                      </option>
                    ))}
                  </NativeSelect>
                </Label>
              )}
              {active.fileIds.length < WEB_UPLOAD_MAX_FILES && availableFiles.length > 0 && (
                <Label className="min-w-0 flex-col items-stretch">
                  {copy("Attach an existing file")}
                  <NativeSelect
                    value=""
                    onChange={(e) => {
                      onPreviewFile?.(e.target.value);
                      patch(key, { fileIds: [...active.fileIds, e.target.value] });
                    }}>
                    <option value="" disabled>
                      {copy("Select file")}
                    </option>
                    {availableFiles.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.filename}
                      </option>
                    ))}
                  </NativeSelect>
                </Label>
              )}
            </div>
          )}
          {quoteSources.length > 0 || quotePostId ? (
            <Label>
              {copy("Quote post")}
              <NativeSelect value={quotePostId} onChange={(event) => setQuotePostId(event.target.value)}>
                <option value="">{copy("No post selected")}</option>
                {quotePostId && !quoteSources.some((source) => source.id === quotePostId) ? (
                  <option value={quotePostId}>{quotePostId}</option>
                ) : null}
                {quoteSources.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.title}
                  </option>
                ))}
              </NativeSelect>
            </Label>
          ) : null}
          {canRepost || repost.enabled ? (
            <div className="space-y-2">
              <Label>
                <input
                  type="checkbox"
                  checked={repost.enabled}
                  onChange={(event) => setRepost({ ...repost, enabled: event.target.checked })}
                />
                {copy("Auto-repost")}
              </Label>
              {repost.enabled ? (
                <Label>
                  {copy("Delay in hours")}
                  <Input
                    type="number"
                    min={1}
                    max={720}
                    required
                    value={repost.delayHours}
                    onChange={(event) => setRepost({ ...repost, delayHours: Number(event.target.value) })}
                  />
                </Label>
              ) : null}
            </div>
          ) : null}
        </fieldset>
        <fieldset disabled={!!post?.deliveredAt} className="space-y-2">
          <legend className="text-sm font-medium">{copy("Planned publication")}</legend>
          {post && initialPlan.slice(0, 10) < localTime(new Date().toISOString()).slice(0, 10) ? (
            <Label>
              <Input
                aria-label={copy("Planned publication date and time")}
                type="datetime-local"
                required
                value={planned}
                onChange={(e) => {
                  const [d, t] = e.target.value.split("T");
                  setDate(d);
                  setTime(t);
                }}
              />
            </Label>
          ) : (
            <ScheduleDateTimePicker
              hideLabel
              scheduledDate={date}
              scheduledTime={time}
              onScheduledDateChange={setDate}
              onScheduledTimeChange={setTime}
            />
          )}
        </fieldset>
        <section className="space-y-4">
          <h2 className="text-sm font-semibold">{copy("Team planning")}</h2>
          <Label className="min-w-0 flex-col items-stretch">
            {copy("Post title (optional)")}
            <Input name="title" maxLength={80} defaultValue={post?.title} disabled={!!post?.deliveredAt} />
          </Label>
          <div className="grid gap-4 sm:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]">
            <Label className="min-w-0 flex-col items-stretch">
              {copy("Owner")}
              <NativeSelect name="owner" defaultValue={post ? (post.ownerId ?? "") : w.member.userId}>
                <option value="">{copy("Unassigned")}</option>
                {w.members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.user.name}
                  </option>
                ))}
              </NativeSelect>
            </Label>
            <Label className="min-w-0 flex-col items-stretch">
              {copy("Internal deadline")}
              <Input type="datetime-local" name="due" defaultValue={post?.dueAt ? localTime(post.dueAt) : ""} />
            </Label>
          </div>
        </section>
        {currentReview && (!currentReview.outcome || currentReview.outcome === "approved") && !post?.deliveredAt && (
          <p className="text-sm text-muted-foreground">
            {copy("Changing the content, destination, or planned time requires a new review.")}
          </p>
        )}
        <div className="flex flex-wrap items-end gap-3">
          <Button size="sm" disabled={variants.length === 0 || uploading || !validDate}>
            {uploading ? copy("Uploading…") : post ? copy("Save changes") : copy("Save draft")}
          </Button>
          <Button variant="outline" size="sm" type="button" onClick={close}>
            {copy("Cancel")}
          </Button>
        </div>
      </form>
      <div className="lg:sticky lg:top-24 self-start">
        <WorkspacePreview
          activeId={key}
          onAccountChange={(id) => {
            if (!uploading) setActiveId(id);
          }}
          workspace={w}
          variants={variants}
          files={files}
          date={validDate}
        />
      </div>
    </ComposerColumns>
  );
}
