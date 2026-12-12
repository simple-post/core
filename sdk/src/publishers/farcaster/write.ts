import {
  activeSigner,
  castStorage,
  destination,
  FarcasterError,
  getCast,
  hashValid,
  submit,
  type Credentials,
  type CastRef,
} from "./client";
import { validateFarcasterContent, byteLength } from "./validation";

import { permanentLink } from "../../utils/permanent-media-link";

import type { Content } from "../../types/post";

const refBytes = (ref: CastRef) => ({ fid: ref.fid, hash: Buffer.from(ref.hash.slice(2), "hex") });
function checkedRef(ref: CastRef) {
  if (!hashValid(ref.hash) || !Number.isSafeInteger(ref.fid) || ref.fid < 1) throw new FarcasterError(400);
  return refBytes(ref);
}
export async function publishCast(c: Credentials, content: Content, parent?: CastRef, quote?: CastRef) {
  if (!validateFarcasterContent(content).isValid || (parent && quote)) throw new FarcasterError(400);
  const { CastType, FarcasterNetwork, makeCastAdd } = await import("@farcaster/core");
  const { fid } = destination(c);
  const text = content.text ?? "";
  const length = byteLength(text);
  let type = CastType.CAST;
  if (length > 1024) type = CastType.TEN_K_CAST;
  else if (length > 320) type = CastType.LONG_CAST;
  const embeds = (content.media ?? []).map((item) => ({ url: permanentLink(item) }));
  if (quote && embeds.length >= 4) throw new FarcasterError(400);
  if (quote) await getCast(c, quote);
  const { signer } = await activeSigner(c);
  await castStorage(c);
  const result = await makeCastAdd(
    {
      type,
      text,
      formatVersion: 0,
      mentions: [],
      mentionsPositions: [],
      embedsDeprecated: [],
      ...(parent && { parentCastId: checkedRef(parent) }),
      embeds: quote ? [{ castId: checkedRef(quote) }, ...embeds] : embeds,
    },
    { fid: Number(fid), network: FarcasterNetwork.MAINNET },
    signer,
  );
  if (result.isErr()) throw new FarcasterError(400);
  return submit(c, result.value);
}
export async function reaction(c: Credentials, target: CastRef, kind: "like" | "recast") {
  const { FarcasterNetwork, makeReactionAdd, ReactionType } = await import("@farcaster/core");
  const { signer, canLike } = await activeSigner(c);
  if (!canLike) throw new FarcasterError(403);
  const result = await makeReactionAdd(
    { type: kind === "like" ? ReactionType.LIKE : ReactionType.RECAST, targetCastId: checkedRef(target) },
    { fid: Number(c.fid), network: FarcasterNetwork.MAINNET },
    signer,
  );
  if (result.isErr()) throw new FarcasterError(400);
  return submit(c, result.value);
}
