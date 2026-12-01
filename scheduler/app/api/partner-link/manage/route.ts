import { localeFromRequestHeaders } from "@/lib/i18n/locales";
import { createServerCopy } from "@/lib/i18n/server";

import { confirm, currentConnection, disconnect, finish } from "@/lib/partner/connection";
import { ownOrigin, checkKeyAccess } from "@/lib/partner/local";
import { approve, invite, LinkError, peerOrigin, pilot } from "@/lib/partner/protocol";
import { sessionFor } from "@/lib/partner/session";

function jump(origin: string, query: Record<string, string> = {}) {
  const url = new URL("/partner-connection", origin);
  url.search = new URLSearchParams(query).toString();
  return new Response(null, {
    status: 303,
    headers: { Location: url.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
export async function POST(request: Request) {
  const origin = ownOrigin();
  if (request.headers.get("origin") !== origin) return new Response(null, { status: 403 });
  const session = await sessionFor(new Headers(request.headers));
  if (!session || !pilot(session.user)) return new Response(null, { status: 404 });
  const { user } = session;
  try {
    const form = await request.formData();
    const action = form.get("action");
    const ticket = String(form.get("ticket") ?? "");
    if (action === "start" || action === "approve") {
      await checkKeyAccess(user.id);
      if (await currentConnection(user.id)) throw new LinkError("Open your existing connection first.", 409);
      return action === "start"
        ? jump(peerOrigin(), { invite: invite(user, session.session.id) })
        : jump(peerOrigin(), { approval: approve(ticket, user) });
    }
    if (action === "finish") await finish(ticket, user.id, session.session.id);
    else if (action === "disconnect" || action === "retry") {
      const row = await currentConnection(user.id);
      if (row && row.id === form.get("id")) {
        if (action === "disconnect" || row.phase === "revoking") await disconnect(row.id, user.id);
        else if (row.phase === "confirming") await confirm(row.id, user.id);
      }
    } else return new Response(null, { status: 400 });
    return jump(origin);
  } catch (error) {
    const copy = createServerCopy(localeFromRequestHeaders(request.headers));
    const message =
      error instanceof LinkError
        ? copy(error.message)
        : copy("Connection unavailable. Check your API access and try again.");
    return jump(origin, { error: message });
  }
}

export async function GET(req: Request) {
  const session = await sessionFor(new Headers(req.headers));
  if (!session || !pilot(session.user)) return new Response(null, { status: 404 });
  const row = await currentConnection(session.user.id);
  return Response.json(
    {
      connected: row?.phase === "active" && !!row.issuedKey && !row.issuedKey.revokedAt,
      peerEmail: row?.peerEmail,
      connection: row ? { id: row.id, phase: row.phase } : null,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
