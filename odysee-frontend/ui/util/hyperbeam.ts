import { SORT_BY } from 'constants/comment';
import { hyperbeamNodeOrigin } from 'util/hyperbeamNode';
import { legacyPlaybackUrl } from 'util/hyperbeam-playback';
import { claimPath, claimPathParts, hyperbeamImmutableIdFromToken, hyperbeamImmutableUri } from 'util/hyperbeam-route';
import { hyperbeamReadUrl } from 'util/hyperbeamRead';
import { LbryReadError, readClaim, readSigningChannel, readTransaction, transactionClaims } from 'util/lbryUnits';
import { verifiedTransaction } from 'util/lbryClaim';
import { decodeClaim, type LbryClaim } from 'util/lbryV1';
import {
  encodeSearchFilters,
  SEARCH_HEADERS,
  SEARCH_PATH,
  fetchSearchPage,
  hyperbeamClaimSearchRequest,
  readSearchPage,
  type HyperbeamSearchRequest,
} from 'util/hyperbeamSearch';
import { isClaimNsfw } from 'util/claim';
import { rememberUploadVersion, serializeUploadWrite, uploadVersionHints } from 'util/nativeUploadWrites';
import { cachedNativeRead } from 'util/nativeReadCache';
import { readNativeWriteBack } from 'util/nativeReadback';
import {
  nativeChannelItem,
  normalizeNativeChannel,
  type NativeChannelProfile,
  type ProfileMetadata,
} from 'util/nativeChannels';
import {
  NATIVE_UPLOAD_TYPES,
  nativeUploadDescription,
  nativeUploadDescriptionItem,
  nativeUploadItem,
  nativeUploadLongDescription,
  normalizeNativeUpload,
  type NativeUpload,
  type NativeUploadMetadata,
} from 'util/nativeUploads';
import {
  newerReference,
  nextReferenceTimestamp,
  normalizeReferenceMessage,
  referenceAuthority,
  referenceInitMessage,
  referenceQueryPage,
  referenceSetMessage,
  referenceSetsQuery,
  referenceSigner,
  referenceTombstone,
  selectReferenceSet,
  type ReferenceCandidate,
  type ReferenceMessage,
} from 'util/nativeReferences';
import { buildURI, parseURI, regexInvalidURI } from 'util/lbryURI';
import {
  NATIVE_COMMENT_SCHEMA,
  NATIVE_COMMENT_TYPE,
  nativeCommentItem,
  normalizeNativeComment,
  sameNativeCommentPlace,
  type NativeComment,
} from 'util/nativeComments';
import {
  committerUri,
  isNativeMessageId,
  verifiedNativeOwnerMatches,
  verifyNativeMessage,
  type VerifiedNativeMessage,
} from 'util/nativeMessageVerification';
import { sha256 } from 'util/nativeHls';
import {
  nativeReactionItem,
  nativeReactionReferenceKeys,
  nextNativeReaction,
  normalizeNativeReaction,
  projectNativeReactions,
  validNativeReactionTarget,
  type NativeReaction,
  type NativeReactionKind,
  type NativeReactionSubject,
} from 'util/nativeReactions';
import {
  NATIVE_PLAYLIST_SCHEMA,
  NATIVE_PLAYLIST_SIGNATURE_SCOPE,
  NATIVE_PLAYLIST_TYPE,
  activeNativePlaylists,
  nativePlaylistItemsJson,
  normalizeNativePlaylist,
  type NativePlaylist,
} from 'util/nativePlaylists';
import { nativePlaylistDeletionMessage, playlistDeletionSnapshot } from 'util/nativePlaylistDeletion';
import {
  NATIVE_PLAYLIST_REFERENCE_TYPE,
  REFERENCE_DEVICE,
  nativePlaylistReferenceInitMessage,
  nativePlaylistReferenceSetMessage,
  normalizeNativePlaylistReference,
  projectNativePlaylistReference,
  type NativePlaylistReference,
} from 'util/nativePlaylistReferences';
import {
  NATIVE_PRIVATE_PLAYLIST_ENCRYPTION_FORMAT,
  NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES,
  NATIVE_PRIVATE_PLAYLIST_PURPOSE,
  nativePrivatePlaylistPlaintext,
  nativePrivatePlaylistSnapshotMessage,
  normalizeNativePrivatePlaylistEnvelope,
  normalizeNativePrivatePlaylistSnapshot,
  parseNativePrivatePlaylistPlaintext,
  type NativePrivatePlaylistSnapshot,
} from 'util/nativePrivatePlaylists';
import {
  NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES,
  NATIVE_PREFERENCE_REFERENCE_TYPE,
  canonicalNativePreferenceReference,
  latestNativePreferenceState,
  nativePreferencePlaintext,
  nativePreferenceReferenceInitMessage,
  nativePreferenceReferenceSetMessage,
  nativePreferenceSnapshotMessage,
  normalizeNativePreferenceKey,
  normalizeNativePreferenceReference,
  normalizeNativePreferenceSnapshot,
  normalizeNativePreferenceValue,
  parseNativePreferencePlaintext,
  projectNativePreferenceReference,
  type NativePreferenceEnvelope,
  type NativePreferenceMap,
  type NativePreferenceReference,
  type NativePreferenceSnapshot,
  type NativePreferenceState,
} from 'util/nativePreferences';
import {
  nativeSubscriptionChannelId,
  nativeSubscriptionItem,
  nativeSubscriptionNotificationsDisabled,
  nativeSubscriptionReferenceKeys,
  normalizeNativeSubscriptions,
  sameNativeFollows,
  withNativeFollow,
  withoutNativeFollow,
  type NativeFollow,
} from 'util/nativeSubscriptions';
import { activeWalletSigner, getHyperbeamAccount } from 'util/hyperbeamAccount';
import type { Write } from 'util/walletSigner';
import {
  fetchLegacyChannel,
  isLegacyChannelId,
  legacyChannel,
  legacyProfileReferenceId,
  legacyProfileReferenceKeys,
  type LegacyChannel,
} from 'util/legacyChannels';
import { normalizeContentRestrictionResponse } from 'util/hyperbeamContentRestriction';
import {
  emptyNativeCommentControls,
  nativeCommentBlocksItem,
  nativeCommentBlocksReferenceKeys,
  nativeCommentControlsItem,
  nativeCommentControlsReferenceKeys,
  normalizeNativeCommentBlocks,
  normalizeNativeCommentControls,
  projectNativeCommentControlState,
  sameNativeCommentBlocks,
  withNativeCommentBlock,
  withNativeCommentControl,
  type NativeCommentBlock,
  type NativeCommentControlKind,
  type NativeCommentControls,
} from 'util/nativeCommentControls';
import { FF_MAX_CHARS_IN_COMMENT } from 'constants/form-field';
import {
  decryptWeavemailEnvelope,
  encryptWeavemailEnvelope,
  type KeyWrap,
  type WeavemailEnvelope,
} from 'util/weavemail';
import { createNativeNotificationInbox, type NotificationReceiptOperation } from 'util/nativeNotifications';

const HYPERBEAM_TIMEOUT_MS = 15000;
const HYPERBEAM_READ_CACHE_MS = 30 * 1000;
const NATIVE_COMMENT_QUERY_CACHE_MS = HYPERBEAM_READ_CACHE_MS;
const NATIVE_COMMENT_TARGET_OWNER_CACHE_MS = 30 * 1000;
const NATIVE_COMMENT_READ_CONCURRENCY = 4;
const QUERY_DEVICE = '~query@1.0';
const LEGACY_UNSET_RELEASE_TIME = 2_147_483_647;
const nativeCommentQueryCache = new Map<string, { expiresAt: number; promise: Promise<Array<any>> }>();
const nativeReferenceStateCache = new Map<
  string,
  { expiresAt: number; promise: Promise<Map<string, ReferenceState>> }
>();
// Inits this page wrote, by their keys, until the query index lists them.
const recentReferenceInits = new Map<string, Array<string>>();
const nativePlaylistQueryCache = new Map<string, { expiresAt: number; promise: Promise<Array<NativePlaylist>> }>();
const nativePlaylistReferenceQueryCache = new Map<
  string,
  { expiresAt: number; promise: Promise<Array<NativePlaylistReference>> }
>();
const nativePreferenceReferenceQueryCache = new Map<
  string,
  { expiresAt: number; promise: Promise<Array<NativePreferenceReference>> }
>();
const nativePreferenceStateByOwner = new Map<string, NativePreferenceState>();
const nativeCommentTargetOwnerCache = new Map<string, { expiresAt: number; promise: Promise<string | null> }>();
const activeAccountOwnerCache = new Map<string, { expiresAt: number; promise: Promise<string | null> }>();
const nativePreferenceOwnerCache = new Map<string, { expiresAt: number; promise: Promise<string | null> }>();
type HomepageContinuationState = {
  pages: Array<Array<Claim>>;
  queued: Array<Claim>;
  discovered: Set<string>;
  request?: HyperbeamSearchRequest;
  cursor?: string;
  sourceExhausted: boolean;
  pending: Promise<void>;
};
const HOMEPAGE_CONTINUATION_BATCH_SIZE = 36;
const HOMEPAGE_COMPLETE_ROW_SIZE = 12;
const HOMEPAGE_CONTINUATION_CACHE_LIMIT = 24;
const homepageContinuationCache = new Map<string, HomepageContinuationState>();
let nativePreferenceWriteQueue: Promise<void> = Promise.resolve();
let hyperbeamNodeAddressPromise: Promise<string | null> | undefined;

const nativeNotificationInbox = createNativeNotificationInbox({
  account: () => getHyperbeamAccount()?.id,
  identity: async () => {
    const account = getHyperbeamAccount();
    const owner = await activeHyperbeamAccountOwner();
    return account && owner ? { id: account.id, owner } : null;
  },
  query: fetchHyperbeamQueryPaths,
  read: fetchVerifiedNativeMessage,
  follows: async (identity) => (await fetchNativeFollows(identity.id, identity.owner)).follows,
  ownComments: (profile) =>
    fetchNativeCommentCollection({ schema: NATIVE_COMMENT_SCHEMA, type: NATIVE_COMMENT_TYPE, author: profile }),
  comments: async (target) =>
    (
      await projectNativeCommentCollection(
        await fetchNativeCommentCollection({
          schema: NATIVE_COMMENT_SCHEMA,
          type: NATIVE_COMMENT_TYPE,
          'claim-id': target,
        })
      )
    ).items,
  channel: fetchNativeChannel,
  claim: resolveImmutableClaimById,
  channelUri: (id, name) => buildURI({ channelName: name.replace(/^@/, ''), channelClaimId: id }, true),
  encrypt: encryptNativePreference,
  decrypt: decryptNativePreference,
  write: (message) => activeWalletSigner().write((write) => write(message, 'notification receipt')),
});

export function fetchHyperbeamNotifications() {
  return nativeNotificationInbox.list();
}

export function updateHyperbeamNotifications(ids: Array<string | number>, operation: NotificationReceiptOperation) {
  return nativeNotificationInbox.update(ids, operation);
}

export function resetHyperbeamNotifications() {
  nativeNotificationInbox.reset();
}

export async function fetchHyperbeamResolve(params: any): Promise<any | null> {
  const urls = urlsFromResolveParams(params);
  if (!urls.length) return null;
  const immutableMediaMetadata = isObject(params?.immutable_media_metadata) ? params.immutable_media_metadata : {};

  // Every uri resolves through reads by ID: immutable routes (an ID, or a
  // claim's path in its transaction) read that unit, claim IDs read the
  // claim table, and names are found through the search index.
  const entries = await Promise.all(
    urls.map(
      async (uri): Promise<[string, any]> => [
        uri,
        await resolveStoreClaimForUri(uri)
          .then((claim) => withClaimMediaMetadata(claim, immutableMediaMetadata[uri]))
          .catch(() => null),
      ]
    )
  );
  return Object.fromEntries(
    entries.map(([uri, claim]) => [
      uri,
      claim || {
        error: {
          code: 'NOT_FOUND',
          message: `No claim was found for ${uri}`,
        },
      },
    ])
  );
}

async function resolveStoreClaimForUri(uri: string) {
  let parsed;
  try {
    parsed = parseURI(uri);
  } catch {}
  const nativeChannelLink = parsed?.streamName && isAoId(parsed.channelClaimId);
  const immutableId = immutableRouteIdFromUri(uri);
  const immutableClaim = await fetchHyperbeamImmutableResolve(uri).catch(() => null);
  if (immutableClaim?.hyperbeam?.content_restriction) return immutableClaim;
  if (immutableClaim && (nativeChannelLink || immutableClaim.hyperbeam?.commitment_verification === 'verified'))
    return matchesUploadChannel(immutableClaim, parsed) ? immutableClaim : null;
  if (immutableClaim) return immutableClaim;

  // Immutable routes are exact identities. A miss must not be reinterpreted as
  // a mutable LBRY name, which creates invalid `lbry://immutable_*` lookups and
  // leaves the corresponding tile in a permanent loading state.
  if (immutableId) return null;

  const nativeChannel = nativeChannelIdentityFromUri(uri);
  if (nativeChannel) {
    const claim = await fetchHyperbeamProfile(nativeChannel.id).catch(() => null);
    return claim?.value_type === 'channel' && claim.name.replace(/^@/, '') === safeClaimName(nativeChannel.name)
      ? claim
      : null;
  }

  // A claim ID in the uri decides. Native uploads own a bare name, so a newly
  // published upload stays reachable by its name as well as its immutable route.
  if (nativeChannelLink || !(parsed?.streamClaimId || parsed?.channelClaimId)) {
    const named = await fetchClaimByName(parsed).catch(() => null);
    if (named !== undefined || nativeChannelLink) return named ?? null;
  }
  return parsed ? legacyClaimForUri(uri, parsed) : null;
}

function matchesUploadChannel(claim: any, parsed?: LbryUrlObj) {
  if (!parsed?.channelName || !parsed.streamName) return true;
  const channel = claim.signing_channel;
  return (
    claim.hyperbeam?.commitment_verification === 'verified' &&
    channel?.name === '@' + parsed.channelName &&
    (!parsed.channelClaimId || channel.claim_id === parsed.channelClaimId)
  );
}

// One search finds a name: LBRY claims hold it as `claim-name`, the page's
// uploads as `name`. Every item of an upload carries its name and resolves
// to its reference's head, the newest first. Without one, a bare name is the
// LBRY claim that holds it, read at its current output. Undefined leaves a
// name in a channel to `legacyClaimForUri`.
async function fetchClaimByName(parsed?: LbryUrlObj): Promise<any | null | undefined> {
  const name = parsed?.streamName || parsed?.claimName;
  if (parsed?.channelName && !parsed.streamName) return undefined;
  if (!name || (parsed?.channelName && parsed.streamClaimId)) return null;

  const { ids } = await fetchSearchLocators({
    ...encodeSearchFilters({}, {}, [], [{ 'claim-name': name, name }]),
    limit: 20,
  });
  const claims = await Promise.all(ids.map((id) => resolveImmutableClaimById(id, name).catch(() => null)));
  const uploads = claims.filter(
    (claim, index) =>
      claim?.value_type === 'stream' &&
      claim.hyperbeam?.reference_id &&
      matchesUploadChannel(claim, parsed) &&
      claims.findIndex((other) => other?.claim_id === claim.claim_id) === index
  );
  uploads.sort((left, right) => {
    const timestampDelta = toNumber(right?.timestamp, 0) - toNumber(left?.timestamp, 0);
    return timestampDelta || right.claim_id.localeCompare(left.claim_id);
  });
  if (uploads[0] || parsed?.channelName) return uploads[0];
  const lbry = claims.find((claim) => isClaimId(claim?.claim_id));
  return lbry ? legacyNamedClaim(name, lbry.claim_id) : null;
}

// A uri's names resolve one part at a time: the channel first, then the
// stream inside it. A full claim ID reads the claim table; a name, with or
// without a prefix of its claim ID, is found through the search index's
// exact filters. Each candidate is checked from its own transaction.
async function legacyClaimForUri(uri: string, parsed: LbryUrlObj): Promise<any | null> {
  try {
    const channel = parsed.channelName ? await legacyNamedClaim('@' + parsed.channelName, parsed.channelClaimId) : null;
    if (parsed.channelName && channel?.value_type !== 'channel') return null;
    if (!parsed.streamName) return channel;
    const claim = await legacyNamedClaim(parsed.streamName, parsed.streamClaimId, channel?.claim_id);
    return !channel || claim?.signing_channel?.claim_id === channel.claim_id ? claim : null;
  } catch (error) {
    const restriction = readRestriction(error);
    if (!restriction) throw error;
    return contentRestrictionClaim(uri, restriction, parsed.streamName ? undefined : parsed.channelClaimId);
  }
}

async function legacyNamedClaim(name: string, prefix?: string, channelId?: string): Promise<any | null> {
  if (prefix && !/^[0-9a-f]{1,40}$/i.test(prefix)) return null;
  const id = prefix?.toLowerCase() || '';
  if (isClaimId(id)) {
    const claim = await readClaim(hyperbeamBaseUrl(), id);
    return claim?.['claim-name'] === name ? lbryClaimWithChannel(claim) : null;
  }
  // Search finds transactions that held the name; the claim table gives the
  // claim's current output.
  const where = { 'claim-name': name, ...(channelId && { 'signing-channel-id': channelId }) };
  const { ids } = await fetchSearchLocators({ where: JSON.stringify(where), limit: 20 });
  for (const txId of ids) {
    const tx = await readTransaction(hyperbeamBaseUrl(), txId).catch(() => null);
    const claims = tx ? await transactionClaims(tx) : [];
    const found = claims.find((item) => item['claim-name'] === name && item['claim-id'].startsWith(id));
    if (found) return legacyNamedClaim(name, found['claim-id']);
  }
  return null;
}

async function legacyClaimById(claimId: string): Promise<any | null> {
  try {
    const claim = await readClaim(hyperbeamBaseUrl(), claimId.toLowerCase());
    return claim && lbryClaimWithChannel(claim);
  } catch (error) {
    const restriction = readRestriction(error);
    if (!restriction) throw error;
    return contentRestrictionClaim(`lbry://restricted#${claimId}`, restriction, claimId);
  }
}

// A node's content policy answers a read with 451 (or 503 by location).
function readRestriction(error: any) {
  if (!(error instanceof LbryReadError)) return null;
  return normalizeContentRestrictionResponse(parseDeviceJson(new TextDecoder().decode(error.body)), error.status);
}

// Attach the channel whose own key verified the signature and, for a
// repost, the stream it names with that stream's channel. Every channel
// shows the profile its key last set.
async function lbryClaimWithChannel(claim: LbryClaim): Promise<any | null> {
  const node = hyperbeamBaseUrl();
  const channel = await readSigningChannel(node, claim);
  const signer = channel ? lbryClaimToSdk(await withLegacyProfileValue(channel)) : undefined;
  if (claim.kind !== 'repost') return lbryClaimToSdk(await withLegacyProfileValue(claim), signer);
  const target = await readClaim(node, claim['repost-target']);
  if (target?.kind !== 'stream') return null;
  const targetChannel = await readSigningChannel(node, target);
  const stream = lbryClaimToSdk(
    target,
    targetChannel ? lbryClaimToSdk(await withLegacyProfileValue(targetChannel)) : undefined
  );
  const uri = hyperbeamImmutableUri(stream.immutable_id);
  return lbryClaimToSdk(claim, signer, { ...stream, canonical_url: uri, permanent_url: uri });
}

function lbcAmount(dewies: bigint): string {
  const fraction = String(dewies % 100_000_000n)
    .padStart(8, '0')
    .replace(/0+$/, '');
  return `${dewies / 100_000_000n}${fraction ? '.' + fraction : ''}`;
}

// The SDK claim the UI reads, from a claim checked against its transaction.
function lbryClaimToSdk(claim: LbryClaim, channel?: any, repost?: any) {
  const name = claim['claim-name'];
  const id = claim['claim-id'];
  const permanent = `lbry://${name}#${id}`;
  return legacyClaim(
    {
      amount: lbcAmount(claim.amount),
      claim_id: id,
      claim_op: claim['claim-op'],
      name,
      value_type: claim.kind,
      canonical_url: channel ? `lbry://${channel.name}#${channel.claim_id}/${name}#${id}` : permanent,
      permanent_url: permanent,
      short_url: permanent,
      confirmations: 1,
      meta: normalizeHyperbeamClaimMeta({}),
      is_channel_signature_valid: claim.signed ? Boolean(channel) : undefined,
      value: claim.value,
    },
    claimPath(claim.id, claim.nout),
    channel,
    repost
  );
}

export async function fetchHyperbeamGet(params: any): Promise<any | null> {
  const uri = params?.uri || params?.url;
  const id = params?.id || params?.immutable_id || params?.immutableId;
  if (!uri && !id) return null;

  const claim = uri ? await resolveStoreClaimForUri(uri) : claimPathParts(id) && (await resolveImmutableClaimById(id));
  if (!claim) return null;
  if (claimPathParts(id) && claim.immutable_id !== id) return null;
  if (claimPathParts(claim.immutable_id)) return playbackPayloadFromStoreStream(claim);
  return isClaimId(claim.claim_id) ? null : playbackPayloadFromUploadClaim(claim);
}

export async function fetchHyperbeamCommentList(params: CommentListParams): Promise<CommentListResponse | null> {
  return paginateNativeComments(params, await fetchNativeCommentSource(params));
}

export async function fetchHyperbeamCommentById(params: CommentByIdParams): Promise<CommentByIdResponse | null> {
  const native = await fetchNativeCommentById(params.comment_id);
  if (!native) return null;
  const ancestors = params.with_ancestors ? await fetchNativeCommentAncestors(native) : [];
  return { item: native, items: [native], ancestors };
}

