"use client";

import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUiTranslation } from "@/lib/i18n/client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

type Destination = { accountId: string; workspaceId?: string };
type MentionCandidate = { id: string; name: string; username?: string };
type Mode = "exact" | "search";

function useMentionLookup({ accountId, workspaceId }: Destination) {
  const { t } = useUiTranslation();
  const [results, setResults] = useState<MentionCandidate[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [accountId, workspaceId]);

  function clear() {
    request.current?.abort();
    request.current = null;
    setResults(null);
    setError("");
    setLoading(false);
  }

  async function lookup(query: string, mode: Mode) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setResults(null);
    setError("");
    setLoading(true);
    try {
      const response = await fetch(`/api/v1/accounts/${encodeURIComponent(accountId)}/mention-candidates`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: query.trim(), mode, workspaceId }),
        signal: controller.signal,
        cache: "no-store",
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setError(typeof data.error === "string" ? data.error : t("mentionLookupFailed"));
        return;
      }
      const matches: MentionCandidate[] = data.candidates;
      setResults(matches);
      return matches;
    } catch {
      if (!controller.signal.aborted) setError(t("mentionLookupFailed"));
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setLoading(false);
      }
    }
  }
  return { lookup, clear, results, error, loading };
}

export function VerifyInstagramUsername({ username, ...destination }: Destination & { username: string }) {
  const { copy } = useUiCopy();
  const { t } = useUiTranslation();
  const { lookup, results, error, loading } = useMentionLookup(destination);
  return (
    <div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={loading || !username}
        onClick={() => lookup(username, "exact")}>
        {copy("Check professional account")}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {error}
        </p>
      )}
      {results?.[0] && (
        <p role="status" className="text-sm text-muted-foreground">
          {results[0].name} @{results[0].username ?? username}
        </p>
      )}
      {results?.length === 0 && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("mentionProfessionalProfileMissing")}
        </p>
      )}
    </div>
  );
}

export function MentionLookup({
  platform,
  selected,
  onSelect,
  ...destination
}: Destination & {
  platform: "x" | "linkedin" | "facebook";
  selected: Set<string>;
  onSelect: (candidate: MentionCandidate) => void;
}) {
  const { copy } = useUiCopy();
  const [query, setQuery] = useState("");
  const { lookup, clear, results, error, loading } = useMentionLookup(destination);
  const x = platform === "x";
  const linkedin = platform === "linkedin";
  const profileUrl =
    linkedin &&
    /^(?:https?:\/\/)?(?:www\.|[a-z]{2}\.)?linkedin\.com\/in\/[^/?#\s]+\/?(?:[?#][^\s]*)?$/i.test(query.trim());
  const exactHandle = /^@?\w{1,15}$/.test(query.trim());
  const canSearch = query.trim().length >= (linkedin ? 3 : 2) && (!linkedin || !query.includes("/") || profileUrl);
  // Use the current selection even if a different tag was edited while an exact lookup was in flight.
  const selection = useRef({ onSelect, selected });
  useEffect(() => {
    selection.current = { onSelect, selected };
  }, [onSelect, selected]);
  function select(candidate: MentionCandidate) {
    if (selection.current.selected.has(candidate.id)) return;
    selection.current.onSelect(candidate);
    clear();
    setQuery("");
  }
  async function find(mode: Mode) {
    const matches = await lookup(query, mode);
    if (mode === "exact" && matches?.length === 1) select(matches[0]);
  }
  return (
    <div className="space-y-2">
      <label className="block text-sm">
        {x
          ? copy("X handle or name")
          : linkedin
            ? copy("Follower name or LinkedIn profile URL")
            : copy("Facebook Page name")}
        <Input
          value={query}
          disabled={x && loading}
          maxLength={x ? 50 : linkedin ? 250 : 100}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (loading) return;
            if (x) {
              if (exactHandle) void find("exact");
            } else if (canSearch) void find(profileUrl ? "exact" : "search");
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            clear();
          }}
        />
      </label>
      {x && (
        <p className="text-xs text-muted-foreground">
          {copy("X charges $0.01 per account returned. Name searches return up to 5 accounts.")}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {x && (
          <Button type="button" variant="outline" disabled={loading || !exactHandle} onClick={() => find("exact")}>
            {copy("Add by handle")}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          disabled={loading || !canSearch}
          onClick={() => find(profileUrl ? "exact" : "search")}>
          {x ? copy("Search by name") : linkedin ? copy("Search followers") : copy("Search Pages")}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {error}
        </p>
      )}
      {results?.length === 0 && (
        <p role="status" className="text-sm text-muted-foreground">
          {copy("No matching accounts.")}
        </p>
      )}
      {results?.map((candidate) => (
        <Button
          type="button"
          key={candidate.id}
          className="h-auto max-w-full justify-start whitespace-normal text-start wrap-anywhere"
          disabled={selected.has(candidate.id)}
          variant="ghost"
          onClick={() => select(candidate)}>
          <bdi>
            {candidate.name} {candidate.username ? `@${candidate.username}` : `(${candidate.id})`}
          </bdi>
        </Button>
      ))}
    </div>
  );
}
