// The read side of stock `reference@1.0` (HyperBEAM v0.11.1,
// `dev_reference.erl`). A stock node does not apply a `set` written to it, so
// the page selects a reference's head itself, with the device's own rules,
// over the device's own discovery query answered by the node's stock GraphQL
// (`~query@1.0/graphql`): sets signed by the authority that name the
// reference, in `HEIGHT_ASC` order. Candidates rank by the timestamp their
// tags report, newest first; of equal timestamps the earliest in that order
// wins. Each is loaded and checked in that order until no remaining candidate
// can outrank the selected one (`apply_items/4`, `select_set/5`).
import { committerAddress } from './nativeMessageVerification.ts';

export const REFERENCE_DEVICE = 'reference@1.0';

const idPattern = /^[A-Za-z0-9_-]{43}$/;
// How the node names a signer that its GraphQL `owners` take: an Arweave
// address, or the `did:pkh` of a secp256k1 key.
const committerPattern = /^(?:[A-Za-z0-9_-]{43}|uri-did-pkh-eip155-1-0x[0-9a-f]{40})$/;

export type ReferenceMessage = {
  id: string;
  // The signer's account address, and the node's name for the signer.
  owner: string;
  committer: string;
  is_init: boolean;
  reference_id: string;
  // The pointer form. Absent, the message's own keys are the value.
  reference_value?: string;
  // The signed timestamp, when it is an integer as `hb_util:int/1` reads it.
  timestamp?: bigint;
  payload: Record<string, any>;
};

// A reported timestamp, or `Infinity` when the tags do not report exactly one
// integer, so that the candidate is loaded to read its own (`tag_timestamp/2`).
export type ReferenceCandidate = { id: string; timestamp: bigint | typeof Infinity };

// The pointer form: `GET /<reference>` answers with the named value. `keys`
// say what the reference is about, so that `~query@1.0` finds the init by them.
export function referenceInitMessage(
  value: string,
  timestamp: number,
  keys: Record<string, string> = {}
): Record<string, any> {
  return { ...keys, device: REFERENCE_DEVICE, 'reference-value': value, timestamp };
}

export function referenceSetMessage(referenceId: string, value: string, timestamp: number): Record<string, any> {
  return { device: REFERENCE_DEVICE, 'reference-id': referenceId, 'reference-value': value, timestamp };
}

// Stock reference@1.0 has no delete: a delete sets the reference to a
// tombstone, which names the reference it ends so that it is never another's.
export function referenceTombstone(referenceId: string): Record<string, any> {
  return { state: 'deleted', 'reference-id': referenceId };
}

// Inputs must already have exact commitment verification.
export function normalizeReferenceMessage(
  payload: Record<string, any>,
  id: string,
  owner: string,
  committer = owner
): ReferenceMessage | null {
  if (
    payload?.device !== REFERENCE_DEVICE ||
    !idPattern.test(id) ||
    !idPattern.test(owner) ||
    !committerPattern.test(committer)
  )
    return null;
  const referenceId = payload['reference-id'];
  const value = payload['reference-value'];
  if (referenceId !== undefined && !idPattern.test(referenceId)) return null;
  if (value !== undefined && !idPattern.test(value)) return null;
  return {
    id,
    owner,
    committer,
    is_init: referenceId === undefined,
    reference_id: referenceId ?? id,
    reference_value: value,
    timestamp: referenceTimestamp(payload.timestamp),
    payload,
  };
}

// The init's `authority`, else its signer (`init_authority/3`).
export function referenceAuthority(init: ReferenceMessage): string | null {
  if (!init.is_init) return null;
  const authority = init.payload.authority;
  if (authority === undefined) return init.owner;
  const address = typeof authority === 'string' ? committerAddress(authority) : '';
  return idPattern.test(address) ? address : null;
}

// The authority as the node names it, for the discovery query.
export function referenceSigner(init: ReferenceMessage): string | null {
  if (!init.is_init) return null;
  return init.payload.authority === undefined ? init.committer : referenceAuthority(init);
}

// `ts_int/1`: an empty or zero value is zero; anything else must be an integer.
export function referenceTimestamp(value: any): bigint | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? BigInt(value) : undefined;
  if (typeof value === 'bigint') return value;
  return typeof value === 'string' && /^[+-]?[0-9]+$/.test(value) ? BigInt(value) : undefined;
}