export async function fetchHyperbeamCommentCreate(params: CommentCreateParams): Promise<CommentCreateResponse | null> {
  if (!(await activeHyperbeamAccountOwner())) {
    throw new Error('Sign up or log in with the HyperBEAM account before commenting');
  }
  const comment = nativeCommentFromParams(params);
  const account = getHyperbeamAccount();
  const author = { id: account.id, name: account.name };
  const now = Math.floor(Date.now() / 1000);
  if (params.dry_run) return commentFromHyperbeam('dry-run', comment, author, now);
  // A comment is a reference to its item; the reference's ID is the comment's.
  const [itemId, commentId] = await activeWalletSigner().write(async (write) => {
    const itemId = await write(nativeCommentItem(comment), 'comment');
    return [itemId, await write(referenceInitMessage(itemId, Date.now()), 'comment reference')];
  });
  clearNativeCommentCaches();
  const written = await fetchNativeComment(commentId);
  if (written?.hyperbeam_item_id !== itemId) throw new Error('HyperBEAM native comment failed commitment verification');
  return written;
}

export function hyperbeamPreferencesEnabled(): boolean {
  return Boolean(hyperbeamBaseUrl());
}

export async function fetchHyperbeamPreferenceGet(params: { key?: string } = {}): Promise<Record<string, any>> {
  if (!getHyperbeamAccount()) return params.key ? { [String(params.key)]: null } : {};
  const owner = await fetchNativePreferenceOwner();
  if (!owner) throw new Error('The HyperBEAM preference wallet could not be authenticated');

  const state = await fetchNativePreferenceState(owner);
  if (!params.key) return state?.preferences || {};
  const key = normalizeNativePreferenceKey(params.key);
  return { [key]: state?.preferences[key] ?? null };
}

export async function fetchHyperbeamPreferenceSet(params: { key?: string; value?: any }): Promise<Record<string, any>> {
  if (!getHyperbeamAccount()) throw new Error('Sign up or log in with the HyperBEAM account before saving preferences');
  const key = normalizeNativePreferenceKey(params?.key);
  const preferenceValue = normalizeNativePreferenceValue(key, params?.value);
  let written: Record<string, any> | undefined;
  const write = nativePreferenceWriteQueue.then(async () => {
    written = await writeNativePreference(key, preferenceValue);
  });
  nativePreferenceWriteQueue = write.catch(() => {});
  await write;
  return written;
}

async function writeNativePreference(key: string, preferenceValue: any): Promise<Record<string, any>> {
  const owner = await fetchNativePreferenceOwner();
  if (!owner) throw new Error('The HyperBEAM preference wallet could not be authenticated');
  const current = await fetchNativePreferenceState(owner);
  const preferences = { ...current?.preferences, [key]: preferenceValue };
  const timestamp = Math.max(Date.now(), (current?.reference.timestamp || 0) + 1);
  const envelope = await encryptNativePreference(nativePreferencePlaintext(preferences), owner);
  const snapshotMessage = nativePreferenceSnapshotMessage(envelope, timestamp);
  const { snapshotId, snapshot, referenceMessageId } = await activeWalletSigner().write(async (write) => {
    const snapshotId = await write(snapshotMessage, 'preference snapshot');
    nativePreferenceReferenceQueryCache.clear();
    const snapshot = await readNativeWriteBack(() => fetchNativePreferenceSnapshotById(snapshotId));
    if (!snapshot || snapshot.owner !== owner || snapshot.updated_at !== timestamp) {
      throw new Error('HyperBEAM preference snapshot failed commitment or ownership verification');
    }

    const referenceMessage = current
      ? nativePreferenceReferenceSetMessage(current.reference.reference_id, snapshotId, timestamp, owner)
      : nativePreferenceReferenceInitMessage(snapshotId, timestamp, owner);
    return { snapshotId, snapshot, referenceMessageId: await write(referenceMessage, 'preference reference') };
  });
  nativePreferenceReferenceQueryCache.clear();
  const reference = await readNativeWriteBack(() => fetchNativePreferenceReferenceMessageById(referenceMessageId));
  const referenceId = current?.reference.reference_id || referenceMessageId;
  if (
    !reference ||
    reference.owner !== owner ||
    reference.reference_id !== referenceId ||
    reference.reference_value !== snapshotId ||
    reference.timestamp !== timestamp ||
    reference.is_init === Boolean(current)
  ) {
    throw new Error('HyperBEAM preference reference failed commitment or ownership verification');
  }

  nativePreferenceStateByOwner.set(owner, { reference, snapshot, preferences });

  // Both immutable writes were read back and cryptographically verified above.
  // Discovery is eventually consistent and must not be a synchronous write
  // acknowledgement: querying here made a valid save depend on the listener
  // indexing the just-written reference in the same request turn.
  return { [key]: preferenceValue };
}

async function fetchNativePreferenceOwner(): Promise<string | null> {
  const accountId = getHyperbeamAccount()?.id || '';
  return cachedNativeQuery(nativePreferenceOwnerCache, accountId, async () => {
    const owner = await activeWalletSigner().owner();
    if (!owner) throw new Error('The HyperBEAM session has no owner');
    return owner;
  }).catch(() => null);
}

async function fetchNativePreferenceState(owner: string): Promise<NativePreferenceState | null> {
  const locallyVerified = nativePreferenceStateByOwner.get(owner);
  // `device` is a system key the node's match index does not index, so it
  // cannot be a query selector; normalizeNativePreferenceReference verifies
  // the device on every fetched candidate instead.
  const references = await fetchNativePreferenceReferenceCollection({
    'reference-type': NATIVE_PREFERENCE_REFERENCE_TYPE,
    'preference-owner': owner,
  });
  const init = canonicalNativePreferenceReference(references, owner);
  if (!init) return latestNativePreferenceState(null, locallyVerified || null);
  const candidates = (
    await fetchReferenceSets(init.committer, init.reference_id, fetchNativePreferenceReferenceMessageById)
  ).filter(
    (candidate) => candidate.reference_type === NATIVE_PREFERENCE_REFERENCE_TYPE && candidate.preference_owner === owner
  );
  const reference = projectNativePreferenceReference(init, candidates);
  const snapshot = await fetchNativePreferenceSnapshotById(reference.reference_value);
  if (!snapshot || snapshot.owner !== owner || snapshot.encrypted_for !== owner) return null;

  const plaintext = await decryptNativePreference(snapshot, owner);
  const preferences = parseNativePreferencePlaintext(plaintext);
  if (!preferences) return latestNativePreferenceState(null, locallyVerified || null);
  const discovered = { reference, snapshot, preferences };
  const current = latestNativePreferenceState(discovered, locallyVerified || null);
  if (!current) return null;
  nativePreferenceStateByOwner.set(owner, current);
  return current;
}

async function fetchNativePreferenceReferenceCollection(
  selectors: Record<string, any>
): Promise<Array<NativePreferenceReference>> {
  const request = nativeQueryRequest(selectors);
  const key = stableJson(request);
  return cachedNativeQuery(nativePreferenceReferenceQueryCache, key, async () => {
    const paths = uniquePaths(queryPaths(await fetchPublicQueryJson(request)));
    const references = await Promise.all(paths.map(fetchNativePreferenceReferenceMessageById));
    return references.filter((reference): reference is NativePreferenceReference => {
      if (!reference) return false;
      return Object.entries(selectors).every(([selector, expected]) => {
        const fieldName = selector.replace(/-([a-z])/g, (_, character) => `_${character}`);
        return reference[fieldName] === expected;
      });
    });
  });
}

async function fetchNativePreferenceReferenceMessageById(id: string): Promise<NativePreferenceReference | null> {
  const verified = await fetchVerifiedReference(id);
  if (!verified) return null;
  return normalizeNativePreferenceReference({
    ...verified.payload,
    message_id: verified.messageId,
    'hyperbeam-owner': verified.owner,
    'hyperbeam-committer': verified.committers[0],
  });
}

async function fetchNativePreferenceSnapshotById(id: string): Promise<NativePreferenceSnapshot | null> {
  if (!isNativeMessageId(id)) return null;
  const normalizedId = id.replace(/^\/+/, '');
  const verified = await fetchVerifiedNativeMessage(normalizedId);
  if (!verified) return null;
  return normalizeNativePreferenceSnapshot({
    ...verified.payload,
    message_id: normalizedId,
    'hyperbeam-owner': verified.owner,
  });
}

// Preferences and notification receipts are encrypted in the browser to the
// owner's wallet, as private playlists are.
async function encryptNativePreference(plaintext: string, owner: string): Promise<NativePreferenceEnvelope> {
  const recipient = await ownerRecipient(owner);
  return { ...(await encryptWeavemailEnvelope(plaintext, recipient, NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES)), owner };
}

async function decryptNativePreference(envelope: WeavemailEnvelope, owner: string): Promise<string> {
  return decryptWeavemailEnvelope(envelope, await ownerUnwrap(owner), NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES);
}

// The signed-in account's wallet seals to its public key and opens what was
// sealed to it.
async function ownerRecipient(owner: string) {
  const signer = activeWalletSigner();
  if ((await signer.owner()) !== owner) throw new Error('The signed-in wallet is not this owner');
  return signer.recipient();
}

async function ownerUnwrap(owner: string) {
  const signer = activeWalletSigner();
  if ((await signer.owner()) !== owner) throw new Error('The signed-in wallet is not this owner');
  return (wrapped: Uint8Array, wrap: KeyWrap) => signer.unwrap(wrapped, wrap);
}

export async function recoverHyperbeamAccountProfile(
  saved: { name: string; id: string } | null,
  owner: string
): Promise<{ name: string; id: string } | null> {
  // The saved profile proves itself by its own id; only an unknown or stale
  // profile falls back to discovering the wallet's channels: its channel
  // items, then the references it signed that name them.
  if (saved && (await verifyHyperbeamAccountProfile(saved, owner))) return saved;

  const paths = await fetchHyperbeamQueryPaths({ type: 'channel' });
  const items = await Promise.all(paths.map((id) => fetchVerifiedNativeMessage(id)));
  const references = await Promise.all(
    items
      .filter((item) => item?.owner === owner && normalizeNativeChannel(item.payload))
      .map((item) => fetchReferencesNaming(item.messageId))
  );
  const ids = [...new Set(references.flat().map((init) => init.id))];
  const channels = await Promise.all(ids.map(fetchNativeChannel));
  const profiles = channels
    .filter((channel) => channel?.owner === owner)
    .map((channel) => ({ id: channel.id, name: channel.name }));
  // Reads under verification swallow transport errors, so an empty result is
  // not a final answer: throw and let the caller keep its saved account.
  const profile =
    profiles.find((candidate) => candidate.id === saved?.id) ||
    profiles.sort((left, right) => left.id.localeCompare(right.id))[0];
  if (!profile) throw new Error('The HyperBEAM account could not be verified.');
  return profile;
}

export async function verifyHyperbeamAccountProfile(
  account: { name: string; id: string },
  knownOwner?: string | null
): Promise<boolean> {
  if (!account || !(isNativeMessageId(account.id) || isLegacyChannelId(account.id)) || !account.name) return false;
  const [channel, walletOwner] = await Promise.all([
    fetchNativeChannel(account.id),
    knownOwner || fetchNativePreferenceOwner(),
  ]);
  return Boolean(channel && walletOwner && channel.owner === walletOwner && channel.name === account.name);
}

// ── Channels: stock reference@1.0 ───────────────────────────────────────────
// A channel is a reference whose value is its current profile item
// (`nativeChannels.ts`). Its ID is the channel's identity; its authority owns
// the channel.

type NativeChannel = NativeChannelProfile & {
  id: string;
  owner: string;
  item_id: string;
  timestamp: number;
  // A legacy channel's claim images, shown while no edit sets its own.
  thumbnail_url?: string;
  cover_url?: string;
};

function profileWriteKey(id: string): string {
  return `hyperbeam-profile:${hyperbeamBaseUrl()}:${id}`;
}

// The channel a reference names now, or null when its head is not a channel
// item signed by the reference's authority.
async function fetchNativeChannel(id: string): Promise<NativeChannel | null> {
  // A legacy channel's claim names its key, so its owner is that key's address.
  if (isLegacyChannelId(id)) {
    const channel = await fetchLegacyChannel(hyperbeamBaseUrl(), id).catch(() => null);
    return channel && withLegacyProfile(channel);
  }
  const init = await fetchReferenceMessage(id);
  if (!init?.is_init) return null;
  const current = await fetchReferenceItem(init);
  return current && nativeChannelFromItem(init, current.item);
}

// The state of the reference that a legacy channel's key holds for its claim
// (`legacyProfileReferenceKeys`). Another key's reference never counts.
async function legacyProfileState(channel: LegacyChannel): Promise<ReferenceState | undefined> {
  return (await fetchReferenceStates(legacyProfileReferenceKeys(channel.id))).get(channel.owner);
}

// The channel with the profile that state names, when it is a profile item
// with the claim's name. Images the profile does not set are the claim's.
function editedLegacyChannel(channel: LegacyChannel, state: ReferenceState | undefined): LegacyChannel {
  const profile = state && normalizeNativeChannel(state.item.payload);
  return profile?.name === channel.name ? { ...channel, ...profile, item_id: state.item.messageId } : channel;
}

// A legacy channel as readers show it. An edit that cannot be read now
// leaves the claim's own profile.
async function withLegacyProfile(channel: LegacyChannel): Promise<LegacyChannel> {
  return editedLegacyChannel(channel, await legacyProfileState(channel).catch(() => undefined));
}

// A channel claim's value with the profile its key last set.
async function withLegacyProfileValue(claim: LbryClaim): Promise<LbryClaim> {
  const channel = await legacyChannel(claim).catch(() => null);
  const edited = channel && (await withLegacyProfile(channel));
  if (!edited || edited.item_id === channel.item_id) return claim;
  const { thumbnail, cover } = nativeChannelResult(edited).value;
  return {
    ...claim,
    value: { ...claim.value, title: edited.title, description: edited.description, thumbnail, cover },
  };
}

function nativeChannelFromItem(init: ReferenceMessage, item: VerifiedNativeMessage): NativeChannel | null {
  // A legacy channel's profile reference edits that channel; it is not one.
  if (legacyProfileReferenceId(init.payload)) return null;
  const profile = normalizeNativeChannel(item.payload);
  return (
    profile && {
      ...profile,
      id: init.id,
      owner: item.owner,
      item_id: item.messageId,
      timestamp: Number(init.timestamp ?? 0n),
    }
  );
}

// The fields `immutableClaimFromHyperbeam` reads for a channel, also as the
// signing channel of an upload.
function nativeChannelResult(channel: NativeChannel): Record<string, any> {
  const image = (id: string, url = '') =>
    id ? { url: hyperbeamReadUrl(hyperbeamBaseUrl(), id) } : url ? { url } : undefined;
  return {
    type: 'channel',
    name: channel.name,
    timestamp: Math.floor(channel.timestamp / 1000),
    value: compactParams({
      title: channel.title,
      description: channel.description,
      thumbnail: image(channel.avatar_id, channel.thumbnail_url),
      cover: image(channel.banner_id, channel.cover_url),
    }),
  };
}

async function nativeChannelClaim(channel: NativeChannel): Promise<any | null> {
  const claim = immutableClaimFromHyperbeam(nativeChannelResult(channel), channel.id);
  if (!claim) return null;
  const activeOwner = await activeHyperbeamAccountOwner();
  return {
    ...claim,
    is_my_output: Boolean(activeOwner && activeOwner === channel.owner),
    hyperbeam: {
      ...claim.hyperbeam,
      reference_id: channel.id,
      item_id: channel.item_id,
      owner: channel.owner,
      committers: [channel.owner],
      commitment_verification: 'verified',
      avatar_id: channel.avatar_id,
      banner_id: channel.banner_id,
    },
  };
}

export async function fetchHyperbeamProfile(id: string): Promise<any> {
  const channel = await fetchNativeChannel(id);
  const claim = channel && (await nativeChannelClaim(channel));
  if (!claim) throw new Error('Profile could not be verified');
  return claim;
}

// An edit is a new profile item with the same handle, then a set.
export async function fetchHyperbeamProfileSave(
  id: string,
  previousId: string,
  metadata: ProfileMetadata
): Promise<any> {
  if (isLegacyChannelId(id)) return saveLegacyProfile(id, previousId, metadata);
  return serializeUploadWrite(profileWriteKey(id), async () => {
    const init = await fetchReferenceMessage(id);
    const owner = await activeHyperbeamAccountOwner();
    if (!init?.is_init || !owner || referenceAuthority(init) !== owner)
      throw new Error('Only the profile owner can edit this profile');
    const current = await fetchReferenceItem(init);
    const channel = current && nativeChannelFromItem(init, current.item);
    if (!channel) throw new Error('Profile could not be verified');
    if (channel.item_id !== previousId) throw new Error('This profile changed. Reload the editor before saving.');
    const itemId = await activeWalletSigner().write(async (write) => {
      const itemId = await write(nativeChannelItem(channel.name, metadata), 'profile');
      await setNativeReference(write, { init, head: current.head }, itemId, 'profile edit');
      return itemId;
    });
    const saved = await fetchNativeChannel(id);
    if (saved?.item_id !== itemId) throw new Error('HyperBEAM did not confirm the profile edit.');
    return nativeChannelClaim(saved);
  });
}

// A legacy channel's edit is a new profile item with the claim's name, then a
// set on the reference its key holds for the claim, or that reference's init
// at the first edit.
async function saveLegacyProfile(id: string, previousId: string, metadata: ProfileMetadata): Promise<any> {
  const keys = legacyProfileReferenceKeys(id);
  return serializeUploadWrite(profileWriteKey(id), async () => {
    nativeReferenceStateCache.delete(stableJson(keys));
    const [claim, owner] = await Promise.all([
      fetchLegacyChannel(hyperbeamBaseUrl(), id),
      activeHyperbeamAccountOwner(),
    ]);
    if (!claim || !owner || claim.owner !== owner) throw new Error('Only the profile owner can edit this profile');
    const current = await legacyProfileState(claim);
    const channel = editedLegacyChannel(claim, current);
    if (channel.item_id !== previousId) throw new Error('This profile changed. Reload the editor before saving.');
    const itemId = await activeWalletSigner().write(async (write) => {
      const itemId = await write(nativeChannelItem(channel.name, metadata), 'profile');
      await writeReferenceValue(write, keys, current, itemId, 'profile edit');
      return itemId;
    });
    const saved = await fetchNativeChannel(id);
    if (saved?.item_id !== itemId) throw new Error('HyperBEAM did not confirm the profile edit.');
    return nativeChannelClaim(saved);
  });
}

export async function fetchHyperbeamChannelListMine(
  page: number = 1,
  pageSize: number = 99999
): Promise<ChannelListResponse> {
  const account = getHyperbeamAccount();
  const owner = await activeHyperbeamAccountOwner();
  if (!account || !owner) return { items: [], page, page_size: pageSize, total_items: 0, total_pages: 0 };

  const [claim, uploads] = await Promise.all([
    fetchHyperbeamProfile(account.id),
    fetchNativeChannelClaimSearch({ page: 1, page_size: 100 }, [account.id]).catch(() => null),
  ]);
  const items =
    claim?.value_type === 'channel'
      ? [
          {
            ...claim,
            is_my_output: true,
            meta: uploads ? { ...claim.meta, claims_in_channel: uploads.total_items } : claim.meta,
          },
        ]
      : [];
  return {
    items,
    page,
    page_size: pageSize,
    total_items: items.length,
    total_pages: items.length ? 1 : 0,
  };
}

export type NativePlaylistWriteParams = {
  title: string;
  description?: string;
  thumbnail_url?: string;
  tags?: Array<string>;
  languages?: Array<string>;
  items: Array<string>;
  reference_id?: string;
  visibility?: 'private' | 'public';
};

export async function fetchHyperbeamPlaylistListMine(
  options: CollectionListOptions = {}
): Promise<CollectionListResponse> {
  const account = getHyperbeamAccount();
  const owner = await activeHyperbeamAccountOwner();
  const page = Math.max(1, toNumber(options.page, 1));
  const pageSize = Math.max(1, Math.min(100, toNumber(options.page_size, 50)));
  if (!account || !owner) return emptyCollectionList(page, pageSize);

  const snapshots = activeNativePlaylists(
    await fetchNativePlaylistCollection({
      schema: NATIVE_PLAYLIST_SCHEMA,
      type: NATIVE_PLAYLIST_TYPE,
      'profile-id': account.id,
    })
  ).filter((playlist) => verifiedNativeOwnerMatches(playlist.owner, owner));
  const references = // `device` is a system key the node's match index does not index, so it
    // cannot be a query selector; normalizeNativePlaylistReference verifies
    // the device on every fetched candidate instead.
    (
      await fetchNativePlaylistReferenceCollection({
        'reference-type': NATIVE_PLAYLIST_REFERENCE_TYPE,
        'profile-id': account.id,
      })
    ).filter((reference) => reference.is_init && verifiedNativeOwnerMatches(reference.owner, owner));
  const referenced = (
    await Promise.all(references.map((reference) => fetchNativePlaylistForReference(reference).catch(() => null)))
  ).filter(Boolean) as Array<{
    reference: NativePlaylistReference;
    playlist: NativePlaylist;
    snapshotIds: Array<string>;
  }>;
  const referencedSnapshotIds = new Set(referenced.flatMap(({ snapshotIds }) => snapshotIds));
  const items = referenced
    .filter(({ playlist }) => playlist.state !== 'deleted')
    .map(({ reference, playlist }) => nativePlaylistClaim(playlist, true, reference.reference_id))
    .concat(
      snapshots
        .filter((playlist) => !referencedSnapshotIds.has(playlist.message_id))
        .map((playlist) => nativePlaylistClaim(playlist, true))
    )
    .sort((left, right) => Number(right.timestamp || 0) - Number(left.timestamp || 0));
  const start = (page - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page,
    page_size: pageSize,
    total_items: items.length,
    total_pages: items.length ? Math.ceil(items.length / pageSize) : 0,
  };
}

