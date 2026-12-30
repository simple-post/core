"use client";
import { useState } from "react";

import { Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AppLink } from "@/components/visual/section-link";
import type { InstagramSearchKind } from "@/lib/accounts/instagram-search";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export function PositionInput({
  label,
  value,
  change,
}: {
  label: string;
  value?: number;
  change: (n?: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      aria-label={label}
      inputMode="decimal"
      placeholder="0.5"
      className="border-border"
      value={draft ?? value ?? ""}
      onBlur={() => setDraft(null)}
      onChange={(event) => {
        const raw = event.target.value.replace(",", ".");
        if (!/^(?:0?(?:\.\d*)?|1(?:\.0*)?)$/.test(raw)) return;
        setDraft(raw);
        change(raw === "" || raw === "." ? undefined : Number(raw));
      }}
    />
  );
}

type Match = { id: string; label: string };
export function TagSearch({
  kind,
  accountId,
  choose,
}: {
  kind: InstagramSearchKind;
  accountId: string;
  choose: (id: string) => void;
}) {
  const { copy } = useUiCopy();
  const [query, setQuery] = useState("");
  const [catalogs, setCatalogs] = useState<Match[]>();
  const [taggingUnavailable, setTaggingUnavailable] = useState(false);
  const [catalogId, setCatalogId] = useState("");
  const [stock, setStock] = useState<Match[]>();
  const [matches, setMatches] = useState<Match[]>();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<"permission" | "unavailable">();
  const [connect, setConnect] = useState("");
  const placeholder =
    kind === "location"
      ? copy("Search places")
      : kind === "partner"
        ? copy("Instagram username")
        : copy("Search products");
  async function search(listCatalogs = false, inventory = false) {
    if (pending || (!listCatalogs && query.trim().length < 2)) return;
    setPending(true);
    setFailure(undefined);
    setStock(undefined);
    setMatches(undefined);
    setConnect("");
    if (listCatalogs) {
      setCatalogs(undefined);
      setCatalogId("");
    }
    try {
      const params = listCatalogs
        ? new URLSearchParams({ kind: inventory ? "inventory" : "catalog" })
        : new URLSearchParams({ kind, q: query.trim() });
      if (!listCatalogs && catalogId) params.set("catalogId", catalogId);
      const response = await fetch(`/api/v1/accounts/${encodeURIComponent(accountId)}/instagram-search?${params}`);
      const payload = await response.json();
      if (response.ok) {
        if (inventory) setStock(payload.results);
        else if (listCatalogs) {
          setTaggingUnavailable(payload.taggingUnavailable === true);
          setCatalogs(payload.results);
        } else setMatches(payload.results);
      } else {
        if (kind === "product" && payload.reason === "permission" && payload.canConnect)
          setConnect(
            "/api/connect/instagram?" +
              new URLSearchParams({
                method: "facebook",
                shopping: "1",
                ...(inventory && { inventory: "1" }),
                reconnectAccountId: accountId,
                ...(payload.workspaceId ? { workspace: payload.workspaceId } : {}),
              }),
          );
        setFailure(payload.reason === "permission" ? "permission" : "unavailable");
      }
    } catch {
      setFailure("unavailable");
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="mt-1 space-y-1">
      {kind === "product" && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Button type="button" disabled={pending} size="sm" variant="outline" onClick={() => void search(true)}>
            {copy("Show catalogs")}
          </Button>
          <Button type="button" disabled={pending} size="sm" variant="ghost" onClick={() => void search(true, true)}>
            {copy("Check inventory")}
          </Button>
          {stock && (
            <div role="status" className="w-full max-h-40 overflow-auto text-muted-foreground">
              <p>{copy("Inventory preview. Only Instagram search results can be tagged.")}</p>
              {stock.length === 0
                ? copy("No results")
                : stock.map((row) => (
                    <p key={row.id} className="mt-1 break-words">
                      {row.label}
                    </p>
                  ))}
            </div>
          )}
          {!!catalogs?.length && (
            <select
              className="min-w-0 max-w-full flex-1 truncate rounded-md border bg-background p-2"
              aria-label={copy("All catalogs")}
              value={catalogId}
              disabled={pending}
              onChange={(event) => {
                setCatalogId(event.target.value);
                setMatches(undefined);
                setFailure(undefined);
                setQuery("");
              }}>
              <option value="">{copy("All catalogs")}</option>
              {catalogs.map((catalog) => (
                <option key={catalog.id} value={catalog.id}>
                  {catalog.label === catalog.id ? catalog.id : catalog.label + " · " + catalog.id}
                </option>
              ))}
            </select>
          )}
          {catalogs?.length === 0 && (
            <span role="status">
              {taggingUnavailable
                ? copy("This Instagram account is not eligible for product tagging.")
                : copy("No catalogs available for this Instagram account.")}{" "}
              <AppLink
                href="https://business.facebook.com/commerce/"
                target="_blank"
                rel="noopener noreferrer"
                className="underline">
                Commerce Manager
              </AppLink>
            </span>
          )}
        </div>
      )}
      <div className="flex items-center gap-1">
        <Input
          aria-label={placeholder}
          placeholder={placeholder}
          maxLength={100}
          disabled={pending}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setMatches(undefined);
            setFailure(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void search();
            }
          }}
        />
        <Button
          type="button"
          aria-label={copy("Search")}
          variant="outline"
          size="icon"
          disabled={pending || query.trim().length < 2}
          onClick={() => void search()}>
          <Search className="size-4" />
        </Button>
      </div>
      {failure && (
        <p role="status" className="text-xs text-muted-foreground">
          {failure === "permission"
            ? copy("Permission required")
            : kind === "product"
              ? copy("I couldn’t finish that request. Try again.")
              : copy("Search unavailable. Enter the numeric ID.")}{" "}
          {connect && (
            <AppLink href={connect} target="_blank" rel="noopener noreferrer" className="underline">
              {connect.includes("inventory=1") ? copy("Connect inventory") : copy("Connect catalog")}
            </AppLink>
          )}
        </p>
      )}
      {matches?.length === 0 && (
        <p role="status" className="text-xs text-muted-foreground">
          {copy("No results")}
        </p>
      )}
      {matches?.map((match) => (
        <button
          type="button"
          key={match.id}
          className="block w-full rounded p-1 text-start text-sm hover:bg-secondary"
          onClick={() => {
            choose(match.id);
            setQuery(match.label);
            setMatches(undefined);
          }}>
          {match.label} · {match.id}
        </button>
      ))}
    </div>
  );
}
