// A legacy LBRY channel as an account (`decisions/self-custody.md`, decision
// 4). Its address is the base64url SHA-256 of the compressed secp256k1 key in
// its claim, as a wallet names an account of that key. A native item signed by
// the channel's key has that owner (`ownerAddress` in
// `nativeMessageVerification.ts`), so it is the channel's with nothing looked
// up: the page reads the claim as it reads any claim and compares addresses.
import { bytesToBase64Url, hexToBytes } from './lbryClaim.ts';
import { readClaim } from './lbryUnits.ts';

// A full legacy claim ID, as the page keeps one: 40 lowercase hex digits.
export function isLegacyChannelId(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9a-f]{40}$/.test(id);
}

export async function legacyChannelAddress(publicKey: string): Promise<string> {
  const key = hexToBytes(publicKey);
  if (key?.length !== 33 || (key[0] !== 2 && key[0] !== 3)) throw new Error('Expected a compressed secp256k1 key');
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', key)));
}

// The fields of a native channel (`fetchNativeChannel` in `hyperbeam.ts`), so
// that every check of a channel's owner holds for both.
export type LegacyChannel = {
  id: string;
  name: string;
  title: string;
  description: string;
  avatar_id: string;
  banner_id: string;
  owner: string;
  item_id: string;
  timestamp: number;
  public_key: string;
};

// The channel a claim ID names on the node: the claim table's transaction,
// checked from its bytes (`lbryUnits.ts`). Null when the claim is not a
// channel.
export async function fetchLegacyChannel(node: string, claimId: string): Promise<LegacyChannel | null> {
  if (!isLegacyChannelId(claimId)) return null;
  const claim = await readClaim(node, claimId);
  const key = claim?.kind === 'channel' ? claim['public-key'] : undefined;
  if (!key) return null;
  const name = claim['claim-name'];
  return {
    id: claimId,
    name,
    title: claim.value.title || name,
    description: claim.value.description || '',
    avatar_id: '',
    banner_id: '',
    owner: await legacyChannelAddress(key),
    item_id: claim.id,
    timestamp: 0,
    public_key: key,
  };
}
