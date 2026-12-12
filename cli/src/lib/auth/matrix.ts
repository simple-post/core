import crypto from "node:crypto";

import { verifyMatrixConnection } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import { getAccountPlatformConfig } from "../account/platforms.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1, OAuthAccountSecretPayload } from "../types.js";
interface MatrixLoginFlags {
  alias?: string;
  instanceUrl?: string;
  roomId?: string;
}
export class MatrixAuthProvider implements AuthProvider<MatrixLoginFlags> {
  public readonly platform = "matrix" as const;
  public async login(flags: MatrixLoginFlags, context: AuthProviderContext): Promise<CliConfigV1> {
    const ask = async (label: string) =>
      context.prompt.interactive ? (await context.prompt.text(label, { required: true })).trim() : "";
    const instanceUrl =
      flags.instanceUrl?.trim() || process.env.MATRIX_INSTANCE_URL?.trim() || (await ask("Homeserver HTTPS origin"));
    const roomId = flags.roomId?.trim() || process.env.MATRIX_ROOM_ID?.trim() || (await ask("Room ID"));
    if (
      !context.prompt.interactive &&
      (!instanceUrl ||
        instanceUrl.replace(/\/$/u, "") !== process.env.MATRIX_INSTANCE_URL?.trim().replace(/\/$/u, "") ||
        roomId !== process.env.MATRIX_ROOM_ID?.trim())
    ) {
      throw new Error(
        "Set MATRIX_INSTANCE_URL and MATRIX_ROOM_ID to the destination authorized for MATRIX_ACCESS_TOKEN.",
      );
    }
    const accessToken = context.prompt.interactive
      ? (await context.prompt.secret("Matrix access token for " + instanceUrl)).trim()
      : process.env.MATRIX_ACCESS_TOKEN?.trim();
    if (!accessToken) throw new Error("Provide the dedicated Matrix user access token.");
    const credentials = { accessToken, instanceUrl, roomId };
    const user = await verifyMatrixConnection(credentials);
    const id = user.id;
    const alias = await resolveStoredAccountAlias(
      context.prompt,
      context.config.matrix.accounts,
      this.platform,
      id,
      user.username,
      flags.alias,
    );
    const existing = context.config.matrix.accounts.find((account) => account.userId === id);
    const now = new Date().toISOString();
    const secretRef = existing?.secretRef ?? `matrix-account-${crypto.randomUUID()}`;
    const accounts = context.config.matrix.accounts.filter((account) => account.userId !== id);
    accounts.push({
      alias,
      connectedAt: existing?.connectedAt ?? now,
      displayName: user.displayName,
      username: user.username,
      userId: id,
      secretRef,
      settings: user.metadata,
      updatedAt: now,
    });
    const secret: OAuthAccountSecretPayload = { accessToken };
    await context.secretStore.write(secretRef, secret);
    context.prompt.log(`Connected ${getAccountPlatformConfig(this.platform).displayName} account "${alias}".`);
    return { ...context.config, matrix: { accounts } };
  }
}
