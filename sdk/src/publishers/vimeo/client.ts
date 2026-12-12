import { bearer, isRecord, record, string, type JsonRecord } from "../../social/shared";

export const VIMEO_ACCEPT = "application/vnd.vimeo.*+json;version=3.4";
export const VIMEO_ID = /^[1-9]\d{0,18}$/u;

export class VimeoError extends Error {
  constructor(
    readonly code:
      | "authentication"
      | "permission_required"
      | "invalid_request"
      | "not_found"
      | "rate_limited"
      | "transient"
      | "uncertain",
    message: string,
  ) {
    super(message);
    this.name = "VimeoError";
  }
}

function unavailable(write: boolean) {
  return write
    ? new VimeoError("uncertain", "Vimeo may have created a video. Check your library before retrying.")
    : new VimeoError("transient", "Could not read the Vimeo response. Try again later.");
}

// Keep the personal token on the API origin. Never propagate errors, headers or
// raw provider bodies, which can include both the token and signed upload URLs.
export async function vimeoRequest(
  token: string,
  path: string,
  { signal, body }: { signal?: AbortSignal; body?: JsonRecord } = {},
): Promise<JsonRecord> {
  const timeout = AbortSignal.timeout(20_000);
  let response: Response;
  try {
    response = await fetch(`https://api.vimeo.com/${path}`, {
      method: body ? "POST" : "GET",
      headers: { ...bearer(token), Accept: VIMEO_ACCEPT, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body && JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    throw unavailable(Boolean(body));
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    switch (response.status) {
      case 401: {
        throw new VimeoError("authentication", "Reconnect Vimeo with an authenticated access token.");
      }
      case 403: {
        throw new VimeoError("permission_required", "Check Vimeo permissions, upload approval and storage quota.");
      }
      case 404: {
        throw new VimeoError("not_found", "Vimeo could not find this video.");
      }
      case 429: {
        throw new VimeoError("rate_limited", "Vimeo rate limit reached. Try again later.");
      }
      default: {
        if (response.status >= 500 || response.status === 408) throw unavailable(Boolean(body));
        throw new VimeoError(
          "invalid_request",
          "Vimeo rejected the request. Check the video metadata and your plan's privacy options.",
        );
      }
    }
  }
  const value: unknown = await response.json().catch(() => null);
  if (!isRecord(value)) throw unavailable(Boolean(body));
  return value;
}

export async function verifyVimeoAccount(accessToken: string, signal?: AbortSignal) {
  const result = await vimeoRequest(accessToken, "oauth/verify", { signal });
  const user = record(result.user);
  const id = /^\/users\/([1-9]\d{0,18})$/u.exec(string(user.uri) ?? "")?.[1];
  if (!id) throw new VimeoError("authentication", "Reconnect with an authenticated Vimeo account.");
  const scopes = new Set(string(result.scope)?.split(/\s+/u));
  const required = ["public", "private", "upload", "edit"];
  if (!required.every((scope) => scopes.has(scope))) {
    throw new VimeoError("permission_required", `Enable these Vimeo token scopes: ${required.join(", ")}.`);
  }
  return {
    id,
    name: string(user.name)?.trim() || `Vimeo ${id}`,
    scope: [...required, ...(scopes.has("interact") ? ["interact"] : [])].join(" "),
  };
}
