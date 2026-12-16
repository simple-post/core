import { hostedConfig } from "../../hosted-config/runtime";
import { peerApp, peerName, localApp, peerKeyPattern } from "./identity";
import { checkKeyAccess, generateApiKey, apiKeyRecord, open, prisma, seal, type Tx } from "./local";
import { LinkError, pilot, readTicket, rpc, sessionBinding, type Ticket } from "./protocol";

const conflict = () => new LinkError("A connection is already in progress or needs to be disconnected.", 409);
const includeKey = { issuedKey: { select: { revokedAt: true } } } as const;

export async function pilotAccount(id: string) {
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, email: true, emailVerified: true } });
  if (!user || !pilot(user)) throw new LinkError("Connection unavailable.", 404);
  return user;
}

export const currentConnection = (userId: string) =>
  prisma.partnerConnection.findFirst({
    where: { userId, partner: peerApp, phase: { not: "closed" } },
    include: includeKey,
  });

export async function outboundKey(userId: string) {
  await pilotAccount(userId);
  const row = await currentConnection(userId);
  if (row?.phase !== "active" || !row.issuedKey || row.issuedKey.revokedAt || !row.remoteKey)
    throw new LinkError("Open connection settings to connect the accounts.", 409);
  return open(row.remoteKey);
}

