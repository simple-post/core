import {
  castStorage,
  destination,
  epoch,
  FarcasterError,
  nodeRequest,
  signerFor,
  submit,
  type Credentials,
  type Destination,
} from "./client";

import { record } from "../../social/shared";

const ttl = 30 * 24 * 60 * 60;
const domainType = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
];
const now = () => Math.floor(Date.now() / 1000) - epoch;

async function state(c: Destination, address: string) {
  const { fid } = destination(c);
  if (!/^0x[\da-f]{40}$/iu.test(address)) throw new FarcasterError(400);
  const event = await nodeRequest(c, "onChainIdRegistryEventByAddress", { address });
  if (
    event.fid !== Number(fid) ||
    event.chainId !== 10 ||
    event.type !== "EVENT_TYPE_ID_REGISTER" ||
    record(event.idRegisterEventBody).to !== address.toLowerCase()
  )
    throw new FarcasterError(403);
  const list = await nodeRequest(c, "signersByFid", { fid, pageSize: "1" });
  const nonce = list.currentUserNonce;
  if (typeof nonce !== "number" || !Number.isInteger(nonce) || nonce < 0 || nonce >= 4_294_967_295)
    throw new FarcasterError(502);
  if (
    typeof list.gaslessSignerCount === "number" &&
    typeof list.gaslessSignerLimit === "number" &&
    list.gaslessSignerCount >= list.gaslessSignerLimit
  )
    throw new FarcasterError(403);
  await castStorage(c);
  return nonce + 1;
}

// Self-requested gasless signer. Both signatures stay bound to the same FID, key
// and short deadline. The caller cannot choose the scope, site, TTL or network.
export async function prepareFarcasterSigner(c: Destination, address: string, key: string) {
  if (!/^0x[\da-f]{64}$/iu.test(key)) throw new FarcasterError(400);
  const nonce = await state(c, address);
  const {
    GASLESS_KEY_ADD_EIP_712_TYPES: add,
    GASLESS_SIGNED_KEY_REQUEST_EIP_712_TYPES: request,
    MessageType,
  } = await import("@farcaster/core");
  const deadline = now() + 600;
  const scopes: number[] = [MessageType.CAST_ADD, MessageType.REACTION_ADD];
  return {
    nonce,
    deadline,
    keyRequest: {
      domain: request.domain,
      types: { EIP712Domain: domainType, ...request.types },
      primaryType: "SignedKeyRequest",
      message: { requestFid: c.fid, key, deadline },
    },
    authorization: {
      domain: add.domain,
      types: { EIP712Domain: domainType, ...add.types },
      primaryType: "KeyAdd",
      message: {
        fid: c.fid,
        key,
        keyType: 1,
        scopes,
        ttl,
        nonce,
        deadline,
      },
    },
  };
}

interface Approval {
  address: string;
  nonce: number;
  deadline: number;
  requestSignature: string;
  custodySignature: string;
}
function signature(value: string) {
  if (!/^0x[\da-f]{130}$/iu.test(value)) throw new FarcasterError(400);
  return Buffer.from(value.slice(2), "hex");
}
export async function registerFarcasterSigner(c: Credentials, approval: Approval) {
  const { nonce, deadline, address } = approval;
  if (!Number.isSafeInteger(deadline) || deadline <= now() || deadline > now() + 600) throw new FarcasterError(400);
  if (nonce !== (await state(c, address))) throw new FarcasterError(403);
  const { signer, key } = await signerFor(c);
  const core = await import("@farcaster/core");
  const fid = BigInt(c.fid);
  const scopes = [core.MessageType.CAST_ADD, core.MessageType.REACTION_ADD];
  const requestSignature = signature(approval.requestSignature),
    custodySignature = signature(approval.custodySignature);
  const owner = Buffer.from(address.slice(2), "hex");
  const request = await core.verifyGaslessKeyRequest(
    { requestFid: fid, key, deadline: BigInt(deadline) },
    requestSignature,
    owner,
  );
  const auth = await core.verifyKeyAdd(
    { fid, key, keyType: 1, scopes, ttl, nonce, deadline: BigInt(deadline) },
    custodySignature,
    owner,
  );
  if (request.isErr() || !request.value || auth.isErr() || !auth.value) throw new FarcasterError(403);
  const metadata = core.encodeGaslessSignedKeyRequestMetadata({
    requestFid: fid,
    requestSigner: address as `0x${string}`,
    signature: requestSignature,
    deadline: BigInt(deadline),
  });
  if (metadata.isErr()) throw new FarcasterError(400);
  const body = core.KeyAddBody.create({
    key,
    keyType: 1,
    scopes,
    ttl,
    nonce,
    deadline,
    custodySignature,
    metadata: metadata.value,
    metadataType: core.METADATA_TYPE_SIGNED_KEY_REQUEST,
  });
  const result = await core.makeKeyAdd(body, { fid: Number(fid), network: core.FarcasterNetwork.MAINNET }, signer);
  if (result.isErr()) throw new FarcasterError(400);
  return submit(c, result.value);
}
