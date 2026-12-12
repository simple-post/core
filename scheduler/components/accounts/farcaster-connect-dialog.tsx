"use client";

import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUiTranslation } from "@/lib/i18n/client";

type Wallet = { request: (input: { method: string; params?: string[] }) => Promise<unknown> };
function hex(bytes: Uint8Array) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function generateSigner() {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const key = "0x" + hex(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  if (!jwk.d) throw new Error("Missing Ed25519 seed.");
  const seed = Uint8Array.from(atob(jwk.d.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.codePointAt(0) ?? 0);
  return { key, accessToken: "ed25519:" + hex(seed) };
}
export function FarcasterConnectDialog({
  workspaceId,
  handoffToken,
  onClose,
  onConnected,
}: {
  workspaceId?: string | null;
  handoffToken?: string;
  onClose: () => void;
  onConnected: () => void;
}) {
  const { t } = useUiTranslation();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [manual, setManual] = useState(false);
  // Keep a newly approved signer in memory until persistence succeeds. A retry
  // verifies the same key even when the response was lost after KEY_ADD.
  const submitted = useRef<{ instanceUrl: string; fid: string; accessToken: string } | null>(null);
  async function send(input: Record<string, unknown>) {
    const query = workspaceId ? "?workspace=" + encodeURIComponent(workspaceId) : "";
    const response = await fetch("/api/connect/farcaster" + query, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, handoffToken }),
    });
    if (!response.ok) throw new Error("Farcaster connection failed.");
    return response.json();
  }
  async function connect(data: FormData) {
    const instanceUrl = String(data.get("instanceUrl") ?? "").trim();
    const fid = String(data.get("fid") ?? "").trim();
    const destination = { instanceUrl, fid };
    if (manual) return send({ ...destination, accessToken: String(data.get("accessToken") ?? "").trim() });
    if (submitted.current && submitted.current.instanceUrl === instanceUrl && submitted.current.fid === fid)
      return send(submitted.current);
    const wallet = (window as Window & { ethereum?: Wallet }).ethereum;
    if (!wallet) throw new Error("Browser wallet unavailable.");
    const accounts = await wallet.request({ method: "eth_requestAccounts" });
    if (!Array.isArray(accounts) || typeof accounts[0] !== "string") throw new Error("No custody address selected.");
    const address = accounts[0];
    const { key, accessToken } = await generateSigner();
    const { nonce, deadline, keyRequest, authorization } = await send({ ...destination, prepare: { address, key } });
    const sign = (payload: unknown) =>
      wallet.request({ method: "eth_signTypedData_v4", params: [address, JSON.stringify(payload)] });
    const requestSignature = await sign(keyRequest);
    const custodySignature = await sign(authorization);
    submitted.current = { ...destination, accessToken };
    return send({ ...submitted.current, approval: { address, nonce, deadline, requestSignature, custodySignature } });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("connectNamedPlatform", { platform: "Farcaster" })}</DialogTitle>
          <DialogDescription>
            {t("farcasterDestination")}{" "}
            <a
              className="underline"
              href="https://github.com/farcasterxyz/snapchain/blob/main/site/docs/pages/guides/writing-messages.mdx"
              target="_blank"
              rel="noopener noreferrer">
              Snapchain · {t("docs")}
            </a>
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (pending) return;
            const data = new FormData(event.currentTarget);
            setPending(true);
            setFailed(false);
            try {
              const result = await connect(data);
              if (result?.success) {
                submitted.current = null;
                onConnected();
              } else setFailed(true);
            } catch {
              setFailed(true);
            } finally {
              setPending(false);
            }
          }}>
          <div className="space-y-2">
            <Label htmlFor="farcaster-instanceUrl">Snapchain · {t("instanceUrl")}</Label>
            <Input
              id="farcaster-instanceUrl"
              name="instanceUrl"
              type="url"
              required
              disabled={pending}
              defaultValue={process.env.NEXT_PUBLIC_FARCASTER_NODE_URL}
              placeholder="https://snapchain.example.org"
              autoComplete="off"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="farcaster-fid">Farcaster ID (FID)</Label>
            <Input
              id="farcaster-fid"
              name="fid"
              required
              disabled={pending}
              inputMode="numeric"
              pattern="[1-9][0-9]{0,14}"
              autoComplete="off"
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={manual}
              disabled={pending}
              onChange={(event) => {
                setManual(event.target.checked);
                setFailed(false);
              }}
            />
            {t("farcasterExisting")}
          </label>
          {manual ? (
            <Input
              aria-label={t("farcasterExisting")}
              name="accessToken"
              type="password"
              autoComplete="off"
              disabled={pending}
              required
              pattern="ed25519:[0-9a-fA-F]{64}"
              placeholder="ed25519:…"
            />
          ) : (
            <p className="text-sm text-muted-foreground">{t("farcasterApproval")}</p>
          )}
          {failed && (
            <p role="alert" className="text-sm text-destructive">
              {t("farcasterFailed")}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? t("connecting") : t("connect")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
