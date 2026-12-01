"use client";
import { useContext, useState } from "react";

import Link from "next/link";

import { useQuery } from "@tanstack/react-query";

import type { MediaFile } from "@/types";

import { PartnerUserContext } from "./partner-context";
import { PartnerSettingsRow } from "./partner-settings-row";

const endpoint = "/api/partner-link/library";
async function json(url: string, options?: RequestInit) {
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Library unavailable.");
  return body;
}
export function PartnerSettingsLink() {
  const userId = useContext(PartnerUserContext);
  const status = useQuery({
    queryKey: ["partner-connection", userId],
    enabled: !!userId,
    retry: false,
    queryFn: async (): Promise<{ connected: boolean; peerEmail?: string }> => json("/api/partner-link/manage"),
  });
  return userId ? (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">Connected apps</h2>
      <PartnerSettingsRow
        peerEmail={status.data?.connected ? status.data.peerEmail : undefined}
        pending={!!status.data?.peerEmail && !status.data.connected}
      />
    </section>
  ) : null;
}
type PickerProps = { setImporting: (busy: boolean) => void; add: (file: MediaFile) => void; disabled: boolean };
export function PartnerLibrary(props: PickerProps) {
  const userId = useContext(PartnerUserContext);
  return userId ? <LibraryPicker key={userId} {...props} userId={userId} /> : null;
}
function LibraryPicker({ add, disabled, userId, setImporting }: PickerProps & { userId: string }) {
  const [show, setShow] = useState(false);
  const [q, setQ] = useState("");
  const [galleryId, setGallery] = useState("");
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const items = useQuery({
    queryKey: ["partner-assets", userId, q, galleryId, offset],
    enabled: show,
    retry: false,
    queryFn: async (): Promise<{ assets: { id: string; name: string | null; mimeType: string }[] }> =>
      json(endpoint + "?" + new URLSearchParams({ q, galleryId, offset: String(offset) })),
  });
  const galleries = useQuery({
    queryKey: ["partner-galleries", userId],
    enabled: show,
    retry: false,
    queryFn: async (): Promise<{ galleries: { id: string; name: string }[] }> =>
      json(endpoint + "?kind=galleries&limit=100"),
  });

  async function select(id: string) {
    setError("");
    setBusy(true);
    setImporting(true);
    try {
      add(
        await json(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        }),
      );
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Import failed.");
    } finally {
      setBusy(false);
      setImporting(false);
    }
  }
  return (
    <div className="space-y-2 text-sm">
      <button type="button" className="underline" onClick={() => setShow(!show)}>
        Choose from Simple Photo
      </button>
      {show && (
        <div className="space-y-2 rounded border p-3">
          <Link href="/partner-connection" className="underline">
            Manage connection
          </Link>
          <input
            aria-label="Search Simple Photo"
            placeholder="Search photos and videos"
            className="block w-full rounded border p-2"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setOffset(0);
            }}
          />
          <select
            aria-label="Gallery"
            value={galleryId}
            onChange={(e) => {
              setGallery(e.target.value);
              setOffset(0);
            }}>
            <option value="">All owned media</option>
            {galleries.data?.galleries.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
          {items.isFetching && <p>Loading media…</p>}
          {items.error && <p role="alert">{items.error.message}</p>}
          {items.data?.assets.length === 0 && <p>No matching media.</p>}
          <ul>
            {items.data?.assets.map((a) => (
              <li key={a.id}>
                <button type="button" disabled={busy || disabled} onClick={() => void select(a.id)}>
                  {a.name || a.id} · {a.mimeType}
                </button>
              </li>
            ))}
          </ul>
          <button type="button" disabled={!offset} onClick={() => setOffset(offset - 25)}>
            Previous
          </button>{" "}
          <button type="button" disabled={items.data?.assets.length !== 25} onClick={() => setOffset(offset + 25)}>
            Next
          </button>
          {busy && <p>Importing media…</p>}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
}