async function nativePlaylistReferenceClaim(reference: NativePlaylistReference): Promise<Claim | null> {
  const resolved = await fetchNativePlaylistForReference(reference);
  if (!resolved) return null;
  const viewerOwner = await activeHyperbeamAccountOwner();
  return nativePlaylistClaim(
    resolved.playlist,
    viewerOwner === resolved.reference.owner,
    resolved.reference.reference_id
  );
}

function playlistWriteKey(referenceId: string): string {
  return `hyperbeam-playlist-versions:${hyperbeamBaseUrl()}:${referenceId}`;
}

export async function fetchHyperbeamPlaylistSave(params: NativePlaylistWriteParams): Promise<Claim> {
  return serializeUploadWrite(playlistWriteKey(params.reference_id || 'create'), () => saveHyperbeamPlaylist(params));
}

async function saveHyperbeamPlaylist(params: NativePlaylistWriteParams): Promise<Claim> {
  const account = getHyperbeamAccount();
  const owner = await activeHyperbeamAccountOwner();
  if (!account || !owner) throw new Error('Sign up or log in with the HyperBEAM account before saving playlists');

  let reference: NativePlaylistReference | null = null;
  let currentPlaylist: NativePlaylist | null = null;
  if (params.reference_id) {
    if (!isNativeMessageId(params.reference_id)) throw new Error('Playlist reference ID is invalid');
    const current = await fetchNativePlaylistReferenceById(params.reference_id);
    if (!current || current.owner !== owner || current.profile_id !== account.id) {
      throw new Error('Playlist reference failed commitment or ownership verification');
    }
    const resolved = await fetchNativePlaylistForReference(current);
    if (!resolved) throw new Error('Playlist reference does not resolve to a verified snapshot');
    if (resolved.playlist.state === 'deleted') throw new Error('This playlist has been deleted');
    reference = resolved.reference;
    currentPlaylist = resolved.playlist;
  }

  const currentVisibility = currentPlaylist?.visibility === 'private' ? 'private' : currentPlaylist ? 'public' : null;
  const visibility = params.visibility || currentVisibility || 'private';
  if (currentVisibility === 'public' && visibility === 'private') {
    throw new Error('A public playlist cannot be made private because its published history remains public');
  }

  const timestamp = Math.max(Date.now(), (reference?.timestamp || 0) + 1);
  const playlistMessage = nativePlaylistMessage({
    ...params,
    profileId: account.id,
    profileName: account.name,
    createdAt: currentPlaylist?.created_at || timestamp,
    updatedAt: timestamp,
  });
  validateNativePlaylistWrite(playlistMessage, owner);

  const message =
    visibility === 'private' ? await nativePrivatePlaylistMessage(playlistMessage, owner) : playlistMessage;
  const { messageId, written, referenceMessageId } = await activeWalletSigner().write(async (write) => {
    const messageId = await write(message, visibility === 'private' ? 'private playlist' : 'playlist');
    nativePlaylistQueryCache.clear();
    const written = await fetchNativePlaylistSnapshotById(messageId);
    if (!written || written.owner !== owner || written.message_id !== messageId) {
      throw new Error('HyperBEAM native playlist failed commitment or ownership verification');
    }

    const referenceMessage = reference
      ? nativePlaylistReferenceSetMessage({
          profileId: account.id,
          profileName: account.name,
          owner,
          referenceId: reference.reference_id,
          snapshotId: messageId,
          timestamp,
        })
      : nativePlaylistReferenceInitMessage({
          profileId: account.id,
          profileName: account.name,
          owner,
          snapshotId: messageId,
          timestamp,
        });
    return { messageId, written, referenceMessageId: await write(referenceMessage, 'playlist reference') };
  });
  nativePlaylistReferenceQueryCache.clear();
  const verifiedReference = await fetchNativePlaylistReferenceMessageById(referenceMessageId);
  const referenceId = reference?.reference_id || referenceMessageId;
  if (
    !verifiedReference ||
    verifiedReference.owner !== owner ||
    verifiedReference.profile_id !== account.id ||
    verifiedReference.reference_id !== referenceId ||
    verifiedReference.reference_value !== messageId ||
    verifiedReference.timestamp !== timestamp ||
    verifiedReference.is_init === Boolean(reference)
  ) {
    throw new Error('HyperBEAM playlist reference failed commitment or ownership verification');
  }
  rememberUploadVersion(playlistWriteKey(referenceId), referenceMessageId);
  return nativePlaylistClaim(written, true, referenceId);
}

export async function fetchHyperbeamPlaylistDelete(referenceId: string): Promise<Claim> {
  return serializeUploadWrite(playlistWriteKey(referenceId), async () => {
    const owner = await activeHyperbeamAccountOwner();
    const init = await fetchNativePlaylistReferenceById(referenceId).catch(() => null);
    if (!owner || !init)
      throw new Error('Could not verify playlist ownership. Check your connection and sign-in, then retry.');
    if (init.owner !== owner) throw new Error('Only the playlist owner can delete this playlist');
    nativePlaylistReferenceQueryCache.clear();
    const current = await fetchNativePlaylistForReference(init);
    if (!current) throw new Error('Playlist could not be verified. Nothing was deleted.');
    if (current.playlist.state === 'deleted') return nativePlaylistClaim(current.playlist, true, referenceId);
    const timestamp = Math.max(Date.now(), current.reference.timestamp + 1);
    const { setId, deleted } = await activeWalletSigner().write(async (write) => {
      const snapshotId = await write(nativePlaylistDeletionMessage(current.reference, timestamp), 'playlist deletion');
      const set = nativePlaylistReferenceSetMessage({
        profileId: init.profile_id,
        profileName: init.profile_name,
        owner,
        referenceId,
        snapshotId,
        timestamp,
        deleted: true,
        previousReference: current.reference.message_id,
      });
      const evidence = await fetchVerifiedNativeMessage(snapshotId);
      const expected = {
        ...current.reference,
        reference_value: snapshotId,
        timestamp,
        is_init: false,
        playlist_state: 'deleted' as const,
        previous_reference: current.reference.message_id,
      };
      const deleted =
        evidence && playlistDeletionSnapshot(evidence.payload, snapshotId, evidence.owner, init, expected);
      if (!deleted) throw new Error('Playlist deletion snapshot could not be verified');
      const setId = await write(set, 'playlist deletion reference');
      const verifiedSet = await fetchNativePlaylistReferenceMessageById(setId);
      if (!verifiedSet || !playlistDeletionSnapshot(evidence.payload, snapshotId, evidence.owner, init, verifiedSet)) {
        throw new Error('Playlist deletion reference could not be verified');
      }
      return { setId, deleted };
    });
    rememberUploadVersion(playlistWriteKey(referenceId), setId);
    nativePlaylistReferenceQueryCache.clear();
    nativePlaylistQueryCache.clear();
    const selected = await fetchNativePlaylistForReference(init);
    if (!selected || selected.playlist.state !== 'deleted') {
      throw new Error('The playlist changed while deleting. Refresh and try again.');
    }
    return nativePlaylistClaim(deleted, true, referenceId);
  });
}

async function fetchNativePlaylistReferenceCollection(
  selectors: Record<string, any>
): Promise<Array<NativePlaylistReference>> {
  const request = nativeQueryRequest(selectors);
  const key = stableJson(request);
  return cachedNativeQuery(nativePlaylistReferenceQueryCache, key, async () => {
    const paths = uniquePaths(queryPaths(await fetchPublicQueryJson(request)));
    const references = await Promise.all(paths.map(fetchNativePlaylistReferenceMessageById));
    return references.filter((reference): reference is NativePlaylistReference => {
      if (!reference) return false;
      return Object.entries(selectors).every(([selector, expected]) => {
        const fieldName = selector.replace(/-([a-z])/g, (_, character) => `_${character}`);
        return reference[fieldName] === expected;
      });
    });
  });
}

async function fetchNativePlaylistReferenceMessageById(id: string): Promise<NativePlaylistReference | null> {
  const verified = await fetchVerifiedReference(id);
  if (!verified) return null;
  return normalizeNativePlaylistReference({
    ...verified.payload,
    message_id: verified.messageId,
    'hyperbeam-owner': verified.owner,
    'hyperbeam-committer': verified.committers[0],
  });
}

async function fetchNativePlaylistReferenceById(referenceId: string): Promise<NativePlaylistReference | null> {
  const reference = await fetchNativePlaylistReferenceMessageById(referenceId);
  return reference?.is_init && reference.reference_id === referenceId ? reference : null;
}

async function fetchNativePlaylistForReference(
  init: NativePlaylistReference
): Promise<{ reference: NativePlaylistReference; playlist: NativePlaylist; snapshotIds: Array<string> } | null> {
  if (!init.is_init) return null;
  // `device` stays out of the selectors (unindexed system key); the device is
  // verified per candidate during normalization.
  const discovered = (
    await fetchReferenceSets(init.committer, init.reference_id, fetchNativePlaylistReferenceMessageById)
  ).filter((candidate) => candidate.reference_type === NATIVE_PLAYLIST_REFERENCE_TYPE);
  // Locator hints bridge query lag, but every hinted reference is reverified.
  const hinted = await Promise.all(
    uploadVersionHints(playlistWriteKey(init.reference_id)).map(fetchNativePlaylistReferenceMessageById)
  );
  const deletions = new Map<string, NativePlaylist>();
  const candidates: NativePlaylistReference[] = [];
  for (const candidate of [...discovered, ...hinted].filter(Boolean)) {
    if (candidate.playlist_state === 'deleted') {
      const evidence = await fetchVerifiedNativeMessage(candidate.reference_value);
      const deletion =
        evidence &&
        playlistDeletionSnapshot(evidence.payload, candidate.reference_value, evidence.owner, init, candidate);
      if (!deletion) continue;
      deletions.set(candidate.message_id, deletion);
    }
    candidates.push(candidate);
  }
  const reference = projectNativePlaylistReference(init, candidates);
  const playlist =
    deletions.get(reference.message_id) || (await fetchNativePlaylistSnapshotById(reference.reference_value));
  if (
    !playlist ||
    playlist.owner !== init.owner ||
    playlist.profile_id !== init.profile_id ||
    (init.profile_name && playlist.profile_name !== init.profile_name)
  ) {
    return null;
  }
  const snapshotIds = [
    init.reference_value,
    ...candidates
      .filter(
        (candidate) =>
          candidate.reference_id === init.reference_id &&
          candidate.owner === init.owner &&
          candidate.profile_id === init.profile_id
      )
      .map((candidate) => candidate.reference_value),
  ];
  return { reference, playlist, snapshotIds: Array.from(new Set(snapshotIds)) };
}

async function fetchNativePlaylistCollection(selectors: Record<string, any>): Promise<Array<NativePlaylist>> {
  const request = nativeQueryRequest(selectors);
  const key = stableJson(request);
  return cachedNativeQuery(nativePlaylistQueryCache, key, async () => {
    const paths = uniquePaths(queryPaths(await fetchPublicQueryJson(request)));
    const playlists = await resolveNativePlaylistPaths(paths);
    return playlists.filter((playlist) =>
      Object.entries(selectors).every(([selector, expected]) => {
        const fieldName = selector.replace(/-([a-z])/g, (_, character) => `_${character}`);
        return playlist[fieldName] === expected;
      })
    );
  });
}

async function resolveNativePlaylistPaths(paths: Array<string>): Promise<Array<NativePlaylist>> {
  const playlists: Array<NativePlaylist | null> = Array.from({ length: paths.length }, () => null);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(paths.length, NATIVE_COMMENT_READ_CONCURRENCY) }, async () => {
    while (cursor < paths.length) {
      const index = cursor++;
      playlists[index] = await fetchNativePlaylistById(paths[index]);
    }
  });
  await Promise.all(workers);
  return playlists.filter((playlist): playlist is NativePlaylist => Boolean(playlist));
}

async function fetchNativePlaylistById(id: string): Promise<NativePlaylist | null> {
  if (!isNativeMessageId(id)) return null;
  const verified = await fetchVerifiedNativeMessage(id.replace(/^\/+/, ''));
  return verified && nativePlaylistFromRecord(verified);
}

async function nativePlaylistFromRecord(verified: VerifiedNativeMessage): Promise<NativePlaylist | null> {
  const playlist = normalizeNativePlaylist({
    ...verified.payload,
    message_id: verified.messageId,
    'hyperbeam-owner': verified.owner,
  });
  if (!playlist) return null;
  const profile = await verifiedNativePlaylistProfile(playlist);
  return profile ? { ...playlist, profile_name: profile.name } : null;
}

async function fetchNativePlaylistSnapshotById(id: string): Promise<NativePlaylist | null> {
  if (!isNativeMessageId(id)) return null;
  const verified = await fetchVerifiedNativeMessage(id.replace(/^\/+/, ''));
  return verified && nativePlaylistSnapshotFromRecord(verified);
}

async function nativePlaylistSnapshotFromRecord(verified: VerifiedNativeMessage): Promise<NativePlaylist | null> {
  const publicPlaylist = await nativePlaylistFromRecord(verified);
  if (publicPlaylist) return { ...publicPlaylist, visibility: 'public' };
  return nativePrivatePlaylistFromRecord(verified);
}

async function nativePrivatePlaylistFromRecord(verified: VerifiedNativeMessage): Promise<NativePlaylist | null> {
  const snapshot = normalizeNativePrivatePlaylistSnapshot({
    ...verified.payload,
    message_id: verified.messageId,
    'hyperbeam-owner': verified.owner,
  });
  if (!snapshot || snapshot.owner !== verified.owner) return null;
  const viewerOwner = await activeHyperbeamAccountOwner();
  if (!viewerOwner || viewerOwner !== snapshot.owner || snapshot.encrypted_for !== viewerOwner) return null;

  let plaintext;
  try {
    const unwrap = await ownerUnwrap(viewerOwner);
    plaintext = await decryptWeavemailEnvelope(snapshot, unwrap, NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES);
  } catch {
    return null;
  }
  const playlist = parseNativePrivatePlaylistPlaintext(plaintext, snapshot);
  if (!playlist || playlist.owner !== viewerOwner) return null;
  const profile = await verifiedNativePlaylistProfile(playlist);
  return profile ? { ...playlist, profile_name: profile.name, visibility: 'private' } : null;
}

async function verifiedNativePlaylistProfile(playlist: NativePlaylist): Promise<{ name: string } | null> {
  const channel = await fetchNativeChannel(playlist.profile_id);
  if (!channel || channel.owner !== playlist.owner || (playlist.profile_name && playlist.profile_name !== channel.name))
    return null;
  return { name: channel.name };
}

function nativePlaylistMessage(
  params: NativePlaylistWriteParams & {
    profileId: string;
    profileName?: string;
    createdAt: number;
    updatedAt: number;
  }
): Record<string, any> {
  const tags = (params.tags || []).map(String);
  const languages = (params.languages || []).map(String);
  return compactParams({
    schema: NATIVE_PLAYLIST_SCHEMA,
    type: NATIVE_PLAYLIST_TYPE,
    'profile-id': params.profileId,
    'profile-name': params.profileName,
    title: params.title,
    description: params.description,
    'thumbnail-url': params.thumbnail_url,
    'tags-json': JSON.stringify(tags),
    'languages-json': JSON.stringify(languages),
    'items-json': nativePlaylistItemsJson(params.items),
    'item-count': params.items.length,
    'created-at': params.createdAt,
    'updated-at': params.updatedAt,
    'signature-scope': NATIVE_PLAYLIST_SIGNATURE_SCOPE,
  });
}

async function nativePrivatePlaylistMessage(
  playlistMessage: Record<string, any>,
  owner: string
): Promise<Record<string, any>> {
  const sealed = await encryptWeavemailEnvelope(
    nativePrivatePlaylistPlaintext(playlistMessage),
    await ownerRecipient(owner),
    NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES
  );
  const envelope = normalizeNativePrivatePlaylistEnvelope({
    ...sealed,
    'encryption-format': NATIVE_PRIVATE_PLAYLIST_ENCRYPTION_FORMAT,
    purpose: NATIVE_PRIVATE_PLAYLIST_PURPOSE,
    owner,
  });
  if (!envelope) throw new Error('The browser produced an invalid private playlist encryption envelope');
  return nativePrivatePlaylistSnapshotMessage(envelope);
}

function validateNativePlaylistWrite(message: Record<string, any>, owner: string) {
  const candidate = normalizeNativePlaylist({
    ...message,
    message_id: 'v'.repeat(43),
    'hyperbeam-owner': owner,
  });
  if (!candidate) throw new Error('Native playlist fields are invalid or exceed their limits');
}

function nativePlaylistClaim(playlist: NativePlaylist, isMine: boolean, referenceId?: string): Claim {
  const timestamp = Math.floor(playlist.updated_at / 1000);
  const creationTimestamp = Math.floor(playlist.created_at / 1000);
  const publicId = referenceId || playlist.message_id;
  const permanentUrl = `/$/playlist/${encodeURIComponent(publicId)}`;
  const visibility = playlist.visibility === 'private' ? 'private' : 'public';
  return {
    claim_id: publicId,
    name: playlist.title,
    normalized_name: playlist.title.toLowerCase(),
    permanent_url: permanentUrl,
    canonical_url: permanentUrl,
    short_url: permanentUrl,
    type: 'claim',
    value_type: 'collection',
    value: {
      title: playlist.title,
      description: playlist.description,
      thumbnail: playlist.thumbnail_url ? { url: playlist.thumbnail_url } : undefined,
      tags: playlist.tags,
      languages: playlist.languages,
      claims: playlist.items,
    },
    meta: { creation_timestamp: creationTimestamp },
    timestamp,
    confirmations: 1,
    is_my_output: isMine,
    visibility,
    hyperbeam: {
      schema: playlist.storage_schema || playlist.schema,
      deleted: playlist.state === 'deleted',
      message_id: playlist.message_id,
      reference_id: referenceId,
      owner: playlist.owner,
      profile_id: playlist.profile_id,
      profile_name: playlist.profile_name,
      visibility,
    },
  } as unknown as Claim;
}

function emptyCollectionList(page: number, pageSize: number): CollectionListResponse {
  return { items: [], page, page_size: pageSize, total_items: 0, total_pages: 0 };
}

export type NativeSubscriptionWriteParams = {
  channelName: string;
  uri: string;
  notificationsDisabled?: boolean;
};

export async function fetchHyperbeamSubscriptions(): Promise<Array<Subscription>> {
  const account = getHyperbeamAccount();
  const owner = await activeHyperbeamAccountOwner();
  if (!account || !owner) return [];
  return (await fetchNativeFollows(account.id, owner)).follows.map(nativeSubscriptionForRedux);
}

// A follow, a bell change or an unfollow writes the whole new list, then sets
// the account's follow reference (or inits it at the first follow).
export async function fetchHyperbeamSubscriptionUpdate(
  params: NativeSubscriptionWriteParams,
  unfollow = false
): Promise<Array<Subscription>> {
  const account = getHyperbeamAccount();
  const owner = await activeHyperbeamAccountOwner();
  if (!account || !owner) throw new Error('Create or log in to a HyperBEAM account before following channels');

  const target = nativeSubscriptionTarget(params);
  const keys = nativeSubscriptionReferenceKeys(account.id);
  return serializeUploadWrite(referenceWriteKey(keys), async () => {
    nativeReferenceStateCache.delete(stableJson(keys));
    const { state, follows } = await fetchNativeFollows(account.id, owner);
    const next = unfollow
      ? withoutNativeFollow(follows, target.channel_id)
      : withNativeFollow(follows, target, Date.now());
    if (!sameNativeFollows(follows, next)) {
      const item = nativeSubscriptionItem(account.id, next);
      if (!normalizeNativeSubscriptions(item, account.id)) {
        throw new Error('Native subscription fields are invalid or exceed their limits');
      }
      const label = unfollow ? 'channel unfollow' : 'channel follow';
      await activeWalletSigner().write(async (write) =>
        writeReferenceValue(write, keys, state, await write(item, label), label)
      );
    }
    return fetchHyperbeamSubscriptions();
  });
}

// The account's follow list: the head of its follow reference, which the
// account's owner must hold. Empty before the first follow.
async function fetchNativeFollows(
  profileId: string,
  owner: string
): Promise<{ state?: ReferenceState; follows: Array<NativeFollow> }> {
  const state = (await fetchReferenceStates(nativeSubscriptionReferenceKeys(profileId))).get(owner);
  return { state, follows: (state && normalizeNativeSubscriptions(state.item.payload, profileId)) || [] };
}

function nativeSubscriptionTarget(params: NativeSubscriptionWriteParams): Omit<NativeFollow, 'enabled_at'> {
  const uri = String(params.uri || '').trim();
  let channelClaimId;
  try {
    ({ channelClaimId } = parseURI(uri));
  } catch {}
  if (!channelClaimId) throw new Error('Following requires a permanent channel URI with a full channel ID');
  return {
    channel_id: nativeSubscriptionChannelId(channelClaimId),
    uri,
    name: String(params.channelName || '').trim(),
    notifications_disabled: nativeSubscriptionNotificationsDisabled(params.notificationsDisabled),
  };
}

