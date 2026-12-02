"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { ConnectedAccount, MediaFile } from "@/types";

type Row = Record<string, string | number | undefined>;
type Candidate = { name: string; urn: string };
type Props = {
  account: ConnectedAccount;
  accounts: ConnectedAccount[];
  workspaceId?: string;
  options: Record<string, unknown>;
  update: (key: string, value: unknown) => void;
  media: MediaFile[];
};

function FollowerSearch({
  accountId,
  workspaceId,
  onSelect,
  selected,
}: {
  accountId: string;
  workspaceId?: string;
  onSelect: (candidate: Candidate) => void;
  selected: Set<string>;
}) {
  const { copy } = useUiCopy();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Candidate[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function search() {
    setResults(null);
    setError("");
    setLoading(true);
    try {
      const params = new URLSearchParams({ q: query.trim() });
      if (workspaceId) params.set("workspace", workspaceId);
      const response = await fetch(`/api/v1/accounts/${encodeURIComponent(accountId)}/mention-candidates?${params}`);
      if (!response.ok) throw new Error("LinkedIn follower search failed");
      const data = (await response.json()) as { candidates: Candidate[] };
      setResults(data.candidates);
    } catch {
      setError(copy("Follower search failed. Check Page access or enter the LinkedIn URN."));
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className="space-y-2">
      <label className="block text-sm">
        {copy("Find a follower of this LinkedIn Page")}
        <Input
          value={query}
          disabled={loading}
          maxLength={100}
          onChange={(e) => {
            setQuery(e.target.value);
            setResults(null);
            setError("");
          }}
        />
      </label>
      <Button type="button" variant="outline" disabled={loading || query.trim().length < 2} onClick={search}>
        {copy("Search followers")}
      </Button>
      {error && <p role="alert">{error}</p>}
      {results?.length === 0 && <p role="status">{copy("No matching followers.")}</p>}
      {results?.map((candidate) => (
        <Button
          type="button"
          key={candidate.urn}
          disabled={selected.has(candidate.urn)}
          variant="ghost"
          onClick={() => {
            onSelect(candidate);
            setResults(null);
            setQuery("");
          }}>
          {candidate.name}
        </Button>
      ))}
    </div>
  );
}

export function PeopleTags({ account, accounts, workspaceId, options, update, media }: Props) {
  const { copy } = useUiCopy();
  const linkedin = account.platform === "linkedin";
  const instagram = account.platform === "instagram";
  const facebook = account.platform === "facebook";
  const x = ["twitter", "x"].includes(account.platform);
  if (!linkedin && !instagram && !facebook && !x) return null;
  const story = options.placement === "story" || options.placement === "both";
  function rows(key: string): Row[] {
    const value = options[key];
    return Array.isArray(value) ? value.filter((row) => row && typeof row === "object") : [];
  }
  function save(key: string, next: unknown[]) {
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
  function list(key: string, label: string, add: string, max: number) {
    const value = options[key];
    const strings = Array.isArray(value) ? (value as string[]) : [];
    return (
      <div className="space-y-2">
        {strings.map((name, i) => (
          <div key={i} className="flex items-end gap-2">
            <label className="flex-1 text-sm">
              {label}
              <Input
                value={name}
                onChange={(e) =>
                  save(
                    key,
                    strings.map((s, j) =>
                      j === i ? (instagram ? e.target.value.replace(/^@/, "") : e.target.value) : s,
                    ),
                  )
                }
              />
            </label>
            {remove(key, i, strings)}
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          disabled={strings.length >= max || (instagram && story) || (x && media.length === 0)}
          onClick={() => save(key, [...strings, ""])}>
          {add}
        </Button>
      </div>
    );
  }
  const mentionKey = linkedin ? "linkedinMentions" : "facebookMentions";
  const idKey = linkedin ? "urn" : "pageId";
  const mentions = rows(mentionKey);
  const selectedIds = new Set(mentions.map((mention) => String(mention[idKey])));
  const nativeId = (id: string) => (linkedin && !id.startsWith("urn:li:") ? `urn:li:person:${id}` : id);
  const mediaKey = instagram ? "instagramTags" : "facebookTags";
  const tags = rows(mediaKey);
  const eligible = media
    .map((file, index) => ({ file, index }))
    .filter(({ file }) => instagram || file.type === "image");
  const isFeed = !story && !media.some((file) => file.type === "video");
  const choice = accounts.filter(
    (other) =>
      other.platform === account.platform && !other.previewOnly && other.platformAccountId && other.displayName,
  );
  return (
    <div className="space-y-3">
      {(linkedin || (facebook && (isFeed || mentions.length > 0))) && (
        <div className="space-y-2">
          {mentions.map((mention, index) => (
            <fieldset key={index} className="grid gap-2 rounded-md border p-3 sm:grid-cols-2">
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
                className="block w-full rounded-md border p-2"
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
          {linkedin && account.canSearchMentionFollowers && mentions.length < 30 && (
            <FollowerSearch
              accountId={account.id}
              workspaceId={workspaceId}
              selected={selectedIds}
              onSelect={(candidate) => save(mentionKey, [...mentions, candidate])}
            />
          )}
          {mentions.length > 0 && (
            <p className="text-xs text-muted-foreground">{copy("Use each selected name once in the post text.")}</p>
          )}
        </div>
      )}
      {instagram &&
        (!story || Array.isArray(options.collaborators)) &&
        list("collaborators", copy("Instagram collaborator username"), copy("Invite a collaborator"), 3)}
      {x &&
        (media.length > 0 || Array.isArray(options.taggedUserIds)) &&
        list("taggedUserIds", copy("Numeric X user ID"), copy("Tag an X account on media"), 10)}
      {(instagram || facebook) &&
        (eligible.length > 0 || tags.length > 0) &&
        (!facebook || !story || tags.length > 0) && (
          <div className="space-y-2">
            {tags.map((tag, index) => {
              const attachment = media[Number(tag.mediaIndex)];
              const stale = !attachment || (tag.mediaId && tag.mediaId !== attachment.id);
              const accountKey = instagram ? "username" : "userId";
              return (
                <fieldset key={index} className="grid gap-2 rounded-md border p-3 sm:grid-cols-2">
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
                  <label className="text-sm">
                    {copy("Attachment")}
                    <select
                      className="block w-full rounded-md border p-2"
                      value={stale ? "" : tag.mediaIndex}
                      onChange={(e) => {
                        const i = Number(e.target.value);
                        change(mediaKey, index, { mediaIndex: i, mediaId: media[i].id });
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
                  {(attachment?.type === "image" || story) &&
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
                    x: 0.5,
                    y: 0.5,
                    [instagram ? "username" : "userId"]: "",
                  },
                ])
              }>
              {copy("Tag someone on media")}
            </Button>
          </div>
        )}
    </div>
  );
}