// The newest timestamp a writer can follow the head with, in milliseconds.
export function nextReferenceTimestamp(head: ReferenceMessage, now = Date.now()): number {
  const after = (head.timestamp ?? 0n) + 1n;
  return BigInt(now) > after ? now : Number(after);
}

// The device's discovery query (`build_reference_query/4`), without the
// lower block bound: the page keeps no refresh state, and a bound excludes
// sets that are not on Arweave yet.
export function referenceSetsQuery(signer: string, referenceId: string, limit = 100): string {
  if (!committerPattern.test(signer) || !idPattern.test(referenceId)) throw new Error('Invalid reference query');
  return (
    'query($after: String) { transactions(' +
    `owners: ["${signer}"], tags: [{ name: "reference-id" values: ["${referenceId}"] }], ` +
    `sort: HEIGHT_ASC, first: ${limit}, after: $after` +
    '){ pageInfo { hasNextPage } edges { node { id block { id height timestamp } tags { name value } } cursor } } }'
  );
}

// `edges_to_candidates/2` and `last_cursor/2` for one page of the answer.
export function referenceQueryPage(answer: any): {
  candidates: Array<ReferenceCandidate>;
  next?: string;
} {
  const transactions = answer?.data?.transactions;
  if (!transactions || !Array.isArray(transactions.edges)) throw new Error('Invalid reference query answer');
  const candidates = transactions.edges.flatMap((edge: any) => {
    const id = edge?.node?.id;
    if (typeof id !== 'string') return [];
    const stamps = (Array.isArray(edge.node.tags) ? edge.node.tags : []).filter(
      (tag: any) => tag?.name === 'timestamp'
    );
    const reported = stamps.length === 1 ? referenceTimestamp(stamps[0].value) : undefined;
    return [{ id, timestamp: reported ?? Infinity }];
  });
  const cursor = transactions.edges[transactions.edges.length - 1]?.cursor;
  if (transactions.pageInfo?.hasNextPage !== true) return { candidates };
  if (typeof cursor !== 'string') throw new Error('Missing reference query cursor');
  return { candidates, next: cursor };
}

// `apply_items/4` from a fresh state: the newest valid set, else none. `load`
// returns the exact-verified message for a candidate ID, or null.
export async function selectReferenceSet(
  init: ReferenceMessage,
  candidates: Array<ReferenceCandidate>,
  load: (id: string) => Promise<ReferenceMessage | null>
): Promise<ReferenceMessage | null> {
  const authority = referenceAuthority(init);
  if (!authority) return null;
  // A negated position ranks the earliest of equal timestamps highest.
  const ranked = candidates
    .map((candidate, index) => ({ ...candidate, position: -(index + 1) }))
    .sort((left, right) => compareRank([right.timestamp, right.position], [left.timestamp, left.position]));
  let best: { rank: [bigint, number]; selected: ReferenceMessage | null } = { rank: [0n, 0], selected: null };
  for (const candidate of ranked) {
    if (compareRank([candidate.timestamp, candidate.position], best.rank) <= 0) break;
    const set = await load(candidate.id).catch(() => null);
    if (
      set &&
      !set.is_init &&
      set.id === candidate.id &&
      set.owner === authority &&
      set.reference_id === init.id &&
      set.timestamp !== undefined &&
      compareRank([set.timestamp, candidate.position], best.rank) > 0
    )
      best = { rank: [set.timestamp, candidate.position], selected: set };
  }
  return best.selected;
}

// Of the references one authority holds for the same keys (two first writes
// at once), the page follows the one whose head is newest; of equal heads,
// the one with the lower init ID.
export function newerReference(
  left: { init: ReferenceMessage; head: ReferenceMessage },
  right: { init: ReferenceMessage; head: ReferenceMessage }
): boolean {
  const [a, b] = [left.head.timestamp ?? 0n, right.head.timestamp ?? 0n];
  return a !== b ? a > b : left.init.id < right.init.id;
}

// Erlang term order on `{Timestamp, Position}`: the atom `infinity` sorts
// above every integer.
function compareRank(left: [bigint | typeof Infinity, number], right: [bigint | typeof Infinity, number]): number {
  if (left[0] !== right[0]) {
    if (left[0] === Infinity) return 1;
    if (right[0] === Infinity) return -1;
    return left[0] > right[0] ? 1 : -1;
  }
  return left[1] - right[1];
}