function nativeSubscriptionForRedux(follow: NativeFollow): Subscription {
  return {
    uri: follow.uri,
    channelName: follow.name,
    notificationsDisabled: follow.notifications_disabled,
  };
}

type NativeFileReactionParams = {
  target: string;
  reaction: NativeReactionKind;
};

export async function fetchHyperbeamFileReactionList(claimIds: string | Array<string>): Promise<ReactionListResponse> {
  return nativeReactionList(stringList(claimIds), 'content');
}

export async function fetchHyperbeamFileReactionReact(
  params: NativeFileReactionParams
): Promise<ReactionReactResponse> {
  return writeNativeReaction({ ...params, subject: 'content', toggle: true });
}

async function nativeReactionList(
  targets: Array<string>,
  subject: NativeReactionSubject
): Promise<ReactionListResponse> {
  const validTargets = Array.from(new Set(targets.filter(validNativeReactionTarget)));
  const [reactions, viewerOwner] = await Promise.all([
    Promise.all(validTargets.map((target) => fetchNativeReactions(target, subject))),
    activeHyperbeamAccountOwner(),
  ]);
  const projected = projectNativeReactions(reactions.flat(), viewerOwner);
  return reactionListResponse(validTargets, projected.my_reactions, projected.others_reactions);
}

// A switch or a clear writes the new state's item, then sets the reactor's
// reference on the target (or inits it at the first reaction).
async function writeNativeReaction(params: {
  target: string;
  subject: NativeReactionSubject;
  reaction: NativeReactionKind;
  remove?: boolean;
  toggle?: boolean;
}): Promise<ReactionReactResponse> {
  if (!validNativeReactionTarget(params.target)) throw new Error('A valid native reaction target is required');
  if (params.reaction !== 'like' && params.reaction !== 'dislike') {
    throw new Error('This native reaction type is not implemented');
  }
  const owner = await activeHyperbeamAccountOwner();
  if (!owner) throw new Error('Sign up or log in with the HyperBEAM account before reacting');

  const keys = nativeReactionReferenceKeys(params.target, params.subject);
  return serializeUploadWrite(referenceWriteKey(keys), async () => {
    nativeReferenceStateCache.delete(stableJson(keys));
    const state = (await fetchReferenceStates(keys)).get(owner);
    const current = (state && normalizeNativeReaction(state.item.payload, owner, keys)?.reaction) || 'none';
    const next = nextNativeReaction(current, params.reaction, params);
    let written = state && { reference_id: state.init.id, message_id: state.item.messageId };
    if (next !== current) {
      const label = `${params.subject} reaction`;
      written = await activeWalletSigner().write(async (write) => {
        const itemId = await write(nativeReactionItem(params.target, params.subject, next), label);
        return { reference_id: await writeReferenceValue(write, keys, state, itemId, label), message_id: itemId };
      });
    }
    return { success: true, ...written, ...(await nativeReactionList([params.target], params.subject)) };
  });
}

// The current reaction of each committer on the target.
async function fetchNativeReactions(target: string, subject: NativeReactionSubject): Promise<Array<NativeReaction>> {
  const keys = nativeReactionReferenceKeys(target, subject);
  const states = await fetchReferenceStates(keys);
  return Array.from(states.values()).flatMap(
    ({ item }) => normalizeNativeReaction(item.payload, item.owner, keys) || []
  );
}

function reactionListResponse(
  targets: Array<string>,
  myReactions: ReactionListResponse['my_reactions'],
  othersReactions: ReactionListResponse['others_reactions']
): ReactionListResponse {
  const my = { ...myReactions };
  const others = { ...othersReactions };
  targets.forEach((target) => {
    my[target] ||= { like: 0, dislike: 0 };
    others[target] ||= { like: 0, dislike: 0 };
  });
  return { my_reactions: my, others_reactions: others };
}

type CommentSource = {
  items: Array<any>;
  totalItems: number;
  totalFilteredItems: number;
  hasHiddenComments: boolean;
};

async function fetchNativeCommentSource(params: CommentListParams): Promise<CommentSource> {
  const selectors = nativeCommentSelectors(params);
  if (!selectors) return { items: [], totalItems: 0, totalFilteredItems: 0, hasHiddenComments: false };

  const comments = await fetchNativeCommentCollection(selectors);
  const projected = await projectNativeCommentCollection(comments);
  let visibleComments = projected.items.filter((comment) => !comment.hidden && !comment.blocked);
  // Drop replies whose ancestors are not visible (deleted or unverifiable
  // parents): they can never render, so counting them skews total_items.
  for (let size = -1; visibleComments.length !== size; ) {
    size = visibleComments.length;
    const visibleIds = new Set(visibleComments.map((comment) => String(comment.comment_id)));
    visibleComments = visibleComments.filter(
      (comment) => !comment.parent_id || visibleIds.has(String(comment.parent_id))
    );
  }
  const childCounts = nativeCommentChildCounts(visibleComments);
  const items = (params.hidden || params.visible === false ? projected.items : visibleComments)
    .filter((comment) => nativeCommentMatchesParams(comment, params))
    .map((comment) => ({
      ...comment,
      replies: childCounts.get(String(comment.comment_id)) || 0,
    }));

  return {
    items,
    totalItems: params.claim_id && !params.parent_id && !params.author_claim_id ? visibleComments.length : items.length,
    totalFilteredItems: items.length,
    hasHiddenComments: projected.hasHiddenComments,
  };
}

// The query finds comment items in any version. Each names its comment
// through the references whose value it is; each comment shows its head.
async function fetchNativeCommentCollection(selectors: Record<string, any>): Promise<Array<any>> {
  const request = nativeQueryRequest(selectors);
  const key = stableJson(request);
  return cachedNativeQuery(nativeCommentQueryCache, key, async () => {
    const items = uniquePaths(queryPaths(await fetchPublicQueryJson(request)));
    const references = await resolveNativeCommentPaths(items, fetchReferencesNaming);
    const ids = [...new Set(references.flat().map((init) => init.id))];
    const comments = await resolveNativeCommentPaths(ids, fetchNativeComment);
    return comments.filter((comment) => nativeCommentMatchesSelectors(comment, selectors));
  });
}

async function resolveNativeCommentPaths<T>(paths: Array<string>, load: (id: string) => Promise<T>): Promise<Array<T>> {
  const results: Array<T> = Array.from({ length: paths.length });
  let cursor = 0;
  const workers = Array.from({ length: Math.min(paths.length, NATIVE_COMMENT_READ_CONCURRENCY) }, async () => {
    while (cursor < paths.length) {
      const index = cursor++;
      results[index] = await load(paths[index]);
    }
  });
  await Promise.all(workers);
  return results.filter(Boolean);
}

function nativeCommentChildCounts(comments: Array<any>): Map<string, number> {
  const counts = new Map<string, number>();
  comments.forEach((comment) => {
    const parentId = String(comment?.parent_id || 'root');
    if (parentId !== 'root') counts.set(parentId, (counts.get(parentId) || 0) + 1);
  });
  return counts;
}

function nativeCommentMatchesParams(comment: any, params: CommentListParams): boolean {
  if (params.claim_id && String(comment?.parent_id || 'root') !== String(params.parent_id || 'root')) return false;
  if (params.author_claim_id && String(comment?.channel_id || '') !== String(params.author_claim_id)) return false;
  const isHidden = Boolean(comment?.hidden || comment?.blocked);
  if (params.hidden) return isHidden;
  if (params.visible === false) return isHidden;
  return !isHidden;
}

function nativeCommentMatchesSelectors(comment: any, selectors: Record<string, any>): boolean {
  const fields: Record<string, any> = {
    schema: comment?.schema,
    type: comment?.type,
    'claim-id': comment?.claim_id,
    author: comment?.channel_id,
  };
  return Object.entries(selectors).every(([key, expected]) => fields[key] === expected);
}

function paginateNativeComments(params: CommentListParams, native: CommentSource): CommentListResponse {
  const page = positiveInteger(params.page, 1);
  const pageSize = positiveInteger(params.page_size, 10);
  const items = dedupeComments(native.items).sort(commentComparator(params.sort_by));
  const start = (page - 1) * pageSize;

  return {
    items: items.slice(start, start + pageSize),
    page,
    page_size: pageSize,
    total_items: native.totalItems,
    total_filtered_items: native.totalFilteredItems,
    total_pages: native.totalFilteredItems ? Math.ceil(native.totalFilteredItems / pageSize) : 0,
    has_hidden_comments: native.hasHiddenComments,
  };
}

function nativeCommentSelectors(params: CommentListParams): Record<string, any> | null {
  if (params.claim_id) {
    return {
      schema: NATIVE_COMMENT_SCHEMA,
      type: NATIVE_COMMENT_TYPE,
      'claim-id': params.claim_id,
    };
  }

  if (params.author_claim_id) {
    return {
      schema: NATIVE_COMMENT_SCHEMA,
      type: NATIVE_COMMENT_TYPE,
      author: params.author_claim_id,
    };
  }

  return null;
}

function nativeCommentFromParams(params: CommentCreateParams): NativeComment {
  const body = nativeCommentText(params.comment || params.body);
  const target = String(params.target || params.claim_id || '');
  if (!target) throw new Error('Native comment target is required');
  const profile = getHyperbeamAccount();
  if (!profile || !(isNativeMessageId(profile.id) || isLegacyChannelId(profile.id)) || !profile.name.trim()) {
    throw new Error('A valid HyperBEAM account is required to comment');
  }
  const amount = params.amount || params.support_amount;
  return {
    target,
    parent_id: params.parent_id || undefined,
    author: profile.id,
    body,
    support_amount: amount ? String(amount) : undefined,
    support_tx_id: params.support_tx_id,
    sticker: params.sticker,
    mentioned_channels: params.mentioned_channels,
    is_protected: params.is_protected,
  };
}

function nativeCommentText(raw: any): string {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('Native comment text is required');
  if (raw.length > FF_MAX_CHARS_IN_COMMENT) {
    throw new Error(`Native comments cannot exceed ${FF_MAX_CHARS_IN_COMMENT} characters`);
  }
  return raw;
}

async function fetchNativeCommentById(id: string): Promise<any | null> {
  const comment = await fetchNativeComment(id);
  if (!comment) return null;
  const chain = [comment];
  const seen = new Set([comment.comment_id]);
  let parent = comment.parent_id;
  while (parent) {
    if (seen.has(parent)) return null;
    seen.add(parent);
    const ancestor = await fetchNativeComment(parent);
    if (!ancestor || ancestor.claim_id !== comment.claim_id) return null;
    chain.push(ancestor);
    parent = ancestor.parent_id;
  }
  const projected = await projectNativeCommentCollection(chain);
  if (projected.items.some((item) => item.hidden || item.blocked)) return null;
  const children = await fetchNativeCommentSource({ claim_id: comment.claim_id, parent_id: comment.comment_id });
  return { ...projected.items[0], replies: children.totalFilteredItems };
}

type NativeCommentHead = {
  init: ReferenceMessage;
  head: ReferenceMessage;
  item: VerifiedNativeMessage;
  comment: NativeComment;
};

// The comment a reference names now, or null when it is deleted (its head is
// a tombstone) or its head is not a comment item in the place of the first.
async function fetchNativeCommentHead(init: ReferenceMessage): Promise<NativeCommentHead | null> {
  const current = await fetchReferenceItem(init);
  const comment = current && normalizeNativeComment(current.item.payload);
  if (!comment) return null;
  if (current.item.messageId !== init.reference_value) {
    const first = init.reference_value ? await fetchVerifiedNativeMessage(init.reference_value) : null;
    const original = first?.owner === current.authority && normalizeNativeComment(first.payload);
    if (!original || !sameNativeCommentPlace(original, comment)) return null;
  }
  return { init, head: current.head, item: current.item, comment };
}

// A comment by its ID (its reference's init) or a set's.
async function fetchNativeComment(id: string): Promise<any | null> {
  const init = await fetchReferenceInit(await fetchReferenceMessage(id));
  const current = init && (await fetchNativeCommentHead(init));
  if (!current) return null;
  const { head, item, comment } = current;
  const authority = item.owner;
  // Only the author's own channel signs the comment.
  const channel = await fetchNativeChannel(comment.author);
  const author = channel?.owner === authority ? { id: channel.id, name: channel.name } : null;
  const created = Math.floor(Number(init.timestamp ?? 0n) / 1000);
  const updated = head.is_init ? undefined : Math.floor(Number(head.timestamp ?? 0n) / 1000);
  const activeOwner = await activeHyperbeamAccountOwner();
  return {
    ...commentFromHyperbeam(init.id, comment, author, created, updated),
    hyperbeam_item_id: item.messageId,
    hyperbeam_owner: authority,
    hyperbeam_committers: [authority],
    hyperbeam_commitment_verification: 'verified',
    is_my_comment: Boolean(activeOwner && activeOwner === authority),
  };
}

async function activeHyperbeamAccountOwner(): Promise<string | null> {
  const account = getHyperbeamAccount();
  if (!account || !(isNativeMessageId(account.id) || isLegacyChannelId(account.id))) return null;
  if (!activeAccountOwnerCache.has(account.id)) activeAccountOwnerCache.clear();
  return cachedNativeQuery(activeAccountOwnerCache, account.id, () =>
    Promise.all([verifyHyperbeamAccountProfile(account), fetchNativePreferenceOwner()]).then(
      ([verified, walletOwner]) => (verified ? walletOwner : null)
    )
  );
}

type NativeCommentControlState = {
  owner: string | null;
  controls: NativeCommentControls;
  blocks: Array<NativeCommentBlock>;
};

async function projectNativeCommentCollection(
  comments: Array<any>
): Promise<{ items: Array<any>; hasHiddenComments: boolean }> {
  const targets = Array.from(new Set(comments.map((comment) => String(comment?.claim_id || '')).filter(Boolean)));
  const states = new Map<string, NativeCommentControlState>();
  await Promise.all(
    targets.map(async (target) => {
      states.set(target, await fetchNativeCommentControlState(target));
    })
  );

  let hasHiddenComments = false;
  const items = comments.map((comment) => {
    const state = states.get(String(comment?.claim_id || ''));
    const projection = projectNativeCommentControlState(
      comment,
      state?.controls || emptyNativeCommentControls(),
      state?.blocks || []
    );
    if (projection.hidden || projection.blocked) hasHiddenComments = true;
    return {
      ...comment,
      ...projection,
      native_owner_id: state?.owner || undefined,
    };
  });

  return { items, hasHiddenComments };
}

// The content owner's controls on the target and the owner's blocks.
async function fetchNativeCommentControlState(target: string): Promise<NativeCommentControlState> {
  const owner = await nativeCommentTargetOwner(target);
  if (!owner) return { owner, controls: emptyNativeCommentControls(), blocks: [] };
  const [{ controls }, { blocks }] = await Promise.all([
    fetchNativeCommentControls(target, owner),
    fetchNativeCommentBlocks(owner),
  ]);
  return { owner, controls, blocks };
}

// The head of the owner's controls reference on the target, if any.
async function fetchNativeCommentControls(
  target: string,
  owner: string
): Promise<{ state?: ReferenceState; controls: NativeCommentControls }> {
  const state = (await fetchReferenceStates(nativeCommentControlsReferenceKeys(target))).get(owner);
  return {
    state,
    controls: (state && normalizeNativeCommentControls(state.item.payload, target)) || emptyNativeCommentControls(),
  };
}

async function fetchNativeCommentBlocks(
  owner: string
): Promise<{ state?: ReferenceState; blocks: Array<NativeCommentBlock> }> {
  const state = (await fetchReferenceStates(nativeCommentBlocksReferenceKeys(owner))).get(owner);
  return { state, blocks: (state && normalizeNativeCommentBlocks(state.item.payload, owner)) || [] };
}

function uniquePaths(paths: Array<string>): Array<string> {
  return Array.from(new Set(paths.map((path) => path.replace(/^\/+/, '')).filter(Boolean)));
}

function nativeQueryRequest(selectors: Record<string, any>): Record<string, any> {
  if (Object.prototype.hasOwnProperty.call(selectors, 'device')) {
    throw new Error('HyperBEAM query selectors cannot include the unindexed system device field');
  }
  return {
    ...selectors,
    only: Object.keys(selectors),
    return: 'paths',
    'cache-control': ['no-store', 'no-cache'],
  };
}

function cachedNativeQuery<T>(
  cache: Map<string, { expiresAt: number; promise: Promise<T> }>,
  key: string,
  load: () => Promise<T>
): Promise<T> {
  return cachedNativeRead(cache, key, load, NATIVE_COMMENT_QUERY_CACHE_MS);
}

async function nativeCommentTargetOwner(target: string): Promise<string | null> {
  if (!isNativeMessageId(target)) return null;
  const now = Date.now();
  const cached = nativeCommentTargetOwnerCache.get(target);
  if (cached && cached.expiresAt > now) return cached.promise;
  const promise = fetchVerifiedNativeMessage(target)
    .then((verified) => verified?.owner || null)
    .then((owner) => {
      if (!owner) nativeCommentTargetOwnerCache.delete(target);
      return owner;
    })
    .catch((error) => {
      nativeCommentTargetOwnerCache.delete(target);
      throw error;
    });
  nativeCommentTargetOwnerCache.set(target, {
    expiresAt: now + NATIVE_COMMENT_TARGET_OWNER_CACHE_MS,
    promise,
  });
  return promise;
}

// Hide, pin or heart a comment, or undo it: a new list for the content, then
// a set on the owner's controls reference there (or its init). The caller
// checks that the active account owns the content.
async function writeNativeCommentControl(
  target: string,
  owner: string,
  commentId: string,
  kind: NativeCommentControlKind,
  enabled: boolean,
  label: string
): Promise<void> {
  const keys = nativeCommentControlsReferenceKeys(target);
  await serializeUploadWrite(referenceWriteKey(keys), async () => {
    nativeReferenceStateCache.delete(stableJson(keys));
    const { state, controls } = await fetchNativeCommentControls(target, owner);
    if (controls[kind].includes(commentId) === enabled) return;
    const next = withNativeCommentControl(controls, kind, commentId, enabled);
    await activeWalletSigner().write(async (write) =>
      writeReferenceValue(write, keys, state, await write(nativeCommentControlsItem(target, next), label), label)
    );
    clearNativeCommentCaches();
  });
}

// Block a channel from the owner's content, or unblock it.
async function writeNativeCommentBlock(
  owner: string,
  channel: string,
  block: NativeCommentBlock | null,
  label: string
): Promise<void> {
  const keys = nativeCommentBlocksReferenceKeys(owner);
  await serializeUploadWrite(referenceWriteKey(keys), async () => {
    nativeReferenceStateCache.delete(stableJson(keys));
    const { state, blocks } = await fetchNativeCommentBlocks(owner);
    const next = withNativeCommentBlock(blocks, channel, block);
    if (sameNativeCommentBlocks(blocks, next)) return;
    await activeWalletSigner().write(async (write) =>
      writeReferenceValue(write, keys, state, await write(nativeCommentBlocksItem(owner, next), label), label)
    );
    clearNativeCommentCaches();
  });
}

function clearNativeCommentCaches() {
  nativeCommentQueryCache.clear();
  nativeCommentTargetOwnerCache.clear();
}

async function fetchNativeCommentAncestors(comment: any): Promise<Array<any>> {
  const ancestors = [];
  const seen = new Set<string>();
  let parentId = comment.parent_id;

  while (parentId && parentId !== 'root' && !seen.has(parentId) && ancestors.length < 100) {
    seen.add(parentId);
    const parent = await fetchNativeCommentById(parentId);
    if (!parent) break;
    ancestors.unshift(parent);
    parentId = parent.parent_id;
  }

  return ancestors;
}

async function fetchPublicQueryJson(body: Record<string, any>): Promise<any> {
  try {
    return await fetchPublicDeviceJson(`${QUERY_DEVICE}/only`, body);
  } catch (error) {
    const status = Number(error?.status);
    const responseBody = String(error?.responseBody || '');
    // No-match responses vary by node build: stock nodes 500 with a
    // `not_found` case_clause, patched nodes 404, and the bare-atom
    // `not_found` store result surfaces as a 400 whose body is "not-found".
    if (
      status === 404 ||
      (status === 400 && responseBody.includes('not-found')) ||
      (status === 500 && responseBody.includes('not_found'))
    ) {
      return [];
    }
    throw error;
  }
}

export async function fetchHyperbeamQueryPaths(selectors: Record<string, any>): Promise<Array<string>> {
  return uniquePaths(queryPaths(await fetchPublicQueryJson(nativeQueryRequest(selectors))));
}