// Serialize competing browser tabs and peer retries without holding a transaction over HTTP.
function locked<T>(userId: string, fn: (tx: Tx) => Promise<T>) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"partner-link:" + peerApp + ":" + userId}))`;
    return fn(tx);
  });
}
async function stage(t: Ticket, side: "incoming" | "outgoing", remoteKey?: string) {
  const local = side === "incoming" ? t.approver! : t.initiator;
  const peer = side === "incoming" ? t.initiator : t.approver!;
  const user = await pilotAccount(local.id);
  if (user.email !== local.email) throw conflict();
  await checkKeyAccess(user.id);
  return locked(user.id, async (tx) => {
    const existing = await tx.partnerConnection.findUnique({ where: { id: t.id } });
    if (existing) {
      if (
        existing.userId !== user.id ||
        existing.peerUserId !== peer.id ||
        existing.partner !== peerApp ||
        (existing.phase !== side &&
          existing.phase !== "active" &&
          !(side === "outgoing" && existing.phase === "confirming"))
      )
        throw conflict();
      if (remoteKey && (!existing.remoteKey || open(existing.remoteKey) !== remoteKey)) throw conflict();
      return existing;
    }
    await tx.partnerConnection.updateMany({
      where: {
        userId: user.id,
        partner: peerApp,
        phase: { in: ["incoming", "outgoing"] },
        expiresAt: { lt: new Date() },
      },
      data: { phase: "closed", stagedKey: null, remoteKey: null },
    });
    if (
      await tx.partnerConnection.findFirst({ where: { userId: user.id, partner: peerApp, phase: { not: "closed" } } })
    )
      throw conflict();
    return tx.partnerConnection.create({
      data: {
        id: t.id,
        userId: user.id,
        partner: peerApp,
        peerUserId: peer.id,
        peerEmail: peer.email,
        phase: side,
        expiresAt: new Date(t.expires),
        stagedKey: seal(generateApiKey()),
        remoteKey: remoteKey ? seal(remoteKey) : null,
      },
    });
  });
}
async function activate(id: string, userId: string, from: "incoming" | "outgoing", remoteKey?: string) {
  return locked(userId, async (tx) => {
    const row = await tx.partnerConnection.findUniqueOrThrow({ where: { id } });
    if (row.phase === "active" || (row.phase === "confirming" && from === "outgoing")) return;
    if (row.phase !== from || row.userId !== userId || !row.stagedKey || row.expiresAt <= new Date()) throw conflict();
    const key = open(row.stagedKey);
    const issued = await tx.apiKey.create({
      data: apiKeyRecord(userId, peerName, key),
    });
    await tx.partnerConnection.update({
      where: { id },
      data: {
        phase: from === "incoming" ? "active" : "confirming",
        issuedKeyId: issued.id,
        stagedKey: null,
        ...(remoteKey ? { remoteKey: seal(remoteKey) } : {}),
      },
    });
  });
}
export async function confirm(id: string, userId: string) {
  const row = await prisma.partnerConnection.findFirst({ where: { id, userId, phase: "confirming" } });
  if (!row) return;
  await rpc({ action: "confirm", id });
  await prisma.partnerConnection.updateMany({ where: { id, userId, phase: "confirming" }, data: { phase: "active" } });
}
const validPeerKey = (key: unknown): key is string => typeof key === "string" && peerKeyPattern.test(key);

export async function finish(raw: string, userId: string, sessionId: string) {
  const t = readTicket(raw, "approval", peerApp);
  if (t.initiator.id !== userId || t.binding !== sessionBinding(sessionId))
    throw new LinkError("Return to the browser where you started this connection.", 403);
  const row = await stage(t, "outgoing");
  if (row.phase === "active") return;
  if (row.phase === "outgoing") {
    const result = await rpc({ action: "exchange", approval: raw, key: open(row.stagedKey!) });
    if (result.confirmed === true) {
      // A concurrent finish already delivered both keys before this exchange arrived.
      const saved = await prisma.partnerConnection.findUnique({ where: { id: row.id } });
      if (!saved || !["confirming", "active"].includes(saved.phase)) throw conflict();
    } else {
      if (!validPeerKey(result.key)) throw conflict();
      await activate(t.id, userId, "outgoing", result.key);
    }
  }
  await confirm(t.id, userId);
}
export async function receiveExchange(raw: string, key: string) {
  if (!validPeerKey(key)) throw new LinkError("Invalid partner key.");
  const row = await stage(readTicket(raw, "approval", localApp), "incoming", key);
  return row.phase === "active" ? { confirmed: true } : { key: open(row.stagedKey!) };
}
export async function receiveConfirm(id: string) {
  const row = await prisma.partnerConnection.findUnique({ where: { id } });
  if (!row || row.partner !== peerApp) throw conflict();
  await pilotAccount(row.userId);
  await activate(id, row.userId, "incoming");
}
async function stop(id: string, userId: string, notify: boolean) {
  await locked(userId, async (tx) => {
    const row = await tx.partnerConnection.findUnique({ where: { id } });
    if (!row || row.userId !== userId || row.phase === "closed") return;
    if (row.issuedKeyId)
      await tx.apiKey.updateMany({
        where: { id: row.issuedKeyId, userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    await tx.partnerConnection.update({
      where: { id },
      data: { phase: notify ? "revoking" : "closed", stagedKey: null, remoteKey: null },
    });
  });
}
export async function receiveDisconnect(id: string) {
  const row = await prisma.partnerConnection.findUnique({ where: { id } });
  if (row?.partner === peerApp) await stop(id, row.userId, false);
}
export async function disconnect(id: string, userId: string) {
  const row = await prisma.partnerConnection.findFirst({
    where: { id, userId, partner: peerApp, phase: { not: "closed" } },
  });
  if (!row) return;
  await stop(id, userId, true);
  await rpc({ action: "disconnect", id });
  await prisma.partnerConnection.updateMany({ where: { id, userId, phase: "revoking" }, data: { phase: "closed" } });
}

/** Resume a lost acknowledgement or revocation and discard expired staging credentials. */
export async function maintainConnections() {
  if ((hostedConfig.PARTNER_LINK_SECRET?.length ?? 0) < 32) return;
  const rows = await prisma.partnerConnection.findMany({
    where: {
      partner: peerApp,
      OR: [
        { phase: "revoking" },
        { phase: "confirming" },
        { phase: { in: ["outgoing", "incoming"] }, expiresAt: { lte: new Date() } },
        { phase: "active", issuedKey: { revokedAt: { not: null } } },
      ],
    },
    take: 20,
    orderBy: { updatedAt: "asc" },
  });
  for (const row of rows) {
    if (row.phase === "confirming" && row.expiresAt > new Date()) await confirm(row.id, row.userId);
    else if (row.phase === "confirming") {
      // A prior acknowledgement may have succeeded. Confirm once more before rolling back.
      try {
        await confirm(row.id, row.userId);
      } catch (error) {
        if (!(error instanceof LinkError) || error.status !== 409) throw error;
        await disconnect(row.id, row.userId);
      }
    } else await disconnect(row.id, row.userId);
  }
}
