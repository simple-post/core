"use client";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { AccountOptionsMap, MediaFile } from "@/types";

import { PositionInput, TagSearch } from "./instagram-tag-fields";

type UserTag = { username?: string; x?: number; y?: number; mediaIndex?: number };
type ProductTag = { productId?: string; x?: number; y?: number; mediaIndex?: number };
type Poll = { optionA?: string; optionB?: string; optionC?: string; optionD?: string; extended?: boolean };

const asString = (value: unknown) => (typeof value === "string" ? value : "");
const asStringList = (value: unknown) => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
const asTags = (value: unknown): UserTag[] => (Array.isArray(value) ? (value as UserTag[]) : []);
const asProducts = (value: unknown): ProductTag[] => (Array.isArray(value) ? (value as ProductTag[]) : []);

function numberOrUndefined(value: string) {
  if (!value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function InstagramOptions({
  accountId,
  media,
  options,
  viaFacebook,
  advanced = false,
  peopleTags = false,
  onChange,
}: {
  accountId: string;
  media: MediaFile[];
  options: AccountOptionsMap[string];
  viaFacebook: boolean;
  advanced?: boolean;
  /** The people tags editor replaces the basic collaborator and photo tag fields. */
  peopleTags?: boolean;
  onChange: (updates: Record<string, unknown>) => void;
}) {
  const { copy } = useUiCopy();
  const settings = options ?? {};
  const placement = settings.placement;
  const storyOnly = placement === "story";
  const video = media.length === 1 && media[0]?.type === "video";
  const photos = media.flatMap((item, index) => (item.type === "image" ? [{ index }] : []));
  const tags = asTags(settings.userTags);
  const products = asProducts(settings.productTags);
  const poll = (settings.poll ?? {}) as Poll;
  const collaborators = asStringList(settings.collaborators).join(", ");
  const sponsors = asStringList(settings.brandedContentSponsorIds);
  const updateProduct = (index: number, patch: ProductTag) =>
    onChange({ productTags: products.map((p, i) => (index === i ? { ...p, ...patch } : p)) });

  const updateTag = (index: number, patch: UserTag) => {
    const next = tags.map((tag, tagIndex) => (tagIndex === index ? { ...tag, ...patch } : tag));
    onChange({ userTags: next.length > 0 ? next : undefined });
  };

  return (
    <div className="space-y-4">
      {!peopleTags && (
        <div>
          <Label htmlFor={`${accountId}-collaborators`} className="text-sm text-muted-foreground">
            {copy("Collaborators")}
          </Label>
          <Input
            id={`${accountId}-collaborators`}
            value={collaborators}
            placeholder={copy("username, another.account")}
            onChange={(event) => {
              const names = event.target.value
                .split(",")
                .map((name) => name.trim())
                .filter(Boolean);
              onChange({ collaborators: names.length > 0 ? names : undefined });
            }}
            className="mt-1 border-border"
          />
          <p className="mt-1 text-xs text-muted-foreground">
            {storyOnly
              ? copy("Stories cannot invite collaborators. Choose Feed only, Reel only, or both.")
              : copy("Invite up to 3 Instagram usernames. Stories published alongside this post do not include them.")}
          </p>
        </div>
      )}

      {advanced && (
        <div>
          <Label htmlFor={`${accountId}-location`} className="text-sm text-muted-foreground">
            {copy("Location")}
          </Label>
          {viaFacebook && !storyOnly && (
            <TagSearch accountId={accountId} kind="location" choose={(locationId) => onChange({ locationId })} />
          )}
          <Input
            id={`${accountId}-location`}
            inputMode="numeric"
            value={asString(settings.locationId)}
            placeholder={copy("Facebook Page ID of a place")}
            onChange={(event) => onChange({ locationId: event.target.value.replaceAll(/\D/g, "") || undefined })}
            className="mt-1 border-border"
          />
          <p className="mt-1 text-xs text-muted-foreground">
            {storyOnly
              ? copy("Stories cannot tag a location.")
              : copy("Use the numeric Facebook Page ID of a place. Stories cannot tag a location.")}
          </p>
        </div>
      )}

      {!peopleTags && (
        <div className="space-y-2">
          <div>
            <p className="text-sm text-muted-foreground">{copy("Photo tags")}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {copy(
                "Tag public accounts. Feed photos need a position from the top left, between 0 and 1. Stories can omit it. Reels use the username only.",
              )}
            </p>
          </div>
          {tags.map((tag, index) => (
            <div key={index} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_5rem_5rem_auto]">
              {photos.length > 1 ? (
                <Select
                  value={tag.mediaIndex === undefined ? String(photos[0]?.index ?? 0) : String(tag.mediaIndex)}
                  onValueChange={(value) => updateTag(index, { mediaIndex: Number(value) })}>
                  <SelectTrigger aria-label={copy("Tagged photo")} className="border-border sm:col-span-4">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {photos.map((photo, photoNumber) => (
                      <SelectItem key={photo.index} value={String(photo.index)}>
                        {copy("Photo {{number}}", { number: photoNumber + 1 })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}
              <Input
                aria-label={copy("Username")}
                value={tag.username ?? ""}
                placeholder={copy("username")}
                onChange={(event) => updateTag(index, { username: event.target.value })}
                className="border-border"
              />
              {!video && (
                <>
                  <PositionInput
                    label={copy("Horizontal position")}
                    value={tag.x}
                    change={(x) => updateTag(index, { x })}
                  />
                  <PositionInput
                    label={copy("Vertical position")}
                    value={tag.y}
                    change={(y) => updateTag(index, { y })}
                  />
                </>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const next = tags.filter((_, tagIndex) => tagIndex !== index);
                  onChange({ userTags: next.length > 0 ? next : undefined });
                }}>
                {copy("Remove")}
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              onChange({
                userTags: [
                  ...tags,
                  { username: "", ...(photos.length > 1 ? { mediaIndex: photos[0]?.index ?? 0 } : {}) },
                ],
              })
            }>
            {copy("Add tag")}
          </Button>
        </div>
      )}

      {video ||
      settings.shareToFeed !== undefined ||
      settings.coverUrl ||
      settings.audioName ||
      settings.trialGraduation ||
      settings.thumbOffsetMs !== undefined ? (
        <div className="space-y-3">
          {!storyOnly && (
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Checkbox
                  id={`${accountId}-share-to-feed`}
                  checked={settings.shareToFeed === false}
                  onCheckedChange={(checked) => onChange({ shareToFeed: checked !== true })}
                />
                <Label htmlFor={`${accountId}-share-to-feed`} className="text-sm">
                  {copy("Keep this Reel off my profile grid")}
                </Label>
              </div>
              <p className="text-xs text-muted-foreground">
                {copy("Requests Reels-only placement. Instagram decides where the Reel appears.")}
              </p>
            </div>
          )}
          <div>
            <Label htmlFor={`${accountId}-cover`} className="text-sm text-muted-foreground">
              {copy("Reel cover image URL")}
            </Label>
            <Input
              id={`${accountId}-cover`}
              value={asString(settings.coverUrl)}
              placeholder="https://"
              onChange={(event) => onChange({ coverUrl: event.target.value || undefined })}
              className="mt-1 border-border"
            />
          </div>
          <div>
            <Label htmlFor={`${accountId}-thumb`} className="text-sm text-muted-foreground">
              {copy("Cover frame (milliseconds)")}
            </Label>
            <Input
              id={`${accountId}-thumb`}
              inputMode="numeric"
              value={typeof settings.thumbOffsetMs === "number" ? settings.thumbOffsetMs : ""}
              onChange={(event) =>
                onChange({ thumbOffsetMs: numberOrUndefined(event.target.value.replaceAll(/\D/g, "")) })
              }
              className="mt-1 border-border"
            />
          </div>
          <div>
            <Label htmlFor={`${accountId}-audio`} className="text-sm text-muted-foreground">
              {copy("Original audio name")}
            </Label>
            <Input
              id={`${accountId}-audio`}
              value={asString(settings.audioName)}
              onChange={(event) => onChange({ audioName: event.target.value || undefined })}
              className="mt-1 border-border"
            />
          </div>
          <div>
            <Label htmlFor={`${accountId}-trial`} className="text-sm text-muted-foreground">
              {copy("Trial Reel")}
            </Label>
            <Select
              value={asString(settings.trialGraduation) || "off"}
              onValueChange={(value) => onChange({ trialGraduation: value === "off" ? undefined : value })}>
              <SelectTrigger id={`${accountId}-trial`} className="mt-1 border-border">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="off">{copy("Off")}</SelectItem>
                <SelectItem value="MANUAL">{copy("Graduate manually")}</SelectItem>
                <SelectItem value="SS_PERFORMANCE">{copy("Graduate if it performs well")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <Checkbox
          id={`${accountId}-ai`}
          checked={settings.aiGenerated === true}
          onCheckedChange={(checked) => onChange({ aiGenerated: checked === true || undefined })}
        />
        <Label htmlFor={`${accountId}-ai`} className="text-sm">
          {copy("Label this post as AI-generated")}
        </Label>
      </div>

      {advanced && (
        <div className="space-y-3 rounded-lg border border-border p-3">
          <p className="text-sm font-medium">{copy("Shopping, polls, and brand partners")}</p>
          <p className="text-xs text-muted-foreground">
            {viaFacebook
              ? copy("These use Instagram connected through a Facebook Page. Stories cannot include them.")
              : copy(
                  "Connect this Instagram account through a Facebook Page to use product tags, polls, comment prompts, and brand partners.",
                )}
          </p>
          {(!viaFacebook || storyOnly) && products.length > 0 && (
            <div className="space-y-2">
              {products.map((product, index) => (
                <div key={index} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span>
                    {copy("Product ID")} <bdi>{product.productId}</bdi>
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      onChange({
                        productTags: products.length > 1 ? products.filter((_, i) => i !== index) : undefined,
                      })
                    }>
                    {copy("Remove")}
                  </Button>
                </div>
              ))}
            </div>
          )}
          {viaFacebook && !storyOnly && (
            <>
              {products.map((product, index) => (
                <div key={index} className="min-w-0 space-y-3 rounded-xl border border-border bg-card p-3">
                  <TagSearch
                    key={accountId}
                    accountId={accountId}
                    kind="product"
                    choose={(productId) => updateProduct(index, { productId })}
                  />
                  <div className="grid min-w-0 grid-cols-2 items-end gap-2">
                    <label className="col-span-2 text-xs text-muted-foreground">
                      {copy("Product ID")}
                      <Input
                        aria-label={copy("Product ID")}
                        placeholder={copy("Product ID")}
                        inputMode="numeric"
                        value={product.productId ?? ""}
                        onChange={(e) => updateProduct(index, { productId: e.target.value.replaceAll(/\D/g, "") })}
                      />
                    </label>
                    {photos.length > 0 && (
                      <>
                        <label className="min-w-0 text-xs text-muted-foreground">
                          {copy("Horizontal position")}
                          <PositionInput
                            label={copy("Horizontal position")}
                            value={product.x}
                            change={(x) => updateProduct(index, { x })}
                          />
                        </label>
                        <label className="min-w-0 text-xs text-muted-foreground">
                          {copy("Vertical position")}
                          <PositionInput
                            label={copy("Vertical position")}
                            value={product.y}
                            change={(y) => updateProduct(index, { y })}
                          />
                        </label>
                      </>
                    )}
                    <Button
                      className="col-span-2 justify-self-end text-destructive"
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        const next = products.filter((_, itemIndex) => itemIndex !== index);
                        onChange({ productTags: next.length > 0 ? next : undefined });
                      }}>
                      {copy("Remove")}
                    </Button>
                  </div>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={products.length >= 5}
                onClick={() => onChange({ productTags: [...products, { productId: "" }] })}>
                {copy("Add product tag")}
              </Button>
            </>
          )}
          <div>
            <Label htmlFor={`${accountId}-sponsors`} className="text-sm text-muted-foreground">
              {copy("Brand partner IDs")}
            </Label>
            {viaFacebook && !storyOnly && sponsors.length < 2 && (
              <TagSearch
                accountId={accountId}
                kind="partner"
                choose={(id) => onChange({ brandedContentSponsorIds: [...new Set([...sponsors, id])] })}
              />
            )}
            {(sponsors.length > 0 ? [0, 1] : [0]).map((i) => (
              <Input
                key={i}
                id={i === 0 ? `${accountId}-sponsors` : undefined}
                aria-label={copy("Brand partner IDs") + " " + (i + 1)}
                inputMode="numeric"
                value={sponsors[i] ?? ""}
                placeholder={copy("Brand partner IDs")}
                onChange={(event) => {
                  const ids = [...sponsors];
                  ids[i] = event.target.value.replaceAll(/\D/g, "");
                  onChange({ brandedContentSponsorIds: ids.some(Boolean) ? ids.filter(Boolean) : undefined });
                }}
                className="mt-1 border-border"
              />
            ))}
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {(["optionA", "optionB", "optionC", "optionD"] as const).map((key, index) => (
              <div key={key}>
                <Label htmlFor={`${accountId}-poll-${key}`} className="text-sm text-muted-foreground">
                  {copy("Poll option {{number}}", { number: index + 1 })}
                </Label>
                <Input
                  id={`${accountId}-poll-${key}`}
                  value={poll[key] ?? ""}
                  maxLength={25}
                  onChange={(event) => {
                    const next = { ...poll, [key]: event.target.value || undefined };
                    const filled = next.optionA || next.optionB || next.optionC || next.optionD;
                    onChange({ poll: filled ? next : undefined });
                  }}
                  className="mt-1 border-border"
                />
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${accountId}-poll-extended`}
              checked={poll.extended === true}
              onCheckedChange={(checked) => onChange({ poll: { ...poll, extended: checked === true || undefined } })}
            />
            <Label htmlFor={`${accountId}-poll-extended`} className="text-sm">
              {copy("Keep the poll open")}
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${accountId}-comment-prompt`}
              checked={settings.commentPrompt === true}
              onCheckedChange={(checked) => onChange({ commentPrompt: checked === true || undefined })}
            />
            <Label htmlFor={`${accountId}-comment-prompt`} className="text-sm">
              {copy("Ask people to answer the caption in comments")}
            </Label>
          </div>
        </div>
      )}
    </div>
  );
}