export function fetchHyperbeamNodeAddress(): Promise<string | null> {
  if (hyperbeamNodeAddressPromise) return hyperbeamNodeAddressPromise;

  hyperbeamNodeAddressPromise = (async () => {
    const baseUrl = hyperbeamBaseUrl();
    if (!baseUrl) return null;
    const response = await fetch(buildDeviceUrl(baseUrl, '~meta@1.0/info'), {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const parsed = parseDeviceJson(await response.text());
    const address = String(value(responsePayload(parsed), 'address') || '').trim();
    return address || null;
  })().catch(() => null);

  return hyperbeamNodeAddressPromise;
}

async function fetchPublicDeviceJson(path: string, body: Record<string, any>): Promise<any> {
  const baseUrl = hyperbeamBaseUrl();
  if (!baseUrl) throw new Error('HyperBEAM node is not configured');
  const response = await fetch(buildDeviceUrl(baseUrl, path), {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`HyperBEAM ${path} failed with ${response.status}`);
    Object.assign(error, { status: response.status, responseBody: text });
    throw error;
  }
  return parseDeviceJson(text);
}

function queryPaths(response: any): Array<string> {
  const payload = queryPayload(response);
  if (Array.isArray(payload)) return payload.map(String).filter(Boolean);
  const paths = value(payload, 'paths', 'items');
  if (Array.isArray(paths)) return paths.map(String).filter(Boolean);
  if (!isObject(payload)) return [];

  return Object.keys(payload)
    .filter((key) => /^[1-9]\d*$/.test(key))
    .sort((left, right) => Number(left) - Number(right))
    .map((key) => String(payload[key]))
    .filter(Boolean);
}

function queryPayload(response: any): any {
  let payload = responsePayload(response);
  if (isObject(payload) && payload['ao-result'] === 'body' && payload.body !== undefined) {
    payload = payload.body;
  }
  if (typeof payload !== 'string') return payload;
  try {
    return JSON.parse(payload);
  } catch {
    return payload;
  }
}

function dedupeComments(comments: Array<any>): Array<any> {
  const seen = new Set<string>();
  return comments.filter((comment) => {
    const id = String(comment?.comment_id || '');
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function commentComparator(sortBy?: number | null): (left: any, right: any) => number {
  return (left, right) => {
    if (sortBy === SORT_BY.NEWEST && Boolean(left.is_pinned) !== Boolean(right.is_pinned)) {
      return left.is_pinned ? -1 : 1;
    }
    if (sortBy === SORT_BY.OLDEST) {
      return commentTimestamp(left) - commentTimestamp(right) || commentIdOrder(left, right);
    }
    if (sortBy === SORT_BY.POPULARITY || sortBy === SORT_BY.CONTROVERSY) {
      const scoreDifference = commentScore(right, sortBy) - commentScore(left, sortBy);
      if (scoreDifference) return scoreDifference;
    }
    return commentTimestamp(right) - commentTimestamp(left) || commentIdOrder(left, right);
  };
}

function commentScore(comment: any, sortBy: number): number {
  const replies = toNumber(comment?.replies, 0);
  return sortBy === SORT_BY.POPULARITY ? replies + toNumber(comment?.support_amount, 0) : replies;
}

function commentTimestamp(comment: any): number {
  return toNumber(comment?.timestamp || comment?.updated_at, 0);
}

function commentIdOrder(left: any, right: any): number {
  return String(left?.comment_id || '').localeCompare(String(right?.comment_id || ''));
}

function positiveInteger(source: any, fallback: number): number {
  const parsed = Math.floor(Number(source));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

// The author's own comment, for an edit or a delete.
async function fetchOwnNativeCommentHead(commentId: string): Promise<NativeCommentHead> {
  const init = await fetchReferenceMessage(commentId);
  if (!init?.is_init) throw new Error('HyperBEAM native comment is unavailable');
  const owner = await activeHyperbeamAccountOwner();
  if (!owner || referenceAuthority(init) !== owner) {
    throw new Error('HyperBEAM native comment must be changed by its author');
  }
  const current = await fetchNativeCommentHead(init);
  if (!current) throw new Error('HyperBEAM native comment is unavailable or deleted');
  return current;
}

// An edit is a new item in the same place, then a set.
export async function fetchHyperbeamCommentEdit(params: CommentEditParams): Promise<CommentEditResponse | null> {
  return serializeUploadWrite(commentWriteKey(params.comment_id), async () => {
    const current = await fetchOwnNativeCommentHead(params.comment_id);
    const body = nativeCommentText(params.comment || params.body);
    const itemId = await activeWalletSigner().write(async (write) => {
      const itemId = await write(nativeCommentItem({ ...current.comment, body }), 'comment edit');
      await setNativeReference(write, current, itemId, 'comment edit');
      return itemId;
    });
    clearNativeCommentCaches();
    const edited = await fetchNativeComment(current.init.id);
    if (edited?.hyperbeam_item_id !== itemId) throw new Error('HyperBEAM did not confirm the comment edit.');
    return edited;
  });
}

export async function fetchHyperbeamCommentPin(params: CommentPinParams): Promise<CommentPinResponse | null> {
  const comment = await fetchNativeComment(params.comment_id);
  if (!comment) throw new Error('HyperBEAM native comment is unavailable');
  const owner = await nativeCommentTargetOwner(comment.claim_id);
  const activeOwner = await activeHyperbeamAccountOwner();
  if (!owner || activeOwner !== owner) throw new Error('Only the content owner can pin this native comment');
  if (comment.parent_id) throw new Error('Only top-level native comments can be pinned');
  await writeNativeCommentControl(
    comment.claim_id,
    owner,
    comment.comment_id,
    'pinned',
    !params.remove,
    params.remove ? 'comment unpin' : 'comment pin'
  );
  return { items: { ...comment, is_pinned: !params.remove } } as unknown as CommentPinResponse;
}

export async function fetchHyperbeamCommentVisibility(commentId: string, hidden: boolean): Promise<void> {
  const comment = await fetchNativeComment(commentId);
  if (!comment) throw new Error('Native comment is unavailable');
  const owner = await nativeCommentTargetOwner(comment.claim_id);
  const actor = await activeHyperbeamAccountOwner();
  if (!owner || actor !== owner) throw new Error('Only the content owner can hide or restore this comment');
  await writeNativeCommentControl(
    comment.claim_id,
    owner,
    comment.comment_id,
    'hidden',
    hidden,
    hidden ? 'comment hide' : 'comment restore'
  );
}

export async function fetchHyperbeamHiddenComments(target: string, page = 1): Promise<CommentListResponse> {
  const owner = await nativeCommentTargetOwner(target);
  if (!owner || (await activeHyperbeamAccountOwner()) !== owner) {
    throw new Error('Only the content owner can manage hidden comments');
  }
  const params = { claim_id: target, hidden: true, page, page_size: 20 } as CommentListParams;
  const projected = await projectNativeCommentCollection(
    await fetchNativeCommentCollection(nativeCommentSelectors(params))
  );
  const items = projected.items.filter((comment) => comment.hidden);
  return paginateNativeComments(params, {
    items,
    totalItems: items.length,
    totalFilteredItems: items.length,
    hasHiddenComments: items.length > 0,
  });
}

// Stock reference@1.0 has no delete: the comment is set to a tombstone.
export async function fetchHyperbeamCommentAbandon(
  params: CommentAbandonParams
): Promise<CommentAbandonResponse | null> {
  return serializeUploadWrite(commentWriteKey(params.comment_id), async () => {
    const current = await fetchOwnNativeCommentHead(params.comment_id);
    await activeWalletSigner().write(async (write) =>
      setNativeReference(
        write,
        current,
        await write(referenceTombstone(current.init.id), 'comment deletion'),
        'comment deletion'
      )
    );
    clearNativeCommentCaches();
    return { abandoned: true, claim_id: current.comment.target };
  });
}

function commentWriteKey(commentId: string): string {
  return `hyperbeam-comment:${hyperbeamBaseUrl()}:${commentId}`;
}

export async function fetchHyperbeamReactionReact(params: ReactionReactParams): Promise<ReactionReactResponse | null> {
  const ids = stringList(params.comment_ids);
  const comments = await Promise.all(ids.map(fetchNativeComment));
  const native = comments.filter(Boolean);
  if (!native.length) throw new Error('No native comments were found for this reaction');

  const legacyIds = ids.filter((_, index) => !comments[index]);
  if (legacyIds.length) throw new Error('Reactions can only target native comments');
  if (params.type === 'like' || params.type === 'dislike') {
    const results = await Promise.all(
      native.map((comment) =>
        writeNativeReaction({
          target: comment.comment_id,
          subject: 'comment',
          reaction: params.type as NativeReactionKind,
          remove: params.remove,
        })
      )
    );
    return { success: true, items: results };
  }
  if (params.type !== 'creator_like') throw new Error('This native reaction type is not implemented');

  const activeOwner = await activeHyperbeamAccountOwner();
  if (!activeOwner) throw new Error('A HyperBEAM account is required for a creator heart');
  await Promise.all(
    native.map(async (comment) => {
      const owner = await nativeCommentTargetOwner(comment.claim_id);
      if (!owner || activeOwner !== owner) {
        throw new Error('Only the content owner can add a creator heart to this native comment');
      }
      await writeNativeCommentControl(
        comment.claim_id,
        owner,
        comment.comment_id,
        'hearted',
        !params.remove,
        params.remove ? 'creator heart removal' : 'creator heart'
      );
    })
  );
  return { success: true };
}

export async function fetchHyperbeamSettingGet(_params: SettingsParams): Promise<any | null> {
  return nativeCommentSettings();
}

export async function fetchHyperbeamSettingList(_params: SettingsParams): Promise<any | null> {
  return nativeCommentSettings();
}

export async function fetchHyperbeamSettingUpdate(_params: UpdateSettingsParams): Promise<any | null> {
  throw new Error('Native comment settings updates are not implemented');
}

export async function fetchHyperbeamSettingBlockWord(_params: BlockWordParams): Promise<any | null> {
  throw new Error('Native blocked-word settings are not implemented');
}

export async function fetchHyperbeamSettingUnblockWord(_params: BlockWordParams): Promise<any | null> {
  throw new Error('Native blocked-word settings are not implemented');
}

export async function fetchHyperbeamSettingListBlockedWords(_params: SettingsParams): Promise<any | null> {
  return { blocked_words: [] };
}

function nativeCommentSettings(): Record<string, any> {
  return {
    comments_enabled: true,
    comments_members_only: false,
    livestream_chat_members_only: false,
    min_tip_amount_comment: 0,
    min_tip_amount_super_chat: 0,
    min_usdc_tip_amount_comment: 0,
    min_usdc_tip_amount_super_chat: 0,
  };
}

export async function fetchHyperbeamModerationBlock(params: ModerationBlockParams): Promise<any | null> {
  return writeNativeModerationBlock(params, false);
}

export async function fetchHyperbeamModerationUnblock(params: ModerationBlockParams): Promise<any | null> {
  return writeNativeModerationBlock(params, true);
}

async function writeNativeModerationBlock(params: ModerationBlockParams, unblock: boolean): Promise<any> {
  const offendingCommentId = String(value(params, 'offending_comment_id', 'offending-comment-id') || '');
  if (!offendingCommentId) throw new Error('Native creator blocking requires an offending comment');
  const comment = await fetchNativeComment(offendingCommentId);
  if (!comment) throw new Error('The offending native comment is unavailable');

  const owner = await nativeCommentTargetOwner(comment.claim_id);
  const activeOwner = await activeHyperbeamAccountOwner();
  if (!owner || !activeOwner || activeOwner !== owner) {
    throw new Error('Only the content owner can moderate native comments');
  }
  const subject = String(comment.channel_id || '');
  const requestedSubject = String(
    value(params, 'blocked_channel_id', 'blocked-channel-id', 'un_blocked_channel_id', 'un-blocked-channel-id') || ''
  );
  if (!subject || (requestedSubject && subject !== requestedSubject)) {
    throw new Error('The blocked channel does not match the offending comment author');
  }
  const timeout = toNumber(value(params, 'time_out', 'time-out'), 0);
  const block = {
    channel: subject,
    name: String(comment.channel_name || subject),
    ...(timeout > 0 && { expires_at: Math.floor(Date.now() / 1000) + timeout }),
  };
  await writeNativeCommentBlock(
    owner,
    subject,
    unblock ? null : block,
    unblock ? 'creator channel unblock' : 'creator channel block'
  );
  return { success: true };
}

export async function fetchHyperbeamModerationBlockList(_params: BlockedListArgs): Promise<any | null> {
  return {
    blocked_channels: [],
    globally_blocked_channels: [],
    delegated_blocked_channels: [],
  };
}

export async function fetchHyperbeamModerationAddDelegate(_params: ModerationAddDelegateParams): Promise<any | null> {
  throw new Error('Native comment delegates are not implemented');
}

export async function fetchHyperbeamModerationRemoveDelegate(
  _params: ModerationRemoveDelegateParams
): Promise<any | null> {
  throw new Error('Native comment delegates are not implemented');
}

export async function fetchHyperbeamModerationListDelegates(
  _params: ModerationListDelegatesParams
): Promise<any | null> {
  return { moderators: [] };
}

export async function fetchHyperbeamModerationAmI(_params: ModerationAmIParams): Promise<any | null> {
  return { is_moderator: false, is_admin: false };
}

export async function fetchHyperbeamReactionList(params: ReactionListParams): Promise<ReactionListResponse | null> {
  const ids = stringList(params.comment_ids);
  const [basic, viewerOwner] = await Promise.all([nativeReactionList(ids, 'comment'), activeHyperbeamAccountOwner()]);
  const native = await nativeCreatorHeartReactions(ids, viewerOwner || undefined);
  return {
    my_reactions: mergeReactionCounts(basic.my_reactions, native?.my_reactions),
    others_reactions: mergeReactionCounts(basic.others_reactions, native?.others_reactions),
  };
}

async function nativeCreatorHeartReactions(
  ids: Array<string>,
  viewerOwner?: string
): Promise<(ReactionListResponse & { native_ids: Array<string> }) | null> {
  const comments = (await Promise.all(ids.map(fetchNativeComment))).filter(Boolean);
  if (!comments.length) return null;
  const projected = await projectNativeCommentCollection(comments);
  const myReactions: Record<string, any> = {};
  const othersReactions: Record<string, any> = {};
  projected.items.forEach((comment) => {
    if (!comment.creator_liked) return;
    const destination = viewerOwner && viewerOwner === comment.native_owner_id ? myReactions : othersReactions;
    destination[comment.comment_id] = { creator_like: 1 };
  });
  return {
    my_reactions: myReactions,
    others_reactions: othersReactions,
    native_ids: comments.map((comment) => comment.comment_id),
  };
}

function mergeReactionCounts(left: any = {}, right: any = {}): Record<string, any> {
  const merged: Record<string, any> = {};
  new Set([...Object.keys(left), ...Object.keys(right)]).forEach((target) => {
    const names = new Set([...Object.keys(left[target] || {}), ...Object.keys(right[target] || {})]);
    merged[target] = {};
    names.forEach((name) => {
      merged[target][name] = toNumber(left[target]?.[name], 0) + toNumber(right[target]?.[name], 0);
    });
  });
  return merged;
}

export async function fetchHyperbeamSearch(params: ClaimSearchOptions): Promise<ClaimSearchResponse | null> {
  const claimIds = paramValues(params, 'claim_ids', 'claim-ids', 'claim_id', 'claim-id');
  if (claimIds.length) return fetchHyperbeamResolveClaimIds({ ...params, claim_ids: claimIds });

  const page = Math.max(1, toNumber(params.page, 1));
  const pageSize = Math.max(1, toNumber(params.page_size, 20));
  if ((params as any).homepage_eligible === true) {
    return fetchHomepageEligibleSearchPage(params, page, pageSize);
  }
  const previous = page > 1 ? params.continuation : undefined;
  const now = previous?.now ?? Math.floor(Date.now() / 1000);
  let options = params;
  if (params.channel) {
    const channel = await resolveStoreClaimForUri(params.channel);
    if (channel?.value_type !== 'channel' || !channel.claim_id) throw new Error('Search channel unavailable');
    options = { ...params, channel_ids: [channel.claim_id] };
  }

  const channels = paramValues(options, 'channel_ids', 'channelIds', 'channel_id', 'channel-id');
  const request = { ...hyperbeamClaimSearchRequest(options, now), ...(await channelSigner(channels)) };
  const { ids: locators, cursor, continuation } = await fetchSearchPage(request, page, previous, fetchSearchLocators);
  // Anyone can sign a channel's ID into an item, so a channel's listing keeps
  // what that channel signed: the index already keeps a native channel's to
  // what its owner committed, and the page checks every hit's channel again.
  // Every version of an upload is a hit. Each shows its reference's head once,
  // if the head itself still matches the filters that an older version matched.
  const items = (
    await Promise.all(locators.map((locator) => resolveImmutableClaimById(locator).catch(() => null)))
  ).filter(
    (claim, index, claims) =>
      claim &&
      !claim.hyperbeam?.untitled &&
      (!channels.length || channels.includes(claim.signing_channel?.claim_id)) &&
      claims.findIndex((other) => other?.claim_id === claim.claim_id) === index &&
      (!claim.hyperbeam?.reference_id ||
        ((options.nsfw === true || !isClaimNsfw(claim)) && nativeClaimMatchesSearchFilters(claim, options)))
  ) as Array<Claim>;
  const hasNextPage = Boolean(cursor);
  const discoveredItems = (page - 1) * request.limit + locators.length;
  return {
    items,
    page,
    page_size: request.limit,
    continuation: { ...continuation, now },
    has_more: hasNextPage,
    total_items: discoveredItems + (hasNextPage ? 1 : 0),
    total_pages: hasNextPage ? page + 1 : page,
  };
}

// A native channel is a reference@1.0 init and holds what its authority
// signs, so its listing asks the index for that committer. LBRY items have
// no committer, and one signer cannot scope a feed of several channels.
async function channelSigner(channels: Array<string>): Promise<{ signer?: string }> {
  if (channels.length !== 1 || isClaimId(channels[0])) return {};
  const init = await fetchReferenceMessage(channels[0]);
  const signer = init && referenceSigner(init);
  if (!signer) throw new Error('Search channel unavailable');
  return { signer: committerUri(signer) };
}

async function fetchHomepageEligibleSearchPage(
  params: ClaimSearchOptions,
  page: number,
  pageSize: number
): Promise<ClaimSearchResponse> {
  const state = homepageContinuationState(params, pageSize);
  const run = state.pending
    .catch(() => undefined)
    .then(() => ensureHomepageContinuationPage(state, params, page, pageSize));
  state.pending = run.then(
    () => undefined,
    () => undefined
  );
  await run;

  const items = state.pages[page - 1] || [];
  const first = (page - 1) * pageSize;
  const hasNextPage = items.length === pageSize && (!state.sourceExhausted || state.queued.length >= pageSize);
  return {
    items,
    page,
    page_size: pageSize,
    total_items: first + items.length + (hasNextPage ? 1 : 0),
    total_pages: hasNextPage ? page + 1 : Math.max(1, page),
  };
}

function homepageContinuationState(params: ClaimSearchOptions, pageSize: number): HomepageContinuationState {
  const key = homepageContinuationKey(params, pageSize);
  const existing = homepageContinuationCache.get(key);
  if (existing) {
    homepageContinuationCache.delete(key);
    homepageContinuationCache.set(key, existing);
    return existing;
  }

  while (homepageContinuationCache.size >= HOMEPAGE_CONTINUATION_CACHE_LIMIT) {
    const oldest = homepageContinuationCache.keys().next().value;
    if (oldest === undefined) break;
    homepageContinuationCache.delete(oldest);
  }
  const state: HomepageContinuationState = {
    pages: [],
    queued: [],
    discovered: new Set(paramValues(params, 'homepage_exclude_ids')),
    sourceExhausted: false,
    pending: Promise.resolve(),
  };
  homepageContinuationCache.set(key, state);
  return state;
}

function homepageContinuationKey(params: ClaimSearchOptions, pageSize: number): string {
  const entries = Object.keys(params as any)
    .filter((key) => key !== 'page' && key !== 'no_totals')
    .sort()
    .map((key) => [key, (params as any)[key]]);
  return JSON.stringify({ pageSize, params: Object.fromEntries(entries) });
}

async function ensureHomepageContinuationPage(
  state: HomepageContinuationState,
  params: ClaimSearchOptions,
  requestedPage: number,
  pageSize: number
): Promise<void> {
  while (state.pages.length < requestedPage) {
    const selected: Array<Claim> = [];
    const deferred: Array<Claim> = [];
    const selectedChannels = new Set<string>();

    while (selected.length < pageSize) {
      while (state.queued.length && selected.length < pageSize) {
        const claim = state.queued.shift();
        if (!claim) continue;
        const channelIdentity = homepageClaimChannelIdentity(claim);
        if (channelIdentity && selectedChannels.has(channelIdentity)) {
          deferred.push(claim);
          continue;
        }
        if (channelIdentity) selectedChannels.add(channelIdentity);
        selected.push(claim);
      }
      if (selected.length === pageSize || state.sourceExhausted) break;
      await appendHomepageContinuationBatch(state, params);
    }

    state.queued = [...deferred, ...state.queued];
    if (selected.length !== pageSize) {
      const completeCount = (params as any).homepage_allow_filtered_final_page
        ? selected.length
        : Math.floor(selected.length / HOMEPAGE_COMPLETE_ROW_SIZE) * HOMEPAGE_COMPLETE_ROW_SIZE;
      if (completeCount > 0) state.pages.push(selected.slice(0, completeCount));
      return;
    }
    state.pages.push(selected);
  }
}

async function appendHomepageContinuationBatch(
  state: HomepageContinuationState,
  params: ClaimSearchOptions
): Promise<void> {
  // A cursor continues only the request that gave it, so the time bound is fixed once.
  state.request ??= homepageContinuationRequest(params);
  const { ids, cursor } = await fetchSearchLocators(
    state.cursor ? { ...state.request, cursor: state.cursor } : state.request
  );
  state.cursor = cursor;
  if (!cursor) state.sourceExhausted = true;
  if (!ids.length) return;

  const claims = await Promise.all(ids.map((id) => resolveImmutableClaimById(id).catch(() => null)));
  claims.forEach((claim) => {
    if (!claim || !isHomepageEligibleClaim(claim, (params as any).homepage_include_future === true)) return;
    if (!homepageClaimMatchesChannelConstraints(claim, params)) return;
    const identity = String(claim.immutable_id || claim.claim_id || claim.canonical_url || '');
    if (!identity || state.discovered.has(identity)) return;
    state.discovered.add(identity);
    state.queued.push(claim);
  });
}

// A home row continues with what was released before its snapshot hour.
function homepageContinuationRequest(params: ClaimSearchOptions): HyperbeamSearchRequest {
  const snapshotCreatedAt = Math.floor(toNumber((params as any).homepage_snapshot_created_at, 0));
  const options =
    snapshotCreatedAt > 0 ? { ...params, timestamp: undefined, release_time: `<${snapshotCreatedAt}` } : params;
  return {
    ...hyperbeamClaimSearchRequest(options, snapshotCreatedAt || undefined),
    limit: HOMEPAGE_CONTINUATION_BATCH_SIZE,
  };
}

function homepageClaimMatchesChannelConstraints(claim: Claim, params: ClaimSearchOptions): boolean {
  const channelId = String(claim.signing_channel?.claim_id || (claim as any).channel_id || '').toLowerCase();
  if (!channelId) return false;

  const allowed = paramValues(params, 'channel_ids', 'channel-ids').map((id) => id.toLowerCase());
  if (allowed.length && !allowed.includes(channelId)) return false;

  const excluded = paramValues(params, 'not_channel_ids', 'not-channel-ids').map((id) => id.toLowerCase());
  return !excluded.includes(channelId);
}

function homepageClaimChannelIdentity(claim: Claim): string {
  const source = claim as any;
  return String(source.signing_channel?.immutable_id || source.signing_channel?.claim_id || source.channel_id || '');
}

function isHomepageEligibleClaim(claim: Claim, includeFuture = false): boolean {
  if ((claim as any).value_type === 'repost' || (claim as any)['value-type'] === 'repost') return false;
  if ((claim as any).reposted_claim || (claim as any)['reposted-claim']) return false;
  if (isClaimNsfw(claim)) return false;
  if (!claim.signing_channel?.claim_id) return false;
  const displayed: any = claim;
  const value = displayed?.value || {};
  const source = value.source || {};
  const sdHash = source.sd_hash || source['sd-hash'];
  const mediaType = String(source.media_type || source['media-type'] || '').toLowerCase();
  const streamType = value.stream_type || value['stream-type'];
  if (
    !sdHash ||
    !String(sdHash).trim() ||
    (!['video/', 'audio/', 'image/'].some((prefix) => mediaType.startsWith(prefix)) &&
      !(streamType === 'document' && mediaType.startsWith('text/markdown')))
  ) {
    return false;
  }
  const thumbnail = value.thumbnail;
  const thumbnailUrl =
    (typeof thumbnail === 'string' ? thumbnail : thumbnail?.url) || value.thumbnail_url || value['thumbnail-url'];
  const thumbnailLink = value['thumbnail+link'] || value['thumbnail-link'];
  if ((!thumbnailUrl || !String(thumbnailUrl).trim()) && !/^[A-Za-z0-9_-]{43}$/.test(String(thumbnailLink || ''))) {
    return false;
  }

  const rawReleaseTime = value.release_time ?? value['release-time'];
  const parsed = Number(rawReleaseTime);
  const effectiveTime =
    Number.isFinite(parsed) && parsed > 0 && parsed !== LEGACY_UNSET_RELEASE_TIME
      ? parsed >= 1_000_000_000_000
        ? Math.floor(parsed / 1000)
        : parsed
      : toNumber(displayed.meta?.creation_timestamp || displayed.timestamp, 0);
  return effectiveTime > 0 && (includeFuture || effectiveTime <= Math.floor(Date.now() / 1000));
}

async function fetchNativeChannelClaimSearch(
  params: ClaimSearchOptions,
  channelIds: Array<string>
): Promise<ClaimSearchResponse> {
  const page = Math.max(1, toNumber(params.page, 1));
  const pageSize = Math.max(1, toNumber(params.page_size, 20));
  const itemSets = await Promise.all(
    Array.from(new Set(channelIds)).map((channelId) => fetchNativeUploadItemIds({ 'channel-id': channelId }))
  );
  const claims = (await resolveNativeUploadItems(itemSets.flat()))
    .filter((claim) => channelIds.includes(claim.signing_channel?.claim_id))
    .filter((claim) => nativeClaimMatchesSearchFilters(claim, params));
  const sorted = sortClaimSearchItems(claims, params);
  const start = (page - 1) * pageSize;
  return {
    items: sorted.slice(start, start + pageSize),
    page,
    page_size: pageSize,
    total_items: sorted.length,
    total_pages: Math.max(1, Math.ceil(sorted.length / pageSize)),
  };
}

// The channel-id index query cannot express tag or release-time selectors,
// so callers like the "Upcoming" rails (which search for scheduled tags and
// future release times) would otherwise receive every upload on the channel.
function nativeClaimMatchesSearchFilters(claim: any, params: ClaimSearchOptions): boolean {
  const claimTags = (((claim.value && claim.value.tags) || []) as Array<any>).map(String);
  const anyTags = paramValues(params, 'any_tags', 'any-tags');
  if (anyTags.length && !anyTags.some((tag) => claimTags.includes(tag))) return false;
  const notTags = paramValues(params, 'not_tags', 'not-tags');
  if (notTags.length && notTags.some((tag) => claimTags.includes(tag))) return false;
  if ((params as any).has_no_source && claim.value?.source) return false;
  if ((params as any).has_source && !claim.value?.source) return false;
  const releaseTime = toNumber(claim.value?.release_time || claim.timestamp, 0);
  for (const constraint of paramValues(params, 'release_time', 'release-time')) {
    const match = String(constraint).match(/^([<>]=?)(\d+)$/);
    if (!match) continue;
    const bound = Number(match[2]);
    if (match[1] === '>' && !(releaseTime > bound)) return false;
    if (match[1] === '>=' && !(releaseTime >= bound)) return false;
    if (match[1] === '<' && !(releaseTime < bound)) return false;
    if (match[1] === '<=' && !(releaseTime <= bound)) return false;
  }
  return true;
}

function sortClaimSearchItems(items: Array<Claim>, params: ClaimSearchOptions): Array<Claim> {
  const ascending = paramValues(params, 'order_by', 'order-by')[0] === '^release_time';
  return [...items].sort((left, right) => {
    const leftTime = toNumber((left.value as any)?.release_time || left.timestamp, 0);
    const rightTime = toNumber((right.value as any)?.release_time || right.timestamp, 0);
    const timeDelta = ascending ? leftTime - rightTime : rightTime - leftTime;
    if (timeDelta) return timeDelta;
    return String((left as any).immutable_id || left.claim_id).localeCompare(
      String((right as any).immutable_id || right.claim_id)
    );
  });
}

async function fetchSearchLocators(request: HyperbeamSearchRequest) {
  const base = hyperbeamBaseUrl();
  if (!base) throw new Error('HyperBEAM node is not configured');
  const response = await fetch(base + SEARCH_PATH, {
    method: 'POST',
    headers: SEARCH_HEADERS,
    body: JSON.stringify(request),
    signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
  });
  return readSearchPage(response);
}

// Hits are IDs of any kind of unit: an LBRY transaction, an Odysee message
// or any other permaweb item. Each is read and checked when it resolves.
export function fetchSearchIds(request: HyperbeamSearchRequest) {
  return fetchSearchLocators(request);
}

// A resolved hit that the search page does not list: untitled data, or a
// mature claim while mature results are off.
export function searchHidesClaim(claim: any, nsfw?: boolean): boolean {
  return Boolean(claim?.hyperbeam?.untitled) || (nsfw === false && Boolean(claim) && isClaimNsfw(claim));
}

function withClaimMediaMetadata(claim: any, mediaMetadata?: Record<string, any>): any {
  if (
    !claim ||
    !mediaMetadata ||
    claimPathParts(claim.immutable_id) ||
    claim.hyperbeam?.commitment_verification === 'verified'
  )
    return claim;
  const sourceAudio = isObject(value(mediaMetadata, 'audio')) ? value(mediaMetadata, 'audio') : null;
  const sourceVideo = isObject(value(mediaMetadata, 'video')) ? value(mediaMetadata, 'video') : null;
  if (!sourceAudio && !sourceVideo) return claim;

  const claimValue = isObject(claim.value) ? claim.value : {};
  const claimAudio = isObject(value(claimValue, 'audio')) ? value(claimValue, 'audio') : {};
  const claimVideo = isObject(value(claimValue, 'video')) ? value(claimValue, 'video') : {};
  return {
    ...claim,
    value: {
      ...claimValue,
      ...(sourceAudio ? { audio: { ...sourceAudio, ...claimAudio } } : {}),
      ...(sourceVideo ? { video: { ...sourceVideo, ...claimVideo } } : {}),
    },
  };
}

// ── References: stock reference@1.0 ─────────────────────────────────────────
// Uploads, channels and comments are references whose value is their current
// item. The page selects the head itself with the device's rules
// (`nativeReferences.ts`), over the device's own discovery query.

async function fetchReferenceMessage(id: string): Promise<ReferenceMessage | null> {
  if (!isAoId(id)) return null;
  const verified = await fetchVerifiedReference(id);
  return verified && verifiedReferenceMessage(verified);
}

function verifiedReferenceMessage(verified: VerifiedNativeMessage): ReferenceMessage | null {
  return normalizeReferenceMessage(verified.payload, verified.messageId, verified.owner, verified.committers[0]);
}

async function fetchReferenceInit(message: ReferenceMessage | null): Promise<ReferenceMessage | null> {
  if (!message || message.is_init) return message;
  const init = await fetchReferenceMessage(message.reference_id);
  return init?.is_init ? init : null;
}

async function fetchReferenceCandidates(signer: string, referenceId: string): Promise<Array<ReferenceCandidate>> {
  const query = referenceSetsQuery(signer, referenceId);
  const candidates: Array<ReferenceCandidate> = [];
  let after: string | undefined;
  do {
    const page = referenceQueryPage(
      await fetchPublicDeviceJson(`${QUERY_DEVICE}/graphql`, { query, variables: after ? { after } : {} })
    );
    candidates.push(...page.candidates);
    after = page.next;
  } while (after);
  return candidates;
}

// Every set that the device's discovery reports, loaded, in its order.
async function fetchReferenceSets<T>(
  signer: string,
  referenceId: string,
  load: (id: string) => Promise<T | null>
): Promise<Array<T>> {
  const candidates = await fetchReferenceCandidates(signer, referenceId);
  return (await Promise.all(candidates.map(({ id }) => load(id).catch(() => null)))).filter((item): item is T =>
    Boolean(item)
  );
}

// The newest valid set, else the init.
async function fetchReferenceHead(init: ReferenceMessage): Promise<ReferenceMessage | null> {
  const signer = referenceSigner(init);
  if (!signer) return null;
  const candidates = await fetchReferenceCandidates(signer, init.id);
  return (await selectReferenceSet(init, candidates, fetchReferenceMessage)) || init;
}

// The item the head names, or null when the reference's authority did not
// sign it.
async function fetchReferenceItem(
  init: ReferenceMessage
): Promise<{ authority: string; head: ReferenceMessage; item: VerifiedNativeMessage } | null> {
  const authority = referenceAuthority(init);
  const head = authority ? await fetchReferenceHead(init) : null;
  if (!head?.reference_value) return null;
  const item = await fetchVerifiedNativeMessage(head.reference_value);
  return item?.owner === authority ? { authority, head, item } : null;
}

// The references whose init or a set names this item, by their init, once
// each.
async function fetchReferencesNaming(itemId: string): Promise<Array<ReferenceMessage>> {
  const pointers = await fetchHyperbeamQueryPaths({ 'reference-value': itemId });
  const inits = await Promise.all(pointers.map(async (id) => fetchReferenceInit(await fetchReferenceMessage(id))));
  return inits.filter(
    (init, index): init is ReferenceMessage =>
      Boolean(init) && inits.findIndex((other) => other?.id === init.id) === index
  );
}

// A reference's state: its init, its head and the item the head names,
// signed by the reference's authority.
type ReferenceState = { init: ReferenceMessage; head: ReferenceMessage; item: VerifiedNativeMessage };

// Each signer's state of the reference whose init carries these keys: the
// inits `~query@1.0` finds and those this page wrote that the index may not
// list yet, each verified, checked against the keys and its own authority
// (the init's signer). One signer's several inits (two first writes at once)
// give the newest head.
async function fetchReferenceStates(keys: Record<string, string>): Promise<Map<string, ReferenceState>> {
  const key = stableJson(keys);
  return cachedNativeQuery(nativeReferenceStateCache, key, async () => {
    const ids = uniquePaths([...(await fetchHyperbeamQueryPaths(keys)), ...(recentReferenceInits.get(key) || [])]);
    const states = await resolveNativeCommentPaths(ids, async (id): Promise<ReferenceState | null> => {
      const init = await fetchReferenceMessage(id);
      if (
        !init?.is_init ||
        referenceAuthority(init) !== init.owner ||
        Object.entries(keys).some(([name, expected]) => init.payload[name] !== expected)
      ) {
        return null;
      }
      const current = await fetchReferenceItem(init);
      return current && { init, head: current.head, item: current.item };
    });
    const latest = new Map<string, ReferenceState>();
    for (const state of states) {
      const best = latest.get(state.init.owner);
      if (!best || newerReference(state, best)) latest.set(state.init.owner, state);
    }
    return latest;
  });
}

// Point the reference with these keys at a new value: a set on the current
// state, else an init that carries the keys. The head must read back as the
// new value. Returns the reference's ID.
async function writeReferenceValue(
  write: Write,
  keys: Record<string, string>,
  current: ReferenceState | undefined,
  value: string,
  label: string
): Promise<string> {
  const key = stableJson(keys);
  let referenceId = current?.init.id;
  if (current) {
    await setNativeReference(write, current, value, label);
  } else {
    referenceId = await write(referenceInitMessage(value, Date.now(), keys), label);
    const init = await fetchReferenceMessage(referenceId);
    const written = init && (await fetchReferenceItem(init));
    if (written?.item.messageId !== value || written.authority !== (await activeHyperbeamAccountOwner())) {
      throw new Error(`HyperBEAM did not confirm the ${label}.`);
    }
    recentReferenceInits.set(key, [...(recentReferenceInits.get(key) || []), referenceId]);
  }
  nativeReferenceStateCache.delete(key);
  return referenceId;
}

function referenceWriteKey(keys: Record<string, string>): string {
  return `hyperbeam-reference:${hyperbeamBaseUrl()}:${stableJson(keys)}`;
}

type NativeUploadHead = {
  init: ReferenceMessage;
  head: ReferenceMessage;
  item: VerifiedNativeMessage;
  upload: NativeUpload;
  description: string;
};

// The upload a reference names now, or null when its head is not an upload
// item signed by the reference's authority (a tombstone, another kind).
async function fetchNativeUploadHead(init: ReferenceMessage): Promise<NativeUploadHead | null> {
  const current = await fetchReferenceItem(init);
  return current && nativeUploadHead(init, current.head, current.item);
}

async function nativeUploadHead(
  init: ReferenceMessage,
  head: ReferenceMessage,
  item: VerifiedNativeMessage
): Promise<NativeUploadHead | null> {
  const upload = normalizeNativeUpload(item.payload);
  if (!upload) return null;
  const long = upload.description_id ? await fetchVerifiedNativeMessage(upload.description_id) : null;
  const description =
    (long?.owner === item.owner && nativeUploadDescription(long.payload)) || upload.metadata.description;
  return { init, head, item, upload, description };
}

async function nativeUploadClaim(current: NativeUploadHead): Promise<any | null> {
  const { init, item, upload, description } = current;
  const authority = referenceAuthority(init);
  const { source, metadata, content } = upload;
  const channelId = source.channel_id;
  const channel = channelId ? await fetchNativeChannel(channelId) : null;
  // Only the uploader's own channel signs the upload.
  const signingChannel = channel?.owner === authority ? nativeChannelResult(channel) : null;
  const mediaUrl =
    'playlist' in content
      ? `${hyperbeamBaseUrl()}/${item.messageId}#sha256=${await sha256(new TextEncoder().encode(content.playlist).buffer)}`
      : hyperbeamReadUrl(hyperbeamBaseUrl(), content.data_id);
  const claim = immutableClaimFromHyperbeam(
    {
      type: upload.type,
      name: source.name,
      filename: source.filename,
      'media-type': source.media_type,
      'source-size': source.size,
      'streaming-url': mediaUrl,
      title: metadata.title,
      description,
      'thumbnail-url': metadata.thumbnail_url,
      license: metadata.license,
      'license-url': metadata.license_url,
      'release-time': metadata.release_time,
      'video-duration': source.video_duration,
      'video-width': source.video_width,
      'video-height': source.video_height,
      'audio-duration': source.audio_duration,
      timestamp: Math.floor(Number(init.timestamp ?? 0n) / 1000),
    },
    init.id,
    signingChannel,
    signingChannel ? channelId : undefined
  );
  if (!claim) return null;
  const activeOwner = await activeHyperbeamAccountOwner();
  const dated = await withCompatibilityDate({
    ...claim,
    value: { ...claim.value, tags: metadata.tags, languages: metadata.languages },
  });
  return {
    ...dated,
    is_my_output: Boolean(activeOwner && activeOwner === authority),
    hyperbeam: {
      ...dated.hyperbeam,
      reference_id: init.id,
      item_id: item.messageId,
      'data-id': 'playlist' in content ? item.messageId : content.data_id,
      owner: authority,
      committers: [authority],
      commitment_verification: 'verified',
    },
  };
}

// A verified message in its own form. A reference (its init or a set) shows
// its head, and an upload or channel item the head of the reference that
// names it. A playlist snapshot shows as a playlist. Any other message, or
// an item no reference names, shows by its own fields.
async function verifiedMessageClaim(record: VerifiedNativeMessage): Promise<any | null> {
  const reference = verifiedReferenceMessage(record);
  if (reference) {
    const init = await fetchReferenceInit(reference);
    return init ? nativeReferenceClaim(init) : null;
  }
  const playlist = await nativePlaylistSnapshotFromRecord(record);
  if (playlist) return nativePlaylistClaim(playlist, (await activeHyperbeamAccountOwner()) === playlist.owner);
  if (normalizeNativeUpload(record.payload) || normalizeNativeChannel(record.payload)) {
    const inits = (await fetchReferencesNaming(record.messageId)).filter(
      (init) => referenceAuthority(init) === record.owner
    );
    for (const init of inits) {
      const claim = await nativeReferenceClaim(init);
      if (claim) return claim;
    }
    // The reference that names it shows nothing: its head is a tombstone.
    if (inits.length) return null;
  }
  return messageClaim(record.payload, record.messageId, record.messageId, record);
}

// A deleted reference's head is a tombstone and shows nothing.
async function nativeReferenceClaim(init: ReferenceMessage): Promise<any | null> {
  const playlist = normalizeNativePlaylistReference({
    ...init.payload,
    message_id: init.id,
    'hyperbeam-owner': init.owner,
    'hyperbeam-committer': init.committer,
  });
  if (playlist) return nativePlaylistReferenceClaim(playlist);
  // A legacy channel's profile reference shows the channel it edits.
  const legacyId = legacyProfileReferenceId(init.payload);
  if (legacyId) return legacyClaimById(legacyId);
  const current = await fetchReferenceItem(init);
  if (!current) return null;
  const channel = nativeChannelFromItem(init, current.item);
  if (channel) return nativeChannelClaim(channel);
  const upload = await nativeUploadHead(init, current.head, current.item);
  if (upload) return nativeUploadClaim(upload);
  const { state, 'reference-id': target } = current.item.payload;
  if (state === 'deleted' && target === init.id) return null;
  return messageClaim(current.item.payload, current.item.messageId, init.id, current.item);
}

// Upload items match these selectors in any version. `type` keeps out the
// other messages that carry them (video pieces, comments, profiles).
async function fetchNativeUploadItemIds(selectors: Record<string, any>): Promise<Array<string>> {
  const sets = await Promise.all(NATIVE_UPLOAD_TYPES.map((type) => fetchHyperbeamQueryPaths({ ...selectors, type })));
  return Array.from(new Set(sets.flat()));
}

// The head of each upload that the items belong to, once per reference.
async function resolveNativeUploadItems(ids: Array<string>): Promise<Array<Claim>> {
  const claims = await Promise.all(ids.map((id) => resolveImmutableClaimById(id).catch(() => null)));
  return claims.filter(
    (claim, index): claim is Claim =>
      claim?.value_type === 'stream' &&
      Boolean(claim.hyperbeam?.reference_id) &&
      claims.findIndex((other) => other?.claim_id === claim.claim_id) === index
  );
}

function uploadWriteKey(referenceId: string): string {
  return `hyperbeam-upload:${hyperbeamBaseUrl()}:${referenceId}`;
}

async function fetchOwnNativeUploadHead(claim: any): Promise<NativeUploadHead> {
  const referenceId = String(claim?.hyperbeam?.reference_id || '');
  const init = await fetchReferenceMessage(referenceId);
  if (!init?.is_init) throw new Error('HyperBEAM reference not found for this upload.');
  const owner = await activeHyperbeamAccountOwner();
  if (!owner || referenceAuthority(init) !== owner) throw new Error('Only the uploader can modify this upload.');
  const current = await fetchNativeUploadHead(init);
  if (!current) throw new Error('This upload could not be verified.');
  return current;
}

// Write the new value, then point the reference at it. Every write is signed
// by the reference's authority. The head must read back as the new value.
async function setNativeReference(
  write: Write,
  current: { init: ReferenceMessage; head: ReferenceMessage },
  value: string,
  label: string
): Promise<any> {
  const timestamp = nextReferenceTimestamp(current.head);
  await write(referenceSetMessage(current.init.id, value, timestamp), label);
  const head = await fetchReferenceHead(current.init);
  if (head?.reference_value !== value) throw new Error(`HyperBEAM did not confirm the ${label}.`);
}

export async function fetchHyperbeamUploadUpdate(claim: any, metadata: NativeUploadMetadata): Promise<any> {
  const referenceId = String(claim?.hyperbeam?.reference_id || '');
  return serializeUploadWrite(uploadWriteKey(referenceId), async () => {
    const current = await fetchOwnNativeUploadHead(claim);
    const { upload } = current;
    // Omitted metadata keeps its value. Empty strings and lists clear it.
    const next: Record<string, any> = { ...upload.metadata, description: current.description };
    for (const [key, field] of Object.entries(metadata)) if (field !== undefined) next[key] = field;
    const long = nativeUploadLongDescription(next.description);
    const itemId = await activeWalletSigner().write(async (write) => {
      const descriptionId = !long
        ? undefined
        : long === current.description && upload.description_id
          ? upload.description_id
          : await write(nativeUploadDescriptionItem(long), 'upload description');
      const itemId = await write(nativeUploadItem(upload.source, upload.content, next, descriptionId), 'upload');
      await setNativeReference(write, current, itemId, 'upload edit');
      return itemId;
    });
    const updated = await resolveImmutableClaimById(current.init.id);
    if (updated?.hyperbeam?.item_id !== itemId) throw new Error('HyperBEAM did not confirm the upload edit.');
    return updated;
  });
}

// Stock reference@1.0 has no delete: the reference is set to a tombstone.
export async function fetchHyperbeamUploadDelete(claim: any): Promise<void> {
  const referenceId = String(claim?.hyperbeam?.reference_id || '');
  return serializeUploadWrite(uploadWriteKey(referenceId), async () => {
    const current = await fetchOwnNativeUploadHead(claim);
    await activeWalletSigner().write(async (write) =>
      setNativeReference(
        write,
        current,
        await write(referenceTombstone(current.init.id), 'upload deletion'),
        'upload deletion'
      )
    );
  });
}

// List the active identity's uploads: items naming its profile, verified
// and resolved to their heads before pagination.
export async function fetchHyperbeamUploads(params: any): Promise<any | null> {
  const page = toNumber(params?.page, 1);
  const pageSize = toNumber(params?.page_size, 20);
  const claimType = paramValues(params, 'claim_type', 'claim-type');
  if (claimType.length && !claimType.includes('stream')) {
    return { items: [], page, page_size: pageSize, total_items: 0, total_pages: 0 };
  }

  const account = getHyperbeamAccount();
  const owner = await activeHyperbeamAccountOwner();
  if (!owner || !account) return { items: [], page, page_size: pageSize, total_items: 0, total_pages: 0 };

  const claims = (await resolveNativeUploadItems(await fetchNativeUploadItemIds({ 'channel-id': account.id }))).filter(
    (claim: any) =>
      claim.signing_channel?.claim_id === account.id &&
      claim.is_my_output === true &&
      verifiedNativeOwnerMatches(claim.hyperbeam?.owner, owner)
  );

  const start = (page - 1) * pageSize;
  return {
    items: claims.slice(start, start + pageSize),
    page,
    page_size: pageSize,
    total_items: claims.length,
    total_pages: claims.length ? Math.ceil(claims.length / pageSize) : 0,
  };
}

export async function fetchHyperbeamClaimsByIds(ids: Array<string>): Promise<Array<Claim>> {
  const claims = await Promise.all(ids.filter(Boolean).map(fetchStoreClaimByAnyId));
  return claims.flat().filter(Boolean);
}

// A 40-digit hex string is a claim ID; anything else is read by its ID.
async function fetchStoreClaimByAnyId(id: string): Promise<Array<Claim>> {
  const claim = await (isClaimId(id) ? legacyClaimById(id) : resolveImmutableClaimById(id)).catch(() => null);
  return claim ? [claim] : [];
}

export async function fetchHyperbeamResolveClaimIds(params: ClaimSearchOptions): Promise<ClaimSearchResponse | null> {
  const claimIds = stringList((params as any).claim_ids || (params as any).claimIds);
  encodeSearchFilters({ 'claim-id': claimIds });
  const items = (await Promise.all(claimIds.map(fetchStoreClaimByAnyId))).flat().filter(Boolean);

  return {
    items,
    page: toNumber((params as any).page, 1),
    page_size: toNumber((params as any).page_size, items.length || claimIds.length || 1),
    total_items: items.length,
    total_pages: items.length ? 1 : 0,
  };
}

export async function fetchHyperbeamVerifyClaimSignature(
  _params: VerifyClaimSignatureParams
): Promise<VerifyClaimSignatureResponse | null> {
  return { is_valid: false };
}

function isFetchTimeoutOrNetworkError(error: any) {
  const name = String(error?.name || '');
  const message = String(error?.message || error || '');
  return (
    name === 'TimeoutError' || name === 'AbortError' || message === 'Failed to fetch' || message === 'signal timed out'
  );
}

function hyperbeamBaseUrl(): string {
  return hyperbeamNodeOrigin();
}

function buildDeviceUrl(baseUrl: string, path: string): string {
  return `${baseUrl}/${path}`;
}

function compactParams(params: Record<string, any>): Record<string, any> {
  return Object.fromEntries(
    Object.entries(params).filter(([key, value]) => key !== 'no_auth' && value !== undefined && value !== null)
  );
}

function stableJson(value: any): string {
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;

  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
    .join(',')}}`;
}

function commentFromHyperbeam(
  id: string,
  comment: NativeComment,
  channel: { id: string; name: string } | null,
  timestamp: number,
  updatedAt?: number
): any {
  return compactParams({
    schema: NATIVE_COMMENT_SCHEMA,
    type: NATIVE_COMMENT_TYPE,
    comment_id: id,
    comment: comment.body,
    claim_id: comment.target,
    parent_id: comment.parent_id,
    channel_id: channel?.id,
    channel_name: channel?.name,
    channel_url: nativeChannelUri(channel?.name, channel?.id),
    hyperbeam_profile_id: channel?.id,
    timestamp,
    updated_at: updatedAt,
    replies: 0,
    support_amount: comment.support_amount,
    support_tx_id: comment.support_tx_id,
    sticker: comment.sticker,
    mentioned_channels: comment.mentioned_channels,
    is_protected: comment.is_protected,
  });
}

function nativeChannelIdentityFromUri(uri: string): { id: string; name: string } | null {
  try {
    const parsed = parseURI(String(uri));
    return parsed.channelName && !parsed.streamName && isAoId(parsed.channelClaimId)
      ? { id: String(parsed.channelClaimId), name: String(parsed.channelName) }
      : null;
  } catch {
    return null;
  }
}

function nativeChannelUri(name: any, id: any): string | undefined {
  if (!name || !(isNativeMessageId(id) || isLegacyChannelId(id))) return undefined;
  return buildURI({ channelName: safeClaimName(name), channelClaimId: String(id) }, true);
}

function responsePayload(response: any): any {
  if (!response) return null;
  const body = parseJsonString(response.body);
  const payload = body || response;

  if (payload && payload.jsonrpc && payload.result !== undefined) return payload.result;
  if (payload && payload.success === true && payload.data !== undefined) return payload.data;
  if (payload && payload.result !== undefined) return payload.result;
  if (payload && payload.data !== undefined) return payload.data;

  return payload;
}

function parseJsonString(value: any): any {
  if (typeof value !== 'string') return null;

  try {
    return JSON.parse(value);
  } catch (_e) {
    return null;
  }
}

function urlsFromResolveParams(params: any): Array<string> {
  const source = params?.urls || params?.uris || params?.url || params?.uri;
  if (Array.isArray(source)) return source.filter(Boolean);
  return source ? [source] : [];
}

function claimIdFromUri(uri: string): string | null {
  try {
    const parsed = parseURI(String(uri));
    const claimId = parsed.streamClaimId || parsed.channelClaimId;
    return claimId ? String(claimId) : null;
  } catch (_e) {
    return null;
  }
}

function uriWithClaimId(uri: any, claimId: any): string | null {
  if (!uri || !claimId) return null;
  const text = String(uri);
  const hashIndex = text.lastIndexOf('#');
  return hashIndex === -1 ? `${text}#${claimId}` : `${text.slice(0, hashIndex)}#${claimId}`;
}

function sdkClaimFromHyperbeam(result: any, requestedClaimId?: string): any {
  if (!result) return null;
  // Evidence messages carry the raw claim protobuf hex under `claim`; only a
  // nested claim *object* is a claim to map, a string is source bytes.
  const claim = responsePayload(isObject(result.claim) ? result.claim : result);
  const nativeUpload = Boolean(
    value(claim, 'hyperbeam') ||
    value(claim, 'hyperbeam+link', 'hyperbeam-link') ||
    value(claim, 'hyperbeam_upload', 'hyperbeam-upload')
  );
  const claimId = nativeUpload && requestedClaimId ? requestedClaimId : value(claim, 'claim_id', 'claim-id');
  if (!claim || !claimId) return claim;
  const txid = value(claim, 'txid', 'tx-id');
  const hyperbeam = value(claim, 'hyperbeam') || {};
  const mediaId = value(hyperbeam, 'media_id', 'media-id', 'mediaId') || value(claim, 'claim_id', 'claim-id');
  const valueType = value(claim, 'value_type', 'value-type') || claim.value_type;
  const meta = normalizeHyperbeamClaimMeta(value(claim, 'meta'));

  return {
    ...claim,
    claim_id: claimId,
    immutable_id: nativeUpload ? claimId : value(claim, 'immutable_id', 'immutable-id') || claimId,
    txid: nativeUpload ? claimId : txid,
    ...(nativeUpload
      ? {
          hyperbeam: {
            ...hyperbeam,
            upload_id: claimId,
            media_id: mediaId,
            read_path:
              value(hyperbeam, 'read_path', 'read-path') ||
              (mediaId ? hyperbeamReadUrl(hyperbeamBaseUrl(), mediaId) : undefined),
          },
        }
      : {}),
    name: value(claim, 'name', 'claim-name') || claim.name,
    ...(nativeUpload
      ? {
          streaming_url: hyperbeamReadUrl(hyperbeamBaseUrl(), String(mediaId || claimId)),
          download_url: hyperbeamReadUrl(hyperbeamBaseUrl(), String(mediaId || claimId)),
        }
      : {}),
    canonical_url: nativeUpload
      ? uriWithClaimId(value(claim, 'canonical_url', 'canonical-url') || claim.canonical_url, claimId)
      : value(claim, 'canonical_url', 'canonical-url') || claim.canonical_url,
    permanent_url: nativeUpload
      ? uriWithClaimId(value(claim, 'permanent_url', 'permanent-url') || claim.permanent_url, claimId)
      : value(claim, 'permanent_url', 'permanent-url') || claim.permanent_url,
    short_url: nativeUpload
      ? uriWithClaimId(value(claim, 'short_url', 'short-url') || claim.short_url, claimId)
      : value(claim, 'short_url', 'short-url') || claim.short_url,
    value_type: valueType,
    meta,
    signing_channel: claim.signing_channel
      ? normalizeHyperbeamChannelClaim(claim.signing_channel)
      : claim.signing_channel,
  };
}

function normalizeHyperbeamChannelClaim(channel: any): any {
  const name = channelClaimName(value(channel, 'name', 'claim-name', 'claim_name'));
  return {
    ...channel,
    type: channel.type || 'claim',
    name,
    normalized_name: name.toLowerCase(),
    value_type: value(channel, 'value_type', 'value-type') || 'channel',
    meta: normalizeHyperbeamClaimMeta(value(channel, 'meta')),
  };
}

function normalizeHyperbeamClaimMeta(meta: any = {}): any {
  const claimsInChannel = meta.claims_in_channel ?? meta['claims-in-channel'];
  return {
    activation_height: meta.activation_height ?? meta['activation-height'] ?? 0,
    ...(claimsInChannel !== undefined ? { claims_in_channel: claimsInChannel } : {}),
    creation_height: meta.creation_height ?? meta['creation-height'] ?? 0,
    creation_timestamp: meta.creation_timestamp ?? meta['creation-timestamp'] ?? 0,
    effective_amount: meta.effective_amount ?? meta['effective-amount'] ?? '0',
    expiration_height: meta.expiration_height ?? meta['expiration-height'] ?? 0,
    is_controlling: meta.is_controlling ?? meta['is-controlling'] ?? true,
    reposted: meta.reposted ?? 0,
    support_amount: meta.support_amount ?? meta['support-amount'] ?? '0',
    ...meta,
  };
}

// Only copy display fields from legacy SDK objects. The player, playlists
// and Redux all use the returned locators, including those on nested claims.
function legacyClaim(claim: any, checkedId?: string | null, signingChannel?: any, repost?: any) {
  if (!claim) return null;
  const { name, claim_id: id } = claim;
  if (id !== undefined && id !== checkedId && (typeof id !== 'string' || !isClaimId(id))) return null;
  if (name != null && (typeof name !== 'string' || regexInvalidURI.test(name.replace(/^@/, '')))) return null;
  const immutable = hyperbeamImmutableUri(checkedId);
  const fallback = name && isClaimId(id) ? claimUrl(name, id.toLowerCase()) : immutable;
  function component(part: string, record: any) {
    const match = part.match(/^([^#:]+)([#:])([a-f0-9]{1,40})$/);
    if (!match || match[1] !== record?.name || !isClaimId(record.claim_id)) return;
    const prefix = record.claim_id.toLowerCase().slice(0, match[3].length);
    if (prefix === match[3]) return record.name + match[2] + prefix;
  }
  function link(key: string) {
    const url = value(claim, key + '_url', key + '-url');
    if (immutable && url === immutable) return immutable;
    const parts = typeof url === 'string' && url.match(/^lbry:\/\/(?:(@[^/]+)\/)?([^/]+)$/);
    if (!parts) return fallback;
    const own = component(parts[2], claim);
    const channel = parts[1] && component(parts[1], signingChannel);
    if (!own || (parts[1] && !channel)) return fallback;
    return 'lbry://' + (channel ? channel + '/' : '') + own;
  }
  const point = claimPathParts(checkedId);
  const mediaUrl = point && claim.value_type !== 'channel' ? hyperbeamMediaUrl(checkedId) : undefined;
  const claimValue = claim.value && { ...claim.value };
  if (claimValue?.source) claimValue.source = { ...claimValue.source, url: mediaUrl };
  if (claimValue?.release_time === LEGACY_UNSET_RELEASE_TIME) delete claimValue.release_time;
  return compactParams({
    address: claim.address,
    amount: claim.amount,
    claim_id: isClaimId(id) ? id.toLowerCase() : id,
    claim_op: claim.claim_op,
    claim_sequence: claim.claim_sequence,
    name,
    normalized_name: name?.toLowerCase(),
    type: 'claim',
    value_type: claim.value_type,
    height: claim.height,
    timestamp: claim.timestamp,
    confirmations: claim.confirmations,
    meta: claim.meta,
    is_my_output: claim.is_my_output,
    is_channel_signature_valid: claim.is_channel_signature_valid,
    hyperbeam_signature_valid: claim.hyperbeam_signature_valid,
    signing_channel: signingChannel,
    reposted_claim: repost,
    canonical_url: link('canonical'),
    permanent_url: link('permanent'),
    short_url: link('short'),
    immutable_id: checkedId,
    hyperbeam: checkedId ? { immutable_id: checkedId, 'immutable-id': checkedId } : undefined,
    txid: point?.id,
    nout: point?.nout,
    streaming_url: mediaUrl,
    download_url: mediaUrl,
    value: claimValue,
  });
}

function playbackPayloadFromStoreStream(payload: any): any | null {
  if (!payload) return null;
  const claimValue = isObject(value(payload, 'value')) ? value(payload, 'value') : {};
  const source = isObject(value(claimValue, 'source')) ? value(claimValue, 'source') : {};
  const txid = value(payload, 'txid');
  const nout = value(payload, 'nout');
  const sdHash = value(payload, 'sd-hash', 'sd_hash') || value(source, 'sd_hash', 'sd-hash');
  const mediaUrl = hyperbeamMediaUrl(value(payload, 'immutable_id'));
  if (!mediaUrl) return null;

  return compactParams({
    streaming_url: mediaUrl,
    download_url: mediaUrl,
    media_type: value(source, 'media_type', 'media-type') || (sdHash ? 'video/mp4' : undefined),
    source_size: value(source, 'size', 'byte-size', 'byte_size'),
    sd_hash: sdHash,
    claim_id: value(payload, 'claim-id', 'claim_id'),
    claim_name: value(payload, 'claim-name', 'claim_name', 'name'),
    file_name: value(source, 'name'),
    txid,
    nout,
  });
}

function value(source: any, ...keys: string[]): any {
  for (const key of keys) {
    if (source && source[key] !== undefined && source[key] !== null) return source[key];
  }
}

function stringList(source: any): Array<string> {
  const values = Array.isArray(source) ? source : source ? [source] : [];
  return values
    .flatMap((entry) => String(entry).split(','))
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function isObject(source: any): boolean {
  return Boolean(source) && typeof source === 'object' && !Array.isArray(source);
}

function toNumber(value: any, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toBoolean(value: any): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (value.toLowerCase() === 'true') return true;
    if (value.toLowerCase() === 'false') return false;
  }
  return Boolean(value);
}

// --- Generic-path upload/read-by-id support ---

async function fetchHyperbeamImmutableResolve(uri: string): Promise<any | null> {
  const immutableId = immutableRouteIdFromUri(uri);
  if (!immutableId) return null;

  // A token route (lbry://immutable_...) has no real claim name to compare
  // against; only enforce the name when the uri carries one.
  let name;
  try {
    const parsed = parseURI(uri);
    name = parsed.streamName || parsed.claimName;
  } catch {}
  if (name && hyperbeamImmutableIdFromToken(String(name))) name = undefined;
  return resolveImmutableClaimById(immutableId, name);
}

// One read by ID, in the node's own reply form. Its `signature-input` names
// each commitment's device: `alg="<device>/<type>"`, or a bare algorithm for
// httpsig@1.0. A message committed by lbry@1.0 is an LBRY transaction, held
// to that codec's rule: its `raw` hashes to the ID. A cache read (the page at
// its node's origin root, see `hyperbeamReadUrl`) replaces that commitment
// with the node's own httpsig, so a multipart reply with no commitment of
// another device is held to the same rule. Any other reply's body is left
// unread: its data is read where it shows. Headers carry the message's own
// fields.
type LbryTransaction = Awaited<ReturnType<typeof verifiedTransaction>>;

async function readMessage(id: string): Promise<{ fields: Record<string, string>; tx?: LbryTransaction } | null> {
  const response = await fetch(hyperbeamReadUrl(hyperbeamBaseUrl(), id), {
    credentials: 'omit',
    redirect: 'error',
    signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
  });
  if (!response.ok) {
    const body = new Uint8Array(await response.arrayBuffer());
    if (response.status === 404) return null;
    throw new LbryReadError(response.status, body);
  }
  const fields = Object.fromEntries(response.headers.entries());
  const devices = Array.from(String(fields['signature-input'] || '').matchAll(/;alg="([^"]+)"/g), ([, alg]) =>
    alg.includes('/') ? alg.split('/')[0] : 'httpsig@1.0'
  );
  const boundary = fields['content-type']?.match(/^multipart\/form-data;.*boundary="?([^";]+)/i)?.[1];
  if (!boundary || !(devices.includes('lbry@1.0') || devices.every((device) => device === 'httpsig@1.0'))) {
    response.body?.cancel();
    return { fields };
  }
  const raw = multipartField(new Uint8Array(await response.arrayBuffer()), boundary, 'raw');
  return { fields, tx: raw ? await verifiedTransaction(id, raw).catch(() => undefined) : undefined };
}

// One part of a multipart body, as bytes.
function multipartField(bytes: Uint8Array, boundary: string, name: string): Uint8Array | null {
  // One character per byte, so offsets in the text are offsets in the bytes.
  const text = new TextDecoder('latin1').decode(bytes);
  const delimiter = `--${boundary}`;
  for (let at = text.indexOf(delimiter); at >= 0; ) {
    const next = text.indexOf(`\r\n${delimiter}`, at + delimiter.length);
    const split = text.indexOf('\r\n\r\n', at);
    if (next < 0 || split < 0) return null;
    const head = text.slice(at + delimiter.length, split).split('\r\n');
    if (
      split < next &&
      head.some((line) => /^content-disposition: *form-data; *name="([^"]*)"$/i.exec(line)?.[1] === name)
    )
      return bytes.subarray(split + 4, next);
    at = next + 2;
  }
  return null;
}

const TITLE_KEYS = ['title', 'name'];

// Any message shows by its own fields: a title-like field names it, else
// its ID. Its data plays or shows by content type, read by its ID, or it is
// an ID card with a download link. A reference shows its head's fields
// under its own ID.
async function messageClaim(
  fields: Record<string, any>,
  dataId: string,
  id: string,
  record?: VerifiedNativeMessage
): Promise<any | null> {
  const title = TITLE_KEYS.map((key) => fields[key]).find((field) => typeof field === 'string' && field.trim());
  const contentType = String(fields['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const streamType = streamTypeFromMediaType(contentType) || (contentType.startsWith('text/') ? 'document' : 'binary');
  const claim = immutableClaimFromHyperbeam(
    compactParams({
      name: (title && slugFromText(title)) || id,
      title: title || id,
      description: typeof fields.description === 'string' ? fields.description : undefined,
      'media-type': contentType || 'application/octet-stream',
      'streaming-url': hyperbeamReadUrl(hyperbeamBaseUrl(), dataId),
      value: { stream_type: streamType },
    }),
    id
  );
  if (!claim) return null;
  const activeOwner = record && (await activeHyperbeamAccountOwner());
  return {
    ...claim,
    is_my_output: Boolean(activeOwner && activeOwner === record.owner),
    hyperbeam: {
      ...claim.hyperbeam,
      owner: record?.owner,
      committers: record?.committers,
      commitment_verification: record ? 'verified' : 'unverified',
      // Search lists only messages with a title: untitled data, such as the
      // page's own assets and video pieces, shows by its ID alone.
      untitled: !title || undefined,
    },
  };
}

// A message the verifier cannot check shows as unverified, unless it
// claims to be an Odysee record: those show only in their own forms.
function claimsOdyseeRecord(fields: Record<string, any>): boolean {
  return Boolean(
    fields.schema !== undefined ||
    fields.device === REFERENCE_DEVICE ||
    normalizeNativeUpload(fields) ||
    normalizeNativeChannel(fields)
  );
}

// Read a unit by its ID and build a claim, by its commitment: an LBRY
// transaction or one of its outputs, else whatever `verifyNativeMessage`
// checks, else the unverified message. Shared by the immutable-id route,
// search hits and names.
async function resolveImmutableClaimById(immutableId: string, name?: string): Promise<any | null> {
  const point = claimPathParts(immutableId);
  const id = point ? point.id : immutableId;
  if (!isAoId(id)) return null;
  let message;
  try {
    message = await readMessage(id);
  } catch (error) {
    const restriction = readRestriction(error);
    if (restriction) return contentRestrictionClaim(hyperbeamImmutableUri(immutableId), restriction, immutableId);
    throw error;
  }
  if (message?.tx) {
    const claims = point ? [await decodeClaim(message.tx, point.nout)] : await transactionClaims(message.tx);
    const claim = claims.find((item) => !name || item['claim-name'] === name);
    return claim ? lbryClaimWithChannel(claim) : null;
  }
  if (!message || point) return null;
  const record = await fetchVerifiedNativeMessage(id);
  const claim = record
    ? await verifiedMessageClaim(record)
    : claimsOdyseeRecord(message.fields)
      ? null
      : await messageClaim(message.fields, id, id);
  return claim && (!name || claim.name === name) ? claim : null;
}

// An upload without a release time is dated by its signed timestamp.
function withCompatibilityDate(claim: any): any {
  if (!claim) return claim;
  const releaseTime = toNumber(claim.value?.release_time, 0);
  if (releaseTime && releaseTime !== LEGACY_UNSET_RELEASE_TIME) return claim;
  const claimValue = { ...claim.value };
  if (releaseTime === LEGACY_UNSET_RELEASE_TIME) delete claimValue.release_time;
  const existingTimestamp = toNumber(claim.timestamp, 0);
  if (existingTimestamp) {
    return {
      ...claim,
      value: claimValue,
      meta: { ...claim.meta, creation_timestamp: existingTimestamp },
    };
  }
  return { ...claim, value: claimValue };
}

export async function fetchVerifiedNativeMessage(
  messageId: string,
  signal?: AbortSignal
): Promise<VerifiedNativeMessage | null> {
  const base = hyperbeamBaseUrl();
  if (!base) return null;
  return verifyNativeMessage(messageId, {
    read: (id, accept) =>
      fetch(hyperbeamReadUrl(base, id), {
        headers: { accept },
        redirect: 'error',
        signal: signal || timeoutSignal(HYPERBEAM_TIMEOUT_MS),
      }),
  });
}

async function fetchVerifiedReference(id: string): Promise<VerifiedNativeMessage | null> {
  const verified = await fetchVerifiedNativeMessage(id);
  return verified?.payload.device === REFERENCE_DEVICE ? verified : null;
}

function playbackPayloadFromUploadClaim(claim: any): any | null {
  if (!claim) return null;

  const source = claim.value?.source || {};
  const hyperbeam = claim.hyperbeam || {};
  const dataId = value(hyperbeam, 'data-id', 'data_id') || value(source, 'sd_hash', 'sd-hash', 'source');
  const recordId = value(hyperbeam, 'record-id', 'record_id') || value(claim, 'claim_id', 'claim-id');
  const explicitMediaUrl = absoluteHyperbeamUrl(claim.streaming_url || claim.download_url || source.url);
  const mediaId = dataId || recordId;
  const mediaUrl = explicitMediaUrl || (mediaId ? hyperbeamReadUrl(hyperbeamBaseUrl(), String(mediaId)) : '');
  if (!mediaUrl) return null;

  return {
    streaming_url: mediaUrl,
    download_url: mediaUrl,
    media_type: value(source, 'media_type', 'media-type') || 'application/octet-stream',
    source_size: value(source, 'size', 'byte-size', 'byte_size'),
    claim_id: value(claim, 'claim_id', 'claim-id'),
    claim_name: claim.name,
    file_name: source.name,
    sd_hash: dataId,
  };
}

function immutableClaimFromHyperbeam(
  result: any,
  immutableId: string,
  channelResult?: any,
  immutableSigningChannelId?: string
): any | null {
  const payload = storePayload(result);
  if (!payload) return null;

  const channelPayload = storePayload(channelResult);
  const channelSourceClaim = channelPayload ? sdkClaimFromHyperbeam(channelPayload) || channelPayload : null;
  const channelClaim0 = channelPayload
    ? normalizeHyperbeamChannelClaim({
        ...channelSourceClaim,
        value: isObject(channelSourceClaim?.value) ? channelSourceClaim.value : {},
      })
    : null;
  const channelImmutableId =
    (isStandaloneImmutableId(immutableSigningChannelId) ? immutableSigningChannelId : null) ||
    value(channelClaim0, 'immutable_id', 'immutable-id');
  const channelName = channelClaim0 && channelClaimName(value(channelClaim0, 'name', 'claim-name', 'claim_name'));
  // A stream's signing channel also updates the channel page in Redux.
  const channelUrl = isClaimId(channelClaim0?.claim_id)
    ? channelClaim0.permanent_url
    : nativeChannelUri(channelName, channelImmutableId) || hyperbeamImmutableUri(channelImmutableId);
  const channelClaim =
    channelClaim0 && channelImmutableId
      ? {
          ...(isNativeMessageId(channelImmutableId) ? {} : channelClaim0),
          claim_id: value(channelClaim0, 'claim_id', 'claim-id') || channelImmutableId,
          immutable_id: channelImmutableId,
          name: channelName,
          normalized_name: channelName?.toLowerCase(),
          type: 'claim',
          value_type: 'channel',
          canonical_url: channelUrl || channelClaim0.canonical_url,
          permanent_url: channelUrl || channelClaim0.permanent_url,
          short_url: channelUrl || channelClaim0.short_url,
          confirmations: toNumber(channelClaim0.confirmations, 1),
          meta: normalizeHyperbeamClaimMeta(channelClaim0.meta),
          value: compactParams({
            ...(isObject(channelClaim0.value) ? channelClaim0.value : {}),
            title: value(channelClaim0.value || {}, 'title') || channelName,
            description: value(channelClaim0.value || {}, 'description') || value(channelClaim0, 'description') || '',
            thumbnail: thumbnailObject(
              value(channelClaim0.value || {}, 'thumbnail') || value(channelClaim0, 'thumbnail'),
              '',
              undefined
            ),
            cover: thumbnailObject(
              value(channelClaim0.value || {}, 'cover') || value(channelClaim0, 'cover'),
              '',
              undefined
            ),
          }),
          hyperbeam: {
            ...(isObject(channelClaim0.hyperbeam) ? channelClaim0.hyperbeam : {}),
            immutable_id: channelImmutableId,
            'immutable-id': channelImmutableId,
          },
        }
      : channelClaim0;
  const claim = sdkClaimFromHyperbeam(payload) || payload;
  const existingValue = isObject(value(claim, 'value')) ? value(claim, 'value') : {};
  const payloadSource = isObject(value(payload, 'source')) ? value(payload, 'source') : {};
  const valueSource = isObject(value(existingValue, 'source')) ? value(existingValue, 'source') : {};
  const sourceClaimId =
    value(payload, 'claim_id', 'claim-id') ||
    value(claim, 'claim_id', 'claim-id') ||
    claimIdFromSignatureInput(value(payload, 'signature-input'));
  const device = value(payload, 'device');
  const isNativeChannelProfile = value(payload, 'type') === 'channel';
  const storeId = immutableId || value(payload, 'id') || sourceClaimId;
  if (!storeId) return null;
  const frontendClaimId = sourceClaimId || String(storeId);

  const rawName = value(payload, 'claim-name', 'claim_name', 'name') || value(claim, 'name');
  const name = isNativeChannelProfile
    ? channelClaimName(rawName || `store-${String(storeId).slice(0, 8)}`)
    : safeClaimName(rawName || `store-${String(storeId).slice(0, 8)}`);
  const title = value(existingValue, 'title') || value(payload, 'title') || rawName || name;
  const description = value(existingValue, 'description') || value(payload, 'description') || '';
  const sdHash =
    value(payload, 'sd_hash', 'sd-hash') ||
    value(payloadSource, 'sd_hash', 'sd-hash') ||
    value(valueSource, 'sd_hash', 'sd-hash');
  const payloadContentType = value(payload, 'content-type');
  const mediaType =
    value(payload, 'media_type', 'media-type') ||
    value(payloadSource, 'media_type', 'media-type') ||
    value(valueSource, 'media_type', 'media-type') ||
    (isMediaContentType(payloadContentType) ? payloadContentType : undefined) ||
    // A native upload message carries a field named `content-type`, which the
    // node shadows with the multipart/form-data response header whenever the
    // message has a list field; recover the real media type from the stored
    // file name in that case.
    mediaTypeFromFileName(value(payload, 'filename', 'file-name', 'file_name'));
  const streamingUrl = value(payload, 'streaming_url', 'streaming-url', 'download_url', 'download-url');
  const explicitMediaUrl = absoluteHyperbeamUrl(
    streamingUrl || value(payloadSource, 'url') || value(valueSource, 'url')
  );
  const directMediaUrl =
    isAoId(storeId) && isMediaContentType(mediaType) ? hyperbeamReadUrl(hyperbeamBaseUrl(), storeId) : '';
  const mediaUrl = explicitMediaUrl || directMediaUrl;
  const immutableCanonicalUrl = hyperbeamImmutableUri(storeId);
  const nativeChannelCanonicalUrl = isNativeChannelProfile ? nativeChannelUri(name, storeId) : undefined;
  const canonicalUrl =
    nativeChannelCanonicalUrl ||
    immutableCanonicalUrl ||
    value(claim, 'canonical_url', 'canonical-url') ||
    value(payload, 'canonical_url', 'canonical-url') ||
    claimUrl(name, storeId);
  const permanentUrl =
    nativeChannelCanonicalUrl ||
    immutableCanonicalUrl ||
    value(claim, 'permanent_url', 'permanent-url') ||
    value(payload, 'permanent_url', 'permanent-url') ||
    claimUrl(name, storeId);
  const valueType =
    value(claim, 'value_type', 'value-type') ||
    value(payload, 'value_type', 'value-type') ||
    (isNativeChannelProfile ? 'channel' : 'stream');
  const sourceName =
    value(payloadSource, 'name') ||
    value(valueSource, 'name') ||
    value(payload, 'filename') ||
    (mediaType === 'video/mp4' ? `${name}.mp4` : undefined);
  const signingChannel = channelClaim || undefined;

  return compactParams({
    ...(isNativeChannelProfile ? {} : claim),
    address: value(claim, 'address') || '',
    amount: value(claim, 'amount') || '0',
    claim_id: frontendClaimId,
    claim_op: value(claim, 'claim_op', 'claim-op') || 'create',
    claim_sequence: toNumber(value(claim, 'claim_sequence', 'claim-sequence'), 1),
    immutable_id: String(storeId),
    txid: isNativeMessageId(storeId) ? String(storeId) : undefined,
    nout: isNativeMessageId(storeId) ? 0 : undefined,
    name,
    normalized_name: name.toLowerCase(),
    type: 'claim',
    canonical_url: canonicalUrl,
    permanent_url: permanentUrl,
    short_url: value(claim, 'short_url', 'short-url') || permanentUrl,
    value_type: valueType,
    timestamp: toNumber(value(claim, 'timestamp') || value(payload, 'timestamp', 'release_time', 'release-time'), 0),
    height: toNumber(value(claim, 'height'), 0),
    confirmations: toNumber(value(claim, 'confirmations'), 1),
    meta: normalizeHyperbeamClaimMeta(value(claim, 'meta')),
    is_my_output: value(claim, 'is_my_output', 'is-my-output'),
    is_channel_signature_valid: signingChannel
      ? true
      : value(claim, 'is_channel_signature_valid', 'is-channel-signature-valid'),
    signing_channel: signingChannel || value(claim, 'signing_channel', 'signing-channel'),
    streaming_url: mediaUrl,
    download_url: mediaUrl,
    value: compactParams({
      ...existingValue,
      title,
      description,
      thumbnail: thumbnailObject(
        value(existingValue, 'thumbnail') || value(payload, 'thumbnail', 'thumbnail-url', 'thumbnail_url'),
        mediaUrl,
        mediaType
      ),
      cover: thumbnailObject(value(existingValue, 'cover') || value(payload, 'cover'), '', undefined),
      stream_type: value(existingValue, 'stream_type', 'stream-type') || streamTypeFromMediaType(mediaType),
      tags: value(existingValue, 'tags'),
      license: value(existingValue, 'license') || value(payload, 'license'),
      release_time:
        value(existingValue, 'release_time', 'release-time') || value(payload, 'release-time', 'release_time'),
      video: value(existingValue, 'video') || nativeMediaValue(payload, 'video'),
      audio: value(existingValue, 'audio') || nativeMediaValue(payload, 'audio'),
      source: compactParams({
        ...payloadSource,
        ...valueSource,
        sd_hash: sdHash,
        media_type: mediaType,
        name: sourceName,
        size: value(payloadSource, 'size') || value(valueSource, 'size') || value(payload, 'byte-size', 'source-size'),
        hash: value(payloadSource, 'hash') || value(valueSource, 'hash'),
        url: mediaUrl,
      }),
    }),
    hyperbeam: compactParams({
      ...(isObject(value(claim, 'hyperbeam')) ? value(claim, 'hyperbeam') : {}),
      immutable_id: String(storeId),
      'immutable-id': String(storeId),
      'source-claim-id': sourceClaimId,
      device,
      native_type: value(payload, 'type'),
    }),
  });
}

function paramValues(source: any, ...keys: string[]): Array<string> {
  const raw = value(source, ...keys);
  if (raw === undefined || raw === null || raw === '') return [];
  if (Array.isArray(raw)) return raw.flatMap((item) => paramValues({ item }, 'item'));
  return String(raw)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

// The broader immutable-ID pattern also accepts 64- and 96-digit LBRY hashes.
function isAoId(id: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(id);
}

function absoluteHyperbeamUrl(url: any): string {
  if (typeof url !== 'string' || !url) return '';
  if (/^https?:\/\//.test(url)) return url;
  const baseUrl = hyperbeamBaseUrl();
  if (baseUrl && /^\/[\w-]{43}$/.test(url)) return hyperbeamReadUrl(baseUrl, url.slice(1));
  return baseUrl && url.startsWith('/') ? `${baseUrl}${url}` : url;
}

function parseDeviceJson(text: string): any {
  if (!text) return {};

  try {
    return JSON.parse(text);
  } catch {
    return { body: text };
  }
}

function storePayload(result: any): any {
  const payload = responsePayload(result);
  if (!payload) return null;
  if (typeof payload === 'string') return { body: payload };

  const body = value(payload, 'body');
  if (typeof body === 'string') {
    try {
      const parsed = JSON.parse(body);
      return isObject(parsed) ? { ...payload, ...parsed } : payload;
    } catch {}
  }

  return payload;
}

function contentRestrictionClaim(uri: string, result: any, fallbackId?: string, forceChannel: boolean = false): any {
  const payload = storePayload(result) || {};
  const blockedSubject = value(payload, 'blocked-subject', 'blocked_subject') || {};
  const blockedValue = value(blockedSubject, 'value');
  const status = toNumber(value(payload, 'status'), 451);
  const trigger = String(value(payload, 'reason') || 'content-policy');
  const reason = String(value(payload, 'policy-reason', 'policy_reason') || trigger);
  const message =
    String(value(payload, 'body') || '') ||
    (status === 503
      ? "The viewer's location could not be determined for this content."
      : "Requested content is unavailable under this node's content policy.");
  let parsed: any = {};
  try {
    parsed = parseURI(uri);
  } catch {}
  const name = parsed.streamName || parsed.channelName || parsed.claimName || 'restricted';
  const isChannel = forceChannel || Boolean(parsed.channelName && !parsed.streamName);
  const claimId =
    fallbackId || (isClaimId(blockedValue) ? String(blockedValue) : claimIdFromUri(uri)) || `restricted-${name}`;

  return {
    claim_id: claimId,
    name,
    canonical_url: uri,
    permanent_url: uri,
    short_url: uri,
    value_type: isChannel ? 'channel' : 'stream',
    value: {
      title: isChannel ? 'Channel unavailable' : 'Content unavailable',
      description: '',
    },
    hyperbeam: {
      content_restriction: {
        id: String(blockedValue || ''),
        trigger,
        reason,
        message,
        status,
        policy_id: value(payload, 'policy-id', 'policy_id'),
      },
    },
  };
}

function safeClaimName(name: any): string {
  const cleaned = String(name || '')
    .replace(/^lbry:\/\//, '')
    .replace(/[ =&#:$@%?;/\\\n"<>%{}|^~[\]`]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  const limit = cleaned.codePointAt(79) > 0xffff ? 79 : 80;
  return cleaned.slice(0, limit) || 'store-object';
}

function channelClaimName(name: any): string {
  return `@${safeClaimName(name)}`;
}

function slugFromText(text: any): string | undefined {
  if (typeof text !== 'string' || !text.trim()) return undefined;
  return safeClaimName(text).toLowerCase();
}

function claimUrl(name: string, claimId: any): string {
  const suffix = typeof claimId === 'string' && isRouteClaimModifier(claimId) ? `#${claimId}` : '';
  return `lbry://${name}${suffix}`;
}

function isStandaloneImmutableId(id: any): boolean {
  return /^[0-9A-Za-z_-]{41,128}$/.test(String(id || ''));
}

function isClaimId(id: any): boolean {
  return /^[0-9a-f]{40}$/i.test(String(id || ''));
}

function claimIdFromSignatureInput(input: any): string | undefined {
  const match = String(input || '').match(/claim-id="([0-9a-f]{40})"/i);
  return match?.[1];
}

function immutableRouteIdFromUri(uri: string): string | null {
  // The /$/id/ web routes put the immutable token in name position
  // (lbry://immutable_<locator>); accept it before parseURI, which only
  // models an ID as a claim-id modifier.
  const nameToken = hyperbeamImmutableIdFromToken(
    String(uri)
      .replace(/^lbry:\/\//, '')
      .split('/')
      .pop() || ''
  );
  if (nameToken) return nameToken;

  let parsed;
  try {
    parsed = parseURI(uri);
  } catch {
    return null;
  }

  const modifier = parsed.channelName ? parsed.streamClaimId : parsed.streamClaimId || parsed.claimId;
  if (typeof modifier !== 'string') {
    const name = parsed.streamName || (parsed.channelName ? undefined : parsed.claimName);
    return isStandaloneImmutableId(name) ? String(name) : null;
  }
  return isStandaloneImmutableId(modifier) ? String(modifier) : null;
}

function isRouteClaimModifier(claimId: string) {
  return /^[0-9a-f]{1,40}$/i.test(claimId) || /^[0-9A-Za-z_-]{41,128}$/.test(claimId);
}

function isMediaContentType(contentType: any): boolean {
  return typeof contentType === 'string' && /^(video|audio|image)\//i.test(contentType);
}

const MEDIA_TYPE_BY_EXTENSION: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  aac: 'audio/aac',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};

function mediaTypeFromFileName(fileName: any): string | undefined {
  if (typeof fileName !== 'string') return undefined;
  const extension = fileName.split('.').pop();
  return extension ? MEDIA_TYPE_BY_EXTENSION[extension.toLowerCase()] : undefined;
}

function streamTypeFromMediaType(mediaType: any): string | undefined {
  if (typeof mediaType !== 'string') return undefined;
  if (mediaType.startsWith('video/')) return 'video';
  if (mediaType.startsWith('audio/')) return 'audio';
  if (mediaType.startsWith('image/')) return 'image';
}

function nativeMediaValue(payload: any, kind: 'video' | 'audio'): any {
  const duration = toNumber(value(payload, `${kind}-duration`), 0);
  if (!duration) return undefined;
  const width = toNumber(value(payload, `${kind}-width`), 0);
  return { duration, ...(width ? { width, height: toNumber(value(payload, `${kind}-height`), 0) } : {}) };
}

function thumbnailObject(thumbnail: any, mediaUrl: string, mediaType: any): any {
  const value =
    thumbnail || (mediaUrl && typeof mediaType === 'string' && mediaType.startsWith('image/') ? mediaUrl : null);
  if (typeof value === 'string') return { url: absoluteHyperbeamUrl(value) };
  return isObject(value) ? value : undefined;
}

function hyperbeamMediaUrl(locator: string): string {
  return legacyPlaybackUrl(hyperbeamBaseUrl(), locator);
}

function timeoutSignal(ms: number): AbortSignal | undefined {
  const timeout = typeof AbortSignal !== 'undefined' && (AbortSignal as any).timeout;
  return typeof timeout === 'function' ? timeout(ms) : undefined;
}
