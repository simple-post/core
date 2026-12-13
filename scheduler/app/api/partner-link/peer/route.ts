import { z } from "zod";

import { receiveConfirm, receiveDisconnect, receiveExchange } from "@/lib/partner/connection";
import { acceptsPeer, LinkError } from "@/lib/partner/protocol";

const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("exchange"), approval: z.string().max(4096), key: z.string().max(128) }),
  z.object({ action: z.enum(["confirm", "disconnect"]), id: z.string().uuid() }),
]);
export async function POST(request: Request) {
  try {
    if (!acceptsPeer(request.headers.get("authorization"))) return new Response(null, { status: 404 });
    const body = command.safeParse(await request.json().catch(() => null));
    if (!body.success) return new Response(null, { status: 400 });
    const cmd = body.data;
    let result: object = { ok: true };
    if (cmd.action === "exchange") result = await receiveExchange(cmd.approval, cmd.key);
    else if (cmd.action === "confirm") await receiveConfirm(cmd.id);
    else await receiveDisconnect(cmd.id);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return Response.json(
      { error: "Partner request failed." },
      { status: error instanceof LinkError ? error.status : 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
