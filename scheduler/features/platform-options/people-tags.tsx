"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isPreviewOnlyConnectedAccount } from "@/lib/accounts/account-state";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { ConnectedAccount, MediaFile } from "@/types";

import { MentionLookup, VerifyInstagramUsername } from "./mention-lookup";

/** The embedded editors have account summaries, without the lookup flags that need the web app's API. */
export type OutboundAccount = Pick<ConnectedAccount, "id" | "platform" | "platformAccountId" | "displayName"> &
  Partial<Omit<ConnectedAccount, "credentialStatus">> & { credentialStatus?: { action?: string } };

/** Keeps manual entry and removes everything that depends on a live lookup or a native platform ID. */
export function manualMentions<T extends { id: string; platform: string; displayName: string | null }>(account: T) {
  return {
    id: account.id,
    platform: account.platform,
    displayName: account.displayName,
    platformAccountId: "",
  } satisfies OutboundAccount;
}

type Row = Record<string, string | number | undefined>;
type Props = {
  account: OutboundAccount;
  accounts: OutboundAccount[];
  workspaceId?: string;
  options: Record<string, unknown>;
  update: (key: string, value: unknown) => void;
  media: MediaFile[];
};

export function PeopleTags(props: Props) {
  // A workspace or destination switch discards outstanding requests and local handle labels.
  return <DestinationPeopleTags key={JSON.stringify([props.workspaceId, props.account.id])} {...props} />;
}

function DestinationPeopleTags({ account, accounts, workspaceId, options, update, media }: Props) {
  const { copy } = useUiCopy();
  const [xNames, setXNames] = useState<Record<string, string>>({});
  const [manualXId, setManualXId] = useState("");
  const linkedin = account.platform === "linkedin";
  const instagram = account.platform === "instagram";
  const facebook = account.platform === "facebook";
  const x = ["twitter", "x"].includes(account.platform);
  if (!linkedin && !instagram && !facebook && !x) return null;
  const story = options.placement === "story" || (facebook && options.placement === "both");
  function rows(key: string): Row[] {
    const value = options[key];
    return Array.isArray(value) ? value.filter((row) => row && typeof row === "object") : [];
  }
  function save(key: string, next: unknown[]) {
    if (key === "userTags") {
      // Migrate legacy drafts atomically on the first edit, including the implicit first attachment.
      next = (next as Row[]).map((tag) => {
        const mediaIndex = Number(tag.mediaIndex ?? 0);
        return { ...tag, mediaIndex, mediaId: tag.mediaId ?? media[mediaIndex]?.id };
      });
    }
    update(key, next.length > 0 ? next : undefined);
  }
  function change(key: string, index: number, patch: Row) {
    save(
      key,
      rows(key).map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  }
  function remove(key: string, index: number, values: unknown[]) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() =>
          save(
            key,
            values.filter((_, i) => i !== index),
          )
        }>
        {copy("Remove")}
      </Button>
    );
  }
  const destination = { accountId: account.id, workspaceId };
  const remoteAvailable =
    !isPreviewOnlyConnectedAccount(account) &&
    account.credentialStatus?.action !== "reconnect" &&
    !account.credentialRefreshBlockedAt;
  function collaborators() {
    const key = "collaborators";
    const value = options[key];
    const strings = Array.isArray(value) ? (value as string[]) : [];
    return (
      <div className="space-y-2">
        {strings.map((name, i) => (
          <div key={i} className="flex items-end gap-2">
            <label className="min-w-0 flex-1 text-sm">
              {copy("Instagram collaborator username")}
              <Input
                value={name}
                onChange={(e) =>
                  save(
                    key,
                    strings.map((s, j) => (j === i ? e.target.value.replace(/^@/, "") : s)),
                  )
                }
              />
            </label>
            {remoteAvailable && account.canLookupInstagramHandles && (
              <VerifyInstagramUsername key={name} {...destination} username={name} />
            )}
            {remove(key, i, strings)}
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          disabled={strings.length >= 3 || story}
          onClick={() => save(key, [...strings, ""])}>
          {copy("Invite a collaborator")}
        </Button>
      </div>
    );
  }
  const mentionKey = linkedin ? "linkedinMentions" : "facebookMentions";
  const idKey = linkedin ? "urn" : "pageId";
  const mentions = rows(mentionKey);
  const selectedIds = new Set(mentions.map((mention) => String(mention[idKey])));
  const nativeId = (id: string) => (linkedin && !id.startsWith("urn:li:") ? `urn:li:person:${id}` : id);
  const mediaKey = instagram
    ? rows("userTags").length > 0 && rows("instagramTags").length === 0
      ? "userTags"
      : "instagramTags"
    : "facebookTags";
  const tags = rows(mediaKey).map((row) => ({ ...row, mediaIndex: row.mediaIndex ?? 0 }) as Row);
  const eligible = media
    .map((file, index) => ({ file, index }))
    .filter(({ file }) => (instagram && media.length === 1) || file.type === "image");
  const isFeed = !story && !media.some((file) => file.type === "video");
  const xTags = Array.isArray(options.taggedUserIds) ? (options.taggedUserIds as string[]) : [];
  const MediaTagFields = facebook ? "details" : "div";
  const choice = accounts.filter(
    (other) =>
      other.platform === account.platform &&
      !isPreviewOnlyConnectedAccount(other) &&
      other.platformAccountId &&
      other.displayName,
  );
  return (
    <div className="space-y-3">
      {(linkedin || (facebook && (isFeed || mentions.length > 0))) && (
        <div className="space-y-2">
          {mentions.map((mention, index) => (
            <fieldset
              key={index}
              className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-3 sm:grid-cols-2">
              <label className="text-sm">
                {copy("Exact name in post text")}
                <Input value={mention.name} onChange={(e) => change(mentionKey, index, { name: e.target.value })} />
              </label>
              <label className="text-sm">
                {linkedin ? copy("LinkedIn person or organization URN") : copy("Facebook Page ID")}
                <Input
                  value={mention[idKey]}
                  onChange={(e) => change(mentionKey, index, { [idKey]: e.target.value })}
                />
              </label>
              {remove(mentionKey, index, mentions)}
            </fieldset>
          ))}
          <Button
            type="button"
            variant="outline"
            disabled={mentions.length >= 30 || (!linkedin && !isFeed)}
            onClick={() => save(mentionKey, [...mentions, { name: "", [idKey]: "" }])}>
            {linkedin ? copy("Mention a LinkedIn account") : copy("Mention a Facebook Page")}
          </Button>
          {choice.length > 0 && (linkedin || isFeed) && (
            <label className="block text-sm">
              {copy("Mention a connected account")}
              <select
                className="block w-full rounded-md border border-border bg-background p-2 focus-visible:ring-2 focus-visible:ring-ring"
                value=""
                onChange={(e) => {
                  const other = choice.find((a) => a.id === e.target.value);
                  if (!other?.displayName) return;
                  const id = other.platformAccountId;
                  save(mentionKey, [
                    ...mentions,
                    {
                      name: other.displayName,
                      [idKey]: nativeId(id),
                    },
                  ]);
                }}
                disabled={mentions.length >= 30}>
                <option value="">{copy("Choose an account")}</option>
                {choice.map((other) => (
                  <option key={other.id} value={other.id} disabled={selectedIds.has(nativeId(other.platformAccountId))}>
                    {other.displayName}
                  </option>
                ))}
              </select>
            </label>
          )}
          {remoteAvailable &&
            mentions.length < 30 &&
            ((linkedin && account.canSearchMentionFollowers) ||
              (facebook && isFeed && account.canSearchFacebookPages)) && (
              <MentionLookup
                {...destination}
                platform={linkedin ? "linkedin" : "facebook"}
                selected={selectedIds}
                onSelect={(candidate) =>
                  save(mentionKey, [...mentions, { name: candidate.name, [idKey]: candidate.id }])
                }
              />
            )}
          {mentions.length > 0 && (
            <p className="text-xs text-muted-foreground">{copy("Use each selected name once in the post text.")}</p>
          )}
        </div>
      )}
      {instagram && (!story || Array.isArray(options.collaborators)) && collaborators()}
      {x && (media.length > 0 || xTags.length > 0) && (
        <div className="space-y-2">
          {xTags.map((id, i) => (
            <div key={i} className="flex items-center gap-2">
              <span>{xNames[id] ?? id}</span>
              {remove("taggedUserIds", i, xTags)}
            </div>
          ))}
          {media.length > 0 && xTags.length < 10 && (
            <>
              {remoteAvailable && account.canLookupXUsers === true && (
                <MentionLookup
                  {...destination}
                  platform="x"
                  selected={new Set(xTags)}
                  onSelect={(candidate) => {
                    setXNames((current) => ({
                      ...current,
                      [candidate.id]: candidate.username ? `@${candidate.username}` : candidate.name,
                    }));
                    save("taggedUserIds", [...xTags, candidate.id]);
                  }}
                />
              )}
              <details>
                <summary className="cursor-pointer rounded-md text-sm focus-visible:ring-2 focus-visible:ring-ring">
                  {copy("Enter an X user ID manually")}
                </summary>
                <label className="block text-sm">
                  {copy("Numeric X user ID")}
                  <Input inputMode="numeric" value={manualXId} onChange={(event) => setManualXId(event.target.value)} />
                </label>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!/^\d{1,20}$/.test(manualXId.trim()) || xTags.includes(manualXId.trim())}
                  onClick={() => {
                    save("taggedUserIds", [...xTags, manualXId.trim()]);
                    setManualXId("");
                  }}>
                  {copy("Add")}
                </Button>
              </details>
            </>
          )}
        </div>
      )}
      {(instagram || facebook) &&
        (eligible.length > 0 || tags.length > 0) &&
        (!facebook || !story || tags.length > 0) && (
          <MediaTagFields className="space-y-2" open={facebook && tags.length > 0 ? true : undefined}>
            {facebook && (
              <summary className="cursor-pointer rounded-md text-sm focus-visible:ring-2 focus-visible:ring-ring">
                {copy("Tag a Facebook photo by user ID")}
              </summary>
            )}
            {tags.map((tag, index) => {
              const attachment = media[Number(tag.mediaIndex)];
              const stale = !attachment || (tag.mediaId && tag.mediaId !== attachment.id);
              const accountKey = instagram ? "username" : "userId";
              return (
                <fieldset
                  key={index}
                  className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-3 sm:grid-cols-2">
                  <label className="text-sm">
                    {instagram ? copy("Public Instagram username") : copy("Facebook user ID")}
                    <Input
                      value={tag[accountKey]}
                      onChange={(e) =>
                        change(mediaKey, index, {
                          [accountKey]: instagram ? e.target.value.replace(/^@/, "") : e.target.value,
                        })
                      }
                    />
                  </label>
                  {instagram && remoteAvailable && account.canLookupInstagramHandles && (
                    <VerifyInstagramUsername
                      key={String(tag.username ?? "")}
                      {...destination}
                      username={String(tag.username ?? "")}
                    />
                  )}
                  <label className="text-sm">
                    {copy("Attachment")}
                    <select
                      className="block w-full rounded-md border border-border bg-background p-2 focus-visible:ring-2 focus-visible:ring-ring"
                      value={stale ? "" : tag.mediaIndex}
                      onChange={(e) => {
                        const i = Number(e.target.value);
                        change(mediaKey, index, {
                          mediaIndex: i,
                          mediaId: media[i].id,
                          ...(media[i].type === "video"
                            ? { x: undefined, y: undefined }
                            : { x: tag.x ?? 0.5, y: tag.y ?? 0.5 }),
                        });
                      }}>
                      <option value="" disabled>
                        {copy("Select attachment")}
                      </option>
                      {eligible.map(({ file, index: i }) => (
                        <option key={file.id} value={i}>
                          {i + 1}. {file.filename}
                        </option>
                      ))}
                    </select>
                  </label>
                  {attachment?.type === "image" &&
                    (["x", "y"] as const).map((axis) => (
                      <label key={axis} className="text-sm">
                        {axis === "x" ? copy("From left (%)") : copy("From top (%)")}
                        <Input
                          type="number"
                          min={0}
                          max={100}
                          value={tag[axis] === undefined ? "" : Math.round(Number(tag[axis]) * 100)}
                          onChange={(e) =>
                            change(mediaKey, index, {
                              [axis]: e.target.value === "" ? undefined : Number(e.target.value) / 100,
                            })
                          }
                        />
                      </label>
                    ))}
                  {remove(mediaKey, index, tags)}
                </fieldset>
              );
            })}
            <Button
              type="button"
              variant="outline"
              disabled={eligible.length === 0 || (facebook && story) || tags.length >= (instagram ? 20 : 50)}
              onClick={() =>
                save(mediaKey, [
                  ...tags,
                  {
                    mediaIndex: eligible[0].index,
                    mediaId: eligible[0].file.id,
                    ...(eligible[0].file.type === "image" ? { x: 0.5, y: 0.5 } : {}),
                    [instagram ? "username" : "userId"]: "",
                  },
                ])
              }>
              {copy("Tag someone on media")}
            </Button>
          </MediaTagFields>
        )}
    </div>
  );
}
