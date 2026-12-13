import { HYPERBEAM_BASE_URL, ODYSEE_HYPERBEAM_NODE_API } from 'config';
import { SORT_BY } from 'constants/comment';
import { pushHyperbeamDebug } from 'util/hyperbeamDebug';
import { allowHyperbeamCompatibilityReads } from 'util/hyperbeamMode';
import { hyperbeamNodeOverride, resolveHyperbeamNodeBase } from 'util/hyperbeamNode';
import { resolveHyperbeamPayloadOutpoint } from 'util/hyperbeamOutpoint';
import { isServedFromManifest } from 'util/manifest-prefix';
import { hyperbeamClaimSearchRequest, type HyperbeamSearchRequest } from 'util/hyperbeamSearch';
import { isClaimNsfw, isHyperbeamUploadClaim } from 'util/claim';
import { rememberUploadVersion, serializeUploadWrite, uploadVersionHints } from 'util/nativeUploadWrites';
import { cachedNativeRead } from 'util/nativeReadCache';
import { readNativeWriteBack } from 'util/nativeReadback';
import {
  NATIVE_PROFILE_SCHEMA,
  normalizeProfileVersion,
  profileRevisionMessage,
  projectProfileVersion,
  type ProfileMetadata,
  type ProfileVersion,
} from 'util/nativeProfileRevisions';
import {
  collapseNativeUploadRevisions,
  isNextNativeUploadRevision,
  latestNativeUploadRevision,
  nativeUploadRevisionMessage,
  nativeUploadTipMetadata,
  normalizeNativeUploadRevision,
  uniqueNativeUploadVersions,
  type NativeUploadMetadata,
  type NativeUploadRevision,
} from 'util/nativeUploadRevisions';
import { buildURI, parseURI } from 'util/lbryURI';
import { hasLbryOutpointCommitment, lbryEvidenceCommitmentId, lbryOutpointCommitmentId } from 'util/lbryCommitment';
import {
  collapseNativeCommentRevisions,
  isNextNativeCommentRevision,
  nativeCommentBody,
} from 'util/nativeCommentRevisions';
import {
  isNativeMessageId,
  NATIVE_WRITE_PATH,
  nativeWriteId,
  nativeMessageVersionRef,
  verifiedNativeOwnerMatches,
  verifyNativeMessage,
  type VerifiedNativeMessage,
} from 'util/nativeMessageVerification';
import {
  NATIVE_REACTION_SCHEMA,
  NATIVE_REACTION_SIGNATURE_SCOPE,
  NATIVE_REACTION_TYPE,
  nativeReactionToggleRemoves,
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
  NATIVE_PREFERENCE_ALGORITHM,
  NATIVE_PREFERENCE_KEY_VERSION,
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
  NATIVE_SUBSCRIPTION_SCHEMA,
  NATIVE_SUBSCRIPTION_SIGNATURE_SCOPE,
  NATIVE_SUBSCRIPTION_TYPE,
  activeNativeSubscriptions,
  collapseNativeSubscriptionStates,
  isNextNativeSubscriptionRevision,
  nativeSubscriptionChannelRef,
  nativeSubscriptionNotificationsDisabled,
  nativeSubscriptionRef,
  normalizeNativeSubscription,
  type NativeSubscription,
  type NativeSubscriptionOperation,
} from 'util/nativeSubscriptions';
import { getHyperbeamAccount } from 'util/hyperbeamAccount';
import { sessionRejected } from 'util/hyperbeamSession';
import { normalizeContentRestrictionResponse } from 'util/hyperbeamContentRestriction';
import {
  hasNativeCommentControlAuthority,
  hasNativeCommentControlCommitterAuthority,
  latestNativeCommentControls,
  NATIVE_COMMENT_CONTROL_SCHEMA,
  NATIVE_COMMENT_CONTROL_SIGNATURE_SCOPE,
  NATIVE_COMMENT_CONTROL_TYPE,
  normalizeNativeCommentControl,
  projectNativeCommentControlState,
  type NativeCommentControl,
} from 'util/nativeCommentControls';
import { FF_MAX_CHARS_IN_COMMENT } from 'constants/form-field';
import { withRsaPrimes } from 'util/rsaJwk';
import { decryptWeavemailEnvelope, encryptWeavemailEnvelope, type WalletKeyfile } from 'util/weavemail';
import { createNativeNotificationInbox, type NotificationReceiptOperation } from 'util/nativeNotifications';

const HYPERBEAM_TIMEOUT_MS = 15000;
const HYPERBEAM_READ_CACHE_MS = 30 * 1000;
const NATIVE_COMMENT_QUERY_CACHE_MS = HYPERBEAM_READ_CACHE_MS;
const NATIVE_COMMENT_TARGET_OWNER_CACHE_MS = 30 * 1000;
const NATIVE_COMMENT_READ_CONCURRENCY = 4;
const QUERY_DEVICE = '~query@1.0';
const CACHE_DEVICE = '~cache@1.0';
const SEARCH_DEVICE = '~search@1.0';
const PREFERENCE_DEVICE = '~odysee-preference@1.0';
const SECRET_DEVICE = '~secret@1.0';
const SEARCH_MAX_LIMIT = 100;
const LEGACY_UNSET_RELEASE_TIME = 2_147_483_647;
const HYPERBEAM_AUTH_DEVICE_PROXY_BASE = '/$/api/hyperbeam-auth-device/v1';
const HYPERBEAM_PUBLIC_DEVICE_PROXY_BASE = '/$/api/hyperbeam-public-device/v1';
const HYPERBEAM_NATIVE_WRITE_PROXY_PATH = '/$/api/hyperbeam-native-message/v1/write';
const NATIVE_UPLOAD_SCHEMA = 'odysee-upload@1.0';
const storeReadCache = new Map<string, { expiresAt: number; promise: Promise<any | null> }>();
const nativeCommentQueryCache = new Map<string, { expiresAt: number; promise: Promise<Array<any>> }>();
const nativeCommentControlQueryCache = new Map<
  string,
  { expiresAt: number; promise: Promise<Array<NativeCommentControl>> }
>();
const nativeReactionQueryCache = new Map<string, { expiresAt: number; promise: Promise<Array<NativeReaction>> }>();
const recentNativeReactionWrites = new Map<string, Map<string, NativeReaction>>();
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
const nativeSubscriptionQueryCache = new Map<
  string,
  { expiresAt: number; promise: Promise<Array<NativeSubscription>> }
>();
const nativeCommentTargetOwnerCache = new Map<string, { expiresAt: number; promise: Promise<string | null> }>();
const activeAccountOwnerCache = new Map<string, { expiresAt: number; promise: Promise<string | null> }>();
const nativePreferenceOwnerCache = new Map<string, { expiresAt: number; promise: Promise<string | null> }>();
type HomepageContinuationState = {
  pages: Array<Array<Claim>>;
  queued: Array<Claim>;
  discovered: Set<string>;
  sourcePage: number;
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
  subscriptions: (profile) =>
    fetchNativeSubscriptionCollection({
      schema: NATIVE_SUBSCRIPTION_SCHEMA,
      type: NATIVE_SUBSCRIPTION_TYPE,
      'profile-id': profile,
    }),
  ownComments: (profile) =>
    fetchNativeCommentCollection({ schema: 'odysee-comment@1.0', type: 'comment', author: profile }),
  comments: async (target) => {
    const versions = await fetchNativeCommentVersions({
      schema: 'odysee-comment@1.0',
      type: 'comment',
      'claim-id': target,
    });
    const aliases = new Map<string, string>();
    for (const version of versions) {
      for (const alias of [
        version.comment_id,
        version.hyperbeam_message_id,
        version.version_ref,
        version.comment_ref,
      ]) {
        if (alias) aliases.set(alias, version.comment_id);
      }
    }
    const projected = await projectNativeCommentCollection(collapseNativeCommentRevisions(versions));
    return projected.items.map((comment) => ({
      ...comment,
      parent_id: aliases.get(comment.parent_id) || comment.parent_id,
      channel_url:
        comment.hyperbeam_profile_id && comment.channel_name
          ? buildURI(
              { channelName: comment.channel_name.replace(/^@/, ''), channelClaimId: comment.hyperbeam_profile_id },
              true
            )
          : undefined,
    }));
  },
  claim: resolveImmutableClaimById,
  channelUri: (id, name) => buildURI({ channelName: name.replace(/^@/, ''), channelClaimId: id }, true),
  seal: async (plaintext) => {
    const envelope = nativePreferenceEnvelope(await fetchPreferenceDeviceJson('seal', { plaintext }));
    if (!envelope) throw new Error('Notification encryption returned an invalid envelope.');
    return envelope;
  },
  open: async (envelope) => {
    const result = await fetchPreferenceDeviceJson('open', envelope);
    return String(value(result, 'plaintext', 'body') || '');
  },
  write: (message) => writeNativeMessage(message, 'notification receipt'),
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
  const immutableSigningChannelIds = isObject(params?.immutable_signing_channel_ids)
    ? params.immutable_signing_channel_ids
    : {};
  const immutableMediaMetadata = isObject(params?.immutable_media_metadata) ? params.immutable_media_metadata : {};

  // Every uri resolves through read-only store GETs against the node:
  // immutable-id routes (out_<txid>_<nout> / 43-char ids) read the message
  // store directly, channel uris read the channel evidence route, and the
  // rest read the claim evidence route with a claim-id fallback.
  const entries = await Promise.all(
    urls.map(
      async (uri): Promise<[string, any]> => [
        uri,
        await resolveStoreClaimForUri(uri, immutableSigningChannelIds[uri])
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

async function resolveStoreClaimForUri(uri: string, immutableSigningChannelId?: string): Promise<any | null> {
  const immutableId = immutableRouteIdFromUri(uri);
  const immutableClaim = await fetchHyperbeamImmutableResolve(uri, immutableSigningChannelId).catch(() => null);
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

  if (isChannelUri(uri)) return fetchStoreChannelClaimForUri(uri);

  // Native uploads own the local product namespace. Resolve them before a
  // historical claim with the same bare name so a newly published native
  // upload remains reachable by its name as well as its immutable route.
  const nativeUpload = await fetchUploadClaimByName(uri).catch(() => null);
  if (nativeUpload) return nativeUpload;

  const storeClaim = await fetchStoreClaimForUri(uri);
  if (storeClaim) return storeClaim;

  const claimId = claimIdFromUri(uri);
  const byId = claimId && isClaimId(claimId) ? await fetchStoreClaimById(claimId) : null;
  if (byId) return byId;

  return null;
}

// Bridge a bare `lbry://<name>` to a native upload: the upload's index record
// (`odysee-upload@1.0`) is the name -> record-id link, and the record-id
// resolves through the immutable-id route.
async function fetchUploadClaimByName(uri: string): Promise<any | null> {
  let name;
  try {
    const parsed = parseURI(uri);
    name = parsed.streamName || parsed.claimName;
  } catch {}
  if (!name) return null;

  const request = nativeQueryRequest({ schema: NATIVE_UPLOAD_SCHEMA, name });
  const recordIds = uniquePaths(queryPaths(await fetchPublicQueryJson(request)));
  const tips = (await fetchNativeUploadTips(recordIds)).filter((tip) => tip.state !== 'deleted');
  const claims = (await Promise.all(tips.map((tip) => resolveNativeUploadTip(tip)))).filter(Boolean);
  claims.sort((left, right) => {
    const timestampDelta = toNumber(right?.timestamp, 0) - toNumber(left?.timestamp, 0);
    return timestampDelta || String(right?.immutable_id || '').localeCompare(String(left?.immutable_id || ''));
  });
  return claims[0] || null;
}

async function fetchStoreClaimForUri(uri: string): Promise<any | null> {
  const result = await fetchCachedStoreJsonOrNull(storePath('odysee/claim', uri)).catch(() => null);
  if (isContentRestriction(result)) return contentRestrictionClaim(uri, result);
  return storeClaimEntry(result);
}

async function fetchStoreClaimById(claimId: string): Promise<any | null> {
  const result = await fetchCachedStoreJsonOrNull(storePath('odysee/claim-id', claimId)).catch(() => null);
  if (isContentRestriction(result)) return contentRestrictionClaim(`lbry://restricted#${claimId}`, result, claimId);
  return storeClaimEntry(result);
}

async function fetchStoreChannelClaimForUri(uri: string): Promise<any | null> {
  const claimId = claimIdFromChannelUri(uri);
  const result = await fetchCachedStoreJsonOrNull(storePath('odysee/channel', claimId || uri)).catch(() => null);
  if (isContentRestriction(result)) return contentRestrictionClaim(uri, result, claimId || undefined, true);
  return storeClaimFromHyperbeam(storePayload(result));
}

// A claim evidence message names its signing channel inside the raw
// claim-envelope; enrich the claim with the channel evidence message so the
// UI can render channel name/title/thumbnail without a device round-trip.
async function storeClaimEntry(result: any): Promise<any | null> {
  const payload = storePayload(result);
  if (!payload) return null;

  const decoded = decodeClaimMetadata(payload);
  const channelResult = decoded?.signedChannelId
    ? await fetchCachedStoreJsonOrNull(storePath('odysee/channel', decoded.signedChannelId)).catch(() => null)
    : null;
  return storeClaimFromHyperbeam(payload, storePayload(channelResult));
}

function isChannelUri(uri: string): boolean {
  try {
    const parsed = parseURI(uri);
    return Boolean(parsed.channelName && !parsed.streamName);
  } catch {
    return false;
  }
}

export async function fetchHyperbeamGet(params: any): Promise<any | null> {
  const uri = params?.uri || params?.url;
  const id = params?.id || params?.outpoint || params?.immutable_id || params?.immutableId;
  if (!uri && !id) return null;

  if (uri) {
    const immutablePayload = playbackPayloadFromUploadClaim(
      await fetchHyperbeamImmutableResolve(uri).catch(() => null)
    );
    if (immutablePayload) return immutablePayload;
  }

  const evidence = uri
    ? await fetchStoreStreamEvidenceForUri(uri)
    : await fetchStoreStreamEvidenceForOutpoint(String(id));
  const payload = playbackPayloadFromStoreStream(evidence);
  if (payload) return payload;

  // The stream evidence route can lag behind the claim route; fall back to
  // the resolved claim's outpoint/sd-hash media URL.
  const claim = uri ? await resolveStoreClaimForUri(uri).catch(() => null) : null;
  return playbackPayloadFromStoreStream(claim ? { ...claim, 'sd-hash': claim.value?.source?.sd_hash } : null);
}

export async function fetchStoreStreamEvidenceForUri(uri: string): Promise<any | null> {
  const result = await fetchCachedStoreJsonOrNull(storePath('odysee/stream', uri)).catch(() => null);
  return storePayload(result);
}

async function fetchStoreStreamEvidenceForOutpoint(outpoint: string): Promise<any | null> {
  if (!isOutpointId(outpoint)) return null;
  const result = await fetchCachedStoreJsonOrNull(storePath('odysee/stream-id', outpoint)).catch(() => null);
  return storePayload(result);
}

type HyperbeamChannel = {
  claim_id?: string;
  name?: string;
  permanent_url?: string;
  canonical_url?: string;
  short_url?: string;
  value?: {
    title?: string;
    description?: string;
    thumbnail?: { url?: string };
    cover?: { url?: string };
  };
  [key: string]: any;
};

type DecodedClaimMetadata = {
  signedChannelId?: string;
  value?: Record<string, any>;
};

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
  const message = nativeCommentMessage(params);
  if (params.dry_run) {
    return commentFromHyperbeam({
      ...message,
      'message-id': 'dry-run',
      'commitment-verification': 'not-written',
    });
  }
  const commentId = await writeNativeMessage(message, 'comment');
  clearNativeCommentCaches();
  const comment = await fetchNativeCommentVersionById(commentId);
  if (!comment) throw new Error('HyperBEAM native comment failed commitment verification');
  return comment;
}

// Sign only the explicit subject. Store the result, but never reuse a
// resolution for another cookie. For bytes, ask for the ID in the same
// sequence so the reply does not echo the file back to the browser.
export async function writeNativeMessage(message: Record<string, any> | Blob, label: string): Promise<string> {
  const baseUrl = hyperbeamBaseUrl();
  if (!baseUrl) throw new Error('HyperBEAM node is not configured');

  const bytes = message instanceof Blob;
  const body = bytes ? new FormData() : JSON.stringify({ payload: message });
  if (body instanceof FormData) body.append('payload', message as Blob, 'data');
  const response = await fetch(`${baseUrl}${NATIVE_WRITE_PATH}${bytes ? '/id&committers=all' : ''}`, {
    method: 'POST',
    credentials: hyperbeamFetchCredentials(baseUrl),
    headers: {
      accept: 'application/json',
      'accept-bundle': 'true',
      ...(!bytes && { 'content-type': 'application/json' }),
    },
    body,
    signal: bytes ? undefined : timeoutSignal(HYPERBEAM_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HyperBEAM native ${label} write failed with ${response.status}`);
  const signed = await response.json();
  if (!bytes) return nativeWriteId(signed);
  if (!/^[\w-]{43}$/.test(signed.body)) throw new Error(`HyperBEAM ${label} write did not return an ID`);
  return signed.body;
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
  const sealed = await fetchPreferenceDeviceJson('seal', {
    plaintext: nativePreferencePlaintext(preferences),
  });
  const envelope = nativePreferenceEnvelope(sealed);
  if (!envelope || envelope.owner !== owner) {
    throw new Error('HyperBEAM preference encryption returned an invalid owner or envelope');
  }

  const snapshotMessage = nativePreferenceSnapshotMessage(envelope, timestamp);
  const snapshotId = await writeNativePreferenceMessage(snapshotMessage, 'preference snapshot');
  nativePreferenceReferenceQueryCache.clear();
  const snapshot = await readNativeWriteBack(() => fetchNativePreferenceSnapshotById(snapshotId));
  if (!snapshot || snapshot.owner !== owner || snapshot.updated_at !== timestamp) {
    throw new Error('HyperBEAM preference snapshot failed commitment or ownership verification');
  }

  const referenceMessage = current
    ? nativePreferenceReferenceSetMessage(current.reference.reference_id, snapshotId, timestamp, owner)
    : nativePreferenceReferenceInitMessage(snapshotId, timestamp, owner);
  const referenceMessageId = await writeNativePreferenceMessage(referenceMessage, 'preference reference');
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

// Null means the node rejected the session (util/hyperbeamSession); every
// other failure propagates so callers can tell transient from final.
async function fetchNativePreferenceOwnerStrict(): Promise<string | null> {
  try {
    const result = await fetchPreferenceDeviceJson('owner', {});
    const owner = String(value(result, 'owner', 'body') || '');
    return isNativeMessageId(owner) ? owner : null;
  } catch (error) {
    if (sessionRejected(error)) return null;
    throw error;
  }
}

async function fetchNativePreferenceOwner(): Promise<string | null> {
  const accountId = getHyperbeamAccount()?.id || '';
  return cachedNativeQuery(nativePreferenceOwnerCache, accountId, async () => {
    const owner = await fetchNativePreferenceOwnerStrict();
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
  const candidates = await fetchNativePreferenceReferenceCollection({
    'reference-type': NATIVE_PREFERENCE_REFERENCE_TYPE,
    'preference-owner': owner,
    'reference-id': init.reference_id,
  });
  const reference = projectNativePreferenceReference(init, candidates);
  const snapshot = await fetchNativePreferenceSnapshotById(reference.reference_value);
  if (!snapshot || snapshot.owner !== owner || snapshot.encrypted_for !== owner) return null;

  const opened = await fetchPreferenceDeviceJson('open', {
    algorithm: snapshot.algorithm,
    'key-version': snapshot.key_version,
    owner: snapshot.encrypted_for,
    iv: snapshot.iv,
    ciphertext: snapshot.ciphertext,
    tag: snapshot.tag,
  });
  const plaintext = value(opened, 'plaintext', 'body');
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
    'message-id': verified.messageId,
    'hyperbeam-owner': verified.owner,
  });
}

async function fetchNativePreferenceSnapshotById(id: string): Promise<NativePreferenceSnapshot | null> {
  if (!isNativeMessageId(id)) return null;
  const normalizedId = id.replace(/^\/+/, '');
  const result = await fetchCachedImmutableJsonOrNull(normalizedId);
  const verified = await fetchVerifiedNativeMessage(normalizedId, storePayload(result));
  if (!verified) return null;
  return normalizeNativePreferenceSnapshot({
    ...verified.payload,
    'message-id': normalizedId,
    'hyperbeam-owner': verified.owner,
  });
}

function nativePreferenceEnvelope(result: any): NativePreferenceEnvelope | null {
  const envelope = {
    algorithm: String(value(result, 'algorithm') || ''),
    key_version: toNumber(value(result, 'key-version', 'key_version'), -1),
    owner: String(value(result, 'owner') || ''),
    iv: String(value(result, 'iv') || ''),
    ciphertext: String(value(result, 'ciphertext') || ''),
    tag: String(value(result, 'tag') || ''),
  };
  return envelope.algorithm === NATIVE_PREFERENCE_ALGORITHM &&
    envelope.key_version === NATIVE_PREFERENCE_KEY_VERSION &&
    isNativeMessageId(envelope.owner) &&
    envelope.iv &&
    envelope.ciphertext &&
    envelope.tag
    ? envelope
    : null;
}

async function writeNativePreferenceMessage(message: Record<string, any>, label: string): Promise<string> {
  if (typeof window === 'undefined' || isServedFromManifest()) return writeNativeMessage(message, label);
  const response = await fetch(HYPERBEAM_NATIVE_WRITE_PROXY_PATH, {
    method: 'POST',
    credentials: 'include',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ payload: message }),
    signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HyperBEAM native ${label} write failed with ${response.status}`);
  return nativeWriteId(await response.json());
}

export async function recoverHyperbeamAccountProfile(
  saved?: { name: string; id: string } | null
): Promise<{ name: string; id: string } | null> {
  const owner = await fetchNativePreferenceOwnerStrict();
  if (!owner) return null;
  // The saved profile proves itself by its own id; only an unknown or stale
  // profile falls back to discovering the cookie's channels through the index.
  if (saved && (await verifyHyperbeamAccountProfile(saved, owner))) return saved;

  const paths = await fetchHyperbeamQueryPaths({ type: 'channel' });
  const profiles = (
    await Promise.all(
      paths.map(async (id) => {
        const verified = await fetchVerifiedNativeMessage(id);
        const name = value(verified?.payload || {}, 'name');
        return verified?.owner === owner &&
          value(verified.payload, 'type') === 'channel' &&
          typeof name === 'string' &&
          name.trim()
          ? { id, name: name.trim() }
          : null;
      })
    )
  ).filter((profile): profile is { name: string; id: string } => Boolean(profile));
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
  if (!account || !isNativeMessageId(account.id) || !account.name) return false;
  const [verified, cookieOwner] = await Promise.all([
    fetchVerifiedNativeMessage(account.id),
    knownOwner || fetchNativePreferenceOwner(),
  ]);
  return Boolean(
    verified &&
    cookieOwner &&
    verified.owner === cookieOwner &&
    value(verified.payload, 'type') === 'channel' &&
    value(verified.payload, 'name') === account.name
  );
}

function profileWriteKey(id: string): string {
  return `hyperbeam-profile-versions:${hyperbeamBaseUrl()}:${id}`;
}

async function readProfileVersion(id: string): Promise<ProfileVersion | null> {
  const verified = await fetchVerifiedNativeMessage(id);
  return verified ? normalizeProfileVersion(verified.payload, id, verified.owner) : null;
}

async function profileRoot(id: string): Promise<{ claim: any; root: ProfileVersion }> {
  const evidence = await fetchVerifiedNativeMessage(id);
  if (!evidence || value(evidence.payload, 'type') !== 'channel') throw new Error('Profile root could not be verified');
  const claim = await resolveImmutableClaimById(id);
  if (!claim || claim.value_type !== 'channel' || !claim.hyperbeam?.owner)
    throw new Error('Profile could not be verified');
  return {
    claim,
    root: {
      id,
      profile_id: id,
      owner: claim.hyperbeam.owner,
      previous_version: '',
      revision: 0,
      title: claim.value.title || claim.name,
      description: claim.value.description || '',
      avatar_id: '',
      banner_id: '',
    },
  };
}

async function currentProfileVersion(root: ProfileVersion): Promise<ProfileVersion> {
  const paths = await fetchHyperbeamQueryPaths({ schema: NATIVE_PROFILE_SCHEMA, 'profile-id': root.profile_id });
  const candidates = await Promise.all(
    [...new Set([...paths, ...uploadVersionHints(profileWriteKey(root.id))])].map(readProfileVersion)
  );
  return projectProfileVersion(
    root,
    candidates.filter((entry): entry is ProfileVersion => Boolean(entry))
  );
}

function overlayProfile(claim: any, version: ProfileVersion): any {
  const image = (id: string) => (id ? { url: `${hyperbeamBaseUrl()}/${id}` } : undefined);
  return {
    ...claim,
    value: {
      ...claim.value,
      title: version.title,
      description: version.description,
      ...(version.revision > 0 ? { thumbnail: image(version.avatar_id), cover: image(version.banner_id) } : {}),
    },
    hyperbeam: {
      ...claim.hyperbeam,
      profile_id: version.profile_id,
      profile_version: version.id,
      profile_revision: version.revision,
      avatar_id: version.avatar_id,
      banner_id: version.banner_id,
    },
  };
}

// Friendly channel routes project metadata; direct immutable reads never advance.
export async function fetchHyperbeamProfile(id: string): Promise<any> {
  const { claim, root } = await profileRoot(id);
  return overlayProfile(claim, await currentProfileVersion(root));
}

export async function fetchHyperbeamProfileSave(
  id: string,
  previousId: string,
  metadata: ProfileMetadata
): Promise<any> {
  return serializeUploadWrite(profileWriteKey(id), async () => {
    const { claim, root } = await profileRoot(id);
    const owner = await activeHyperbeamAccountOwner();
    if (!owner || root.owner !== owner) throw new Error('Only the profile owner can edit this profile');
    const head = await currentProfileVersion(root);
    if (head.id !== previousId) throw new Error('This profile changed. Reload the editor before saving.');
    const messageId = await writeNativeMessage(profileRevisionMessage(head, metadata), 'profile revision');
    const written = await readProfileVersion(messageId);
    if (!written || projectProfileVersion(head, [written]).id !== messageId)
      throw new Error('Profile save could not be verified');
    rememberUploadVersion(profileWriteKey(id), messageId);
    const selected = await currentProfileVersion(root);
    if (
      selected.revision !== written.revision ||
      selected.title !== written.title ||
      selected.description !== written.description ||
      selected.avatar_id !== written.avatar_id ||
      selected.banner_id !== written.banner_id
    )
      throw new Error('Conflicting profile update. Reload before retrying.');
    return overlayProfile(claim, selected);
  });
}

async function exactProfileRevision(id: string): Promise<any | null> {
  const version = await readProfileVersion(id);
  if (!version) return null;
  const { claim, root } = await profileRoot(version.profile_id);
  const chain = [version];
  let ancestor = version;
  const seen = new Set([id]);
  while (ancestor.revision > 1) {
    if (seen.has(ancestor.previous_version)) return null;
    seen.add(ancestor.previous_version);
    const previous = await readProfileVersion(ancestor.previous_version);
    if (
      !previous ||
      previous.revision !== ancestor.revision - 1 ||
      previous.owner !== root.owner ||
      previous.profile_id !== root.id
    )
      return null;
    chain.push(previous);
    ancestor = previous;
  }
  if (projectProfileVersion(root, chain).id !== id) return null;
  const exact = overlayProfile(claim, version);
  return {
    ...exact,
    claim_id: id,
    immutable_id: id,
    is_my_output: false,
    canonical_url: immutableUri(id),
    permanent_url: immutableUri(id),
    short_url: immutableUri(id),
    hyperbeam: { ...exact.hyperbeam, immutable_id: id, profile_historical: true },
  };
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
    fetchNativeChannelClaimSearch({ page: 1, page_size: 100 }, [account.id]).catch(() => ({
      items: [],
      page: 1,
      page_size: 100,
      total_items: 0,
      total_pages: 0,
    })),
  ]);
  const items =
    claim?.value_type === 'channel'
      ? [
          {
            ...claim,
            is_my_output: true,
            meta: { ...claim.meta, claims_in_channel: uploads.total_items },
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

export async function fetchHyperbeamPlaylistById(messageId: string): Promise<Claim | null> {
  if (!isNativeMessageId(messageId)) return null;
  const reference = await fetchNativePlaylistReferenceById(messageId);
  if (reference) {
    const resolved = await fetchNativePlaylistForReference(reference);
    if (!resolved) return null;
    const viewerOwner = await activeHyperbeamAccountOwner();
    return nativePlaylistClaim(
      resolved.playlist,
      viewerOwner === resolved.reference.owner,
      resolved.reference.reference_id
    );
  }
  const playlist = await fetchNativePlaylistSnapshotById(messageId);
  if (!playlist) return null;
  const viewerOwner = await activeHyperbeamAccountOwner();
  return nativePlaylistClaim(playlist, viewerOwner === playlist.owner);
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
  const messageId = await writeNativeMessage(message, visibility === 'private' ? 'private playlist' : 'playlist');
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
  const referenceMessageId = await writeNativeMessage(referenceMessage, 'playlist reference');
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
    const init = await fetchNativePlaylistReferenceById(referenceId);
    if (!owner || !init)
      throw new Error('Could not verify playlist ownership. Check your connection and sign-in, then retry.');
    if (init.owner !== owner) throw new Error('Only the playlist owner can delete this playlist');
    nativePlaylistReferenceQueryCache.clear();
    const current = await fetchNativePlaylistForReference(init);
    if (!current) throw new Error('Playlist could not be verified. Nothing was deleted.');
    if (current.playlist.state === 'deleted') return nativePlaylistClaim(current.playlist, true, referenceId);
    const timestamp = Math.max(Date.now(), current.reference.timestamp + 1);
    const snapshotId = await writeNativeMessage(
      nativePlaylistDeletionMessage(current.reference, timestamp),
      'playlist deletion'
    );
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
    const deleted = evidence && playlistDeletionSnapshot(evidence.payload, snapshotId, evidence.owner, init, expected);
    if (!deleted) throw new Error('Playlist deletion snapshot could not be verified');
    const setId = await writeNativeMessage(set, 'playlist deletion reference');
    const verifiedSet = await fetchNativePlaylistReferenceMessageById(setId);
    if (!verifiedSet || !playlistDeletionSnapshot(evidence.payload, snapshotId, evidence.owner, init, verifiedSet)) {
      throw new Error('Playlist deletion reference could not be verified');
    }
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
    'message-id': verified.messageId,
    'hyperbeam-owner': verified.owner,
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
  const discovered = await fetchNativePlaylistReferenceCollection({
    'reference-type': NATIVE_PLAYLIST_REFERENCE_TYPE,
    'reference-id': init.reference_id,
  });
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
  const normalizedId = id.replace(/^\/+/, '');
  const result = await fetchCachedImmutableJsonOrNull(normalizedId);
  const verified = await fetchVerifiedNativeMessage(normalizedId, storePayload(result));
  if (!verified) return null;
  const playlist = normalizeNativePlaylist({
    ...verified.payload,
    'message-id': normalizedId,
    'hyperbeam-owner': verified.owner,
  });
  if (!playlist) return null;
  const profile = await verifiedNativePlaylistProfile(playlist);
  return profile ? { ...playlist, profile_name: profile.name } : null;
}

async function fetchNativePlaylistSnapshotById(id: string): Promise<NativePlaylist | null> {
  const publicPlaylist = await fetchNativePlaylistById(id);
  if (publicPlaylist) return { ...publicPlaylist, visibility: 'public' };
  return fetchNativePrivatePlaylistById(id);
}

async function fetchNativePrivatePlaylistById(id: string): Promise<NativePlaylist | null> {
  if (!isNativeMessageId(id)) return null;
  const normalizedId = id.replace(/^\/+/, '');
  const result = await fetchCachedImmutableJsonOrNull(normalizedId);
  const verified = await fetchVerifiedNativeMessage(normalizedId, storePayload(result));
  if (!verified) return null;
  const snapshot = normalizeNativePrivatePlaylistSnapshot({
    ...verified.payload,
    'message-id': normalizedId,
    'hyperbeam-owner': verified.owner,
  });
  if (!snapshot || snapshot.owner !== verified.owner) return null;
  const viewerOwner = await activeHyperbeamAccountOwner();
  if (!viewerOwner || viewerOwner !== snapshot.owner || snapshot.encrypted_for !== viewerOwner) return null;

  let plaintext;
  try {
    const keyfile = await ownerWalletKeyfile(viewerOwner);
    plaintext = await decryptWeavemailEnvelope(snapshot, keyfile, NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES);
  } catch {
    return null;
  }
  const playlist = parseNativePrivatePlaylistPlaintext(plaintext, snapshot);
  if (!playlist || playlist.owner !== viewerOwner) return null;
  const profile = await verifiedNativePlaylistProfile(playlist);
  return profile ? { ...playlist, profile_name: profile.name, visibility: 'private' } : null;
}

async function verifiedNativePlaylistProfile(playlist: NativePlaylist): Promise<{ name: string } | null> {
  const verified = await fetchVerifiedNativeMessage(playlist.profile_id);
  const name = value(verified?.payload || {}, 'name');
  if (
    !verified ||
    verified.owner !== playlist.owner ||
    value(verified.payload, 'type') !== 'channel' ||
    typeof name !== 'string' ||
    !name.trim() ||
    (playlist.profile_name && playlist.profile_name !== name)
  ) {
    return null;
  }
  return { name };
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
    (await ownerWalletKeyfile(owner)).n,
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
    'message-id': 'v'.repeat(43),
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

  const subscriptions = activeNativeSubscriptions(
    await fetchNativeSubscriptionCollection({
      schema: NATIVE_SUBSCRIPTION_SCHEMA,
      type: NATIVE_SUBSCRIPTION_TYPE,
      'profile-id': account.id,
    })
  ).filter((subscription) => subscription.owner === owner);
  return subscriptions.map(nativeSubscriptionForRedux);
}

export async function fetchHyperbeamSubscriptionUpdate(
  params: NativeSubscriptionWriteParams,
  unfollow = false
): Promise<Array<Subscription>> {
  const account = getHyperbeamAccount();
  const owner = await activeHyperbeamAccountOwner();
  if (!account || !owner) throw new Error('Create or log in to a HyperBEAM account before following channels');

  const target = nativeSubscriptionTarget(params);
  const subscriptionRef = nativeSubscriptionRef(owner, target.channelRef);
  const current = await fetchNativeSubscriptionHead(subscriptionRef);
  const notificationsDisabled = nativeSubscriptionNotificationsDisabled(params.notificationsDisabled);

  if (unfollow && (!current || current.state === 'removed')) return fetchHyperbeamSubscriptions();
  if (
    !unfollow &&
    current?.state === 'active' &&
    current.channel_uri === target.channelUri &&
    current.channel_name === target.channelName &&
    current.notifications_disabled === notificationsDisabled
  ) {
    return fetchHyperbeamSubscriptions();
  }

  const timestamp = Date.now();
  const operation: NativeSubscriptionOperation = unfollow
    ? 'unfollow'
    : current?.state === 'active'
      ? 'update'
      : 'follow';
  const message = nativeSubscriptionMessage({
    subscriptionRef,
    channelRef: target.channelRef,
    channelUri: target.channelUri,
    channelName: target.channelName,
    profileId: account.id,
    profileName: account.name,
    notificationsDisabled,
    state: unfollow ? 'removed' : 'active',
    operation,
    origin: current?.origin || 'native',
    importedAt: current?.imported_at,
    revision: current ? current.revision + 1 : 0,
    revisionOf: current ? subscriptionRef : undefined,
    previousVersion: current?.version_ref,
    versionRef: nativeMessageVersionRef(),
    createdAt: current?.created_at || timestamp,
    updatedAt: timestamp,
  });
  validateNativeSubscriptionWrite(message, owner);

  const messageId = await writeNativeMessage(message, `channel ${operation}`);
  nativeSubscriptionQueryCache.clear();
  const written = await fetchNativeSubscriptionById(messageId);
  const validWrite = current
    ? written &&
      isNextNativeSubscriptionRevision(
        current.revision_of ? await subscriptionRoot(current) : current,
        current,
        written
      )
    : written && !written.revision_of && written.subscription_ref === subscriptionRef;
  if (!written || !validWrite || written.owner !== owner) {
    throw new Error('HyperBEAM subscription update failed commitment or ownership verification');
  }

  return fetchHyperbeamSubscriptions();
}

async function subscriptionRoot(current: NativeSubscription): Promise<NativeSubscription> {
  const versions = await fetchNativeSubscriptionCollection({
    schema: NATIVE_SUBSCRIPTION_SCHEMA,
    type: NATIVE_SUBSCRIPTION_TYPE,
    'subscription-ref': current.subscription_ref,
  });
  const root = versions.find(
    (subscription) => subscription.subscription_ref === current.subscription_ref && !subscription.revision_of
  );
  if (!root) throw new Error('HyperBEAM subscription root is unavailable');
  return root;
}

async function fetchNativeSubscriptionHead(subscriptionRef: string): Promise<NativeSubscription | null> {
  const current = collapseNativeSubscriptionStates(
    await fetchNativeSubscriptionCollection({
      schema: NATIVE_SUBSCRIPTION_SCHEMA,
      type: NATIVE_SUBSCRIPTION_TYPE,
      'subscription-ref': subscriptionRef,
    })
  );
  return current.find((subscription) => subscription.subscription_ref === subscriptionRef) || null;
}

async function fetchNativeSubscriptionCollection(selectors: Record<string, any>): Promise<Array<NativeSubscription>> {
  const request = nativeQueryRequest(selectors);
  const key = stableJson(request);
  return cachedNativeQuery(nativeSubscriptionQueryCache, key, async () => {
    const paths = uniquePaths(queryPaths(await fetchPublicQueryJson(request)));
    const subscriptions = await resolveNativeSubscriptionPaths(paths);
    return subscriptions.filter((subscription) =>
      Object.entries(selectors).every(([selector, expected]) => {
        const fieldName = selector.replace(/-([a-z])/g, (_, character) => `_${character}`);
        return subscription[fieldName] === expected;
      })
    );
  });
}

async function resolveNativeSubscriptionPaths(paths: Array<string>): Promise<Array<NativeSubscription>> {
  const subscriptions: Array<NativeSubscription | null> = Array.from({ length: paths.length }, () => null);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(paths.length, NATIVE_COMMENT_READ_CONCURRENCY) }, async () => {
    while (cursor < paths.length) {
      const index = cursor++;
      subscriptions[index] = await fetchNativeSubscriptionById(paths[index]);
    }
  });
  await Promise.all(workers);
  return subscriptions.filter((subscription): subscription is NativeSubscription => Boolean(subscription));
}

async function fetchNativeSubscriptionById(id: string): Promise<NativeSubscription | null> {
  if (!isNativeMessageId(id)) return null;
  const normalizedId = id.replace(/^\/+/, '');
  const result = await fetchCachedImmutableJsonOrNull(normalizedId);
  const verified = await fetchVerifiedNativeMessage(normalizedId, storePayload(result));
  if (!verified) return null;
  const subscription = normalizeNativeSubscription({
    ...verified.payload,
    'message-id': normalizedId,
    'hyperbeam-owner': verified.owner,
  });
  if (!subscription) return null;
  const profile = await verifiedNativeSubscriptionProfile(subscription);
  return profile ? { ...subscription, profile_name: profile.name } : null;
}

async function verifiedNativeSubscriptionProfile(subscription: NativeSubscription): Promise<{ name: string } | null> {
  const verified = await fetchVerifiedNativeMessage(subscription.profile_id);
  const name = value(verified?.payload || {}, 'name');
  if (
    !verified ||
    verified.owner !== subscription.owner ||
    value(verified.payload, 'type') !== 'channel' ||
    typeof name !== 'string' ||
    !name.trim() ||
    (subscription.profile_name && subscription.profile_name !== name)
  ) {
    return null;
  }
  return { name };
}

function nativeSubscriptionTarget(params: NativeSubscriptionWriteParams): {
  channelRef: string;
  channelUri: string;
  channelName: string;
} {
  const channelUri = String(params.uri || '').trim();
  const channelName = String(params.channelName || '').trim();
  let channelClaimId;
  try {
    ({ channelClaimId } = parseURI(channelUri));
  } catch {}
  if (!channelClaimId) throw new Error('Following requires a permanent channel URI with a full channel ID');
  return {
    channelRef: nativeSubscriptionChannelRef(channelClaimId),
    channelUri,
    channelName,
  };
}

function nativeSubscriptionMessage(params: {
  subscriptionRef: string;
  channelRef: string;
  channelUri: string;
  channelName: string;
  profileId: string;
  profileName: string;
  notificationsDisabled: boolean;
  state: 'active' | 'removed';
  operation: NativeSubscriptionOperation;
  origin: 'native' | 'legacy-import';
  importedAt?: number;
  revision: number;
  revisionOf?: string;
  previousVersion?: string;
  versionRef: string;
  createdAt: number;
  updatedAt: number;
}): Record<string, any> {
  return compactParams({
    schema: NATIVE_SUBSCRIPTION_SCHEMA,
    type: NATIVE_SUBSCRIPTION_TYPE,
    'subscription-ref': params.subscriptionRef,
    'channel-ref': params.channelRef,
    'channel-uri': params.channelUri,
    'channel-name': params.channelName,
    'profile-id': params.profileId,
    'profile-name': params.profileName,
    'notifications-disabled': params.notificationsDisabled,
    state: params.state,
    operation: params.operation,
    'source-system': params.origin,
    'imported-at': params.importedAt,
    revision: params.revision,
    'version-ref': params.versionRef,
    'revision-of': params.revisionOf,
    'previous-version': params.previousVersion,
    'created-at': params.createdAt,
    'updated-at': params.updatedAt,
    'signature-scope': NATIVE_SUBSCRIPTION_SIGNATURE_SCOPE,
  });
}

function validateNativeSubscriptionWrite(message: Record<string, any>, owner: string) {
  const candidate = normalizeNativeSubscription({
    ...message,
    'message-id': 's'.repeat(43),
    'hyperbeam-owner': owner,
  });
  if (!candidate) throw new Error('Native subscription fields are invalid or exceed their limits');
}

function nativeSubscriptionForRedux(subscription: NativeSubscription): Subscription {
  return {
    uri: subscription.channel_uri,
    channelName: subscription.channel_name,
    notificationsDisabled: subscription.notifications_disabled,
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
  const [collections, viewerOwner] = await Promise.all([
    Promise.all(validTargets.map((target) => fetchNativeReactionCollection(target, subject))),
    activeHyperbeamAccountOwner(),
  ]);
  const projected = projectNativeReactions(collections.flat(), viewerOwner);
  return reactionListResponse(validTargets, projected.my_reactions, projected.others_reactions);
}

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

  const [owner, existing] = await Promise.all([
    activeHyperbeamAccountOwner(),
    fetchNativeReactionCollection(params.target, params.subject),
  ]);
  if (!owner) throw new Error('Sign up or log in with the HyperBEAM account before reacting');

  const current = projectNativeReactions(existing, owner).current.find((reaction) => reaction.owner === owner);
  const shouldRemove = Boolean(
    params.remove || (params.toggle && nativeReactionToggleRemoves(current, params.reaction))
  );
  if (shouldRemove && (!current || current.state !== 'active' || current.reaction !== params.reaction)) {
    return { success: true, ...(await nativeReactionList([params.target], params.subject)) };
  }

  const profile = getHyperbeamAccount();
  const eventTimestamp = Date.now();
  const operation = shouldRemove ? 'remove' : 'set';
  const message = compactParams({
    schema: NATIVE_REACTION_SCHEMA,
    type: NATIVE_REACTION_TYPE,
    'reaction-ref': current?.reaction_ref || nativeMessageVersionRef(),
    target: params.target,
    subject: params.subject,
    reaction: params.reaction,
    state: shouldRemove ? 'removed' : 'active',
    operation,
    revision: current ? current.revision + 1 : 0,
    'version-ref': nativeMessageVersionRef(),
    'revision-of': current ? current.reaction_ref : undefined,
    'previous-version': current?.version_ref,
    'event-timestamp': eventTimestamp,
    author: profile?.id,
    'profile-id': profile?.id,
    'profile-name': profile?.name,
    'signature-scope': NATIVE_REACTION_SIGNATURE_SCOPE,
  });
  const messageId = await writeNativeMessage(message, `${params.subject} reaction`);
  nativeReactionQueryCache.clear();
  const written = await fetchNativeReactionById(messageId);
  if (!written || written.owner !== owner) {
    throw new Error('HyperBEAM native reaction failed commitment or ownership verification');
  }
  rememberNativeReactionWrite(written);

  // The committed message is already exact-read and verified above. Project
  // it immediately instead of requiring the match index to expose it in the
  // same event-loop turn. Query remains discovery only, never authority.
  const projected = projectNativeReactions(mergeNativeReactionEvents(existing, [written]), owner);

  return {
    success: true,
    'message-id': messageId,
    ...reactionListResponse([params.target], projected.my_reactions, projected.others_reactions),
  };
}

async function fetchNativeReactionCollection(
  target: string,
  subject: NativeReactionSubject
): Promise<Array<NativeReaction>> {
  const selectors = {
    schema: NATIVE_REACTION_SCHEMA,
    type: NATIVE_REACTION_TYPE,
    target,
    subject,
  };
  const request = nativeQueryRequest(selectors);
  const key = stableJson(request);
  const discovered = await cachedNativeQuery(nativeReactionQueryCache, key, async () => {
    const paths = uniquePaths(queryPaths(await fetchPublicQueryJson(request)));
    const reactions = await resolveNativeReactionPaths(paths);
    return reactions.filter(
      (reaction) =>
        reaction.schema === selectors.schema &&
        reaction.type === selectors.type &&
        reaction.target === target &&
        reaction.subject === subject
    );
  });
  return mergeNativeReactionEvents(discovered, recentNativeReactionWritesFor(target, subject));
}

function nativeReactionCollectionKey(target: string, subject: NativeReactionSubject): string {
  return `${subject}\u0000${target}`;
}

function recentNativeReactionWritesFor(target: string, subject: NativeReactionSubject): Array<NativeReaction> {
  return Array.from(recentNativeReactionWrites.get(nativeReactionCollectionKey(target, subject))?.values() || []);
}

function rememberNativeReactionWrite(reaction: NativeReaction): void {
  const key = nativeReactionCollectionKey(reaction.target, reaction.subject);
  const recent = recentNativeReactionWrites.get(key) || new Map<string, NativeReaction>();
  recent.set(reaction.message_id, reaction);
  while (recent.size > 100) recent.delete(recent.keys().next().value);
  recentNativeReactionWrites.set(key, recent);
}

function mergeNativeReactionEvents(
  discovered: Array<NativeReaction>,
  recent: Array<NativeReaction>
): Array<NativeReaction> {
  const byId = new Map<string, NativeReaction>();
  [...discovered, ...recent].forEach((reaction) => byId.set(reaction.message_id, reaction));
  return Array.from(byId.values());
}

async function resolveNativeReactionPaths(paths: Array<string>): Promise<Array<NativeReaction>> {
  const reactions: Array<NativeReaction | null> = Array.from({ length: paths.length }, () => null);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(paths.length, NATIVE_COMMENT_READ_CONCURRENCY) }, async () => {
    while (cursor < paths.length) {
      const index = cursor++;
      reactions[index] = await fetchNativeReactionById(paths[index]);
    }
  });
  await Promise.all(workers);
  return reactions.filter((reaction): reaction is NativeReaction => Boolean(reaction));
}

async function fetchNativeReactionById(id: string): Promise<NativeReaction | null> {
  if (!isNativeMessageId(id)) return null;
  const normalizedId = id.replace(/^\/+/, '');
  const result = await fetchCachedImmutableJsonOrNull(normalizedId);
  const verified = await fetchVerifiedNativeMessage(normalizedId, storePayload(result));
  if (!verified) return null;
  return normalizeNativeReaction({
    ...verified.payload,
    'message-id': normalizedId,
    'hyperbeam-owner': verified.owner,
  });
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
  let visibleComments = projected.items.filter((comment) => !comment.removed && !comment.hidden && !comment.blocked);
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
      replies: Math.max(toNumber(comment.replies, 0), childCounts.get(String(comment.comment_id)) || 0),
    }));

  return {
    items,
    totalItems: params.claim_id && !params.parent_id && !params.author_claim_id ? visibleComments.length : items.length,
    totalFilteredItems: items.length,
    hasHiddenComments: projected.hasHiddenComments,
  };
}

async function fetchNativeCommentCollection(selectors: Record<string, any>): Promise<Array<any>> {
  const versions = await fetchNativeCommentVersions(selectors);
  const collapsed = collapseNativeCommentRevisions(versions);
  // A reply may name its parent by any id the parent is known under (the
  // client comment-ref or a version's message id); canonicalize parent_id to
  // the parent's comment_id so grouping, reply counts, and totals agree.
  const canonicalByAlias = new Map<string, string>();
  for (const version of versions) {
    const canonical = version?.comment_id;
    if (!canonical) continue;
    for (const alias of [version.comment_id, version.comment_ref, version.hyperbeam_message_id, version.version_ref]) {
      if (alias) canonicalByAlias.set(String(alias), String(canonical));
    }
  }
  return collapsed.map((comment) => {
    const parent = comment?.parent_id ? canonicalByAlias.get(String(comment.parent_id)) : undefined;
    return parent && parent !== String(comment.parent_id) ? { ...comment, parent_id: parent } : comment;
  });
}

async function fetchNativeCommentVersions(selectors: Record<string, any>): Promise<Array<any>> {
  const request = nativeQueryRequest(selectors);
  const key = stableJson(request);
  return cachedNativeQuery(nativeCommentQueryCache, key, async () => {
    const paths = uniquePaths(queryPaths(await fetchPublicQueryJson(request)));
    const comments = await resolveNativeCommentPaths(paths);
    return comments.filter((comment) => nativeCommentMatchesSelectors(comment, selectors));
  });
}

async function resolveNativeCommentPaths(paths: Array<string>): Promise<Array<any>> {
  const comments = Array.from({ length: paths.length });
  let cursor = 0;
  const workers = Array.from({ length: Math.min(paths.length, NATIVE_COMMENT_READ_CONCURRENCY) }, async () => {
    while (cursor < paths.length) {
      const index = cursor++;
      comments[index] = await fetchNativeCommentVersionById(paths[index]);
    }
  });
  await Promise.all(workers);
  return comments.filter(Boolean);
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
  const isHidden = Boolean(comment?.removed || comment?.hidden || comment?.blocked);
  if (params.hidden) return isHidden;
  if (params.visible === false) return isHidden;
  return !isHidden;
}

function nativeCommentMatchesSelectors(comment: any, selectors: Record<string, any>): boolean {
  const fields: Record<string, any> = {
    schema: comment?.schema,
    type: comment?.type,
    'comment-ref': comment?.comment_ref,
    'claim-id': comment?.claim_id,
    state: comment?.state,
    author: comment?.hyperbeam_profile_id || comment?.channel_id,
    parent: comment?.parent_id || 'root',
    'revision-of': comment?.revision_of,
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
      schema: 'odysee-comment@1.0',
      type: 'comment',
      'claim-id': params.claim_id,
    };
  }

  if (params.author_claim_id) {
    return {
      schema: 'odysee-comment@1.0',
      type: 'comment',
      author: params.author_claim_id,
    };
  }

  return null;
}

function nativeCommentMessage(params: CommentCreateParams): Record<string, any> {
  const comment = nativeCommentText(params.comment || params.body);
  const target = String(params.target || params.claim_id || '');
  if (!target) throw new Error('Native comment target is required');
  const profile = getHyperbeamAccount();
  if (!profile || !isNativeMessageId(profile.id) || !profile.name.trim()) {
    throw new Error('A valid HyperBEAM account is required to comment');
  }

  return compactParams({
    schema: 'odysee-comment@1.0',
    type: 'comment',
    'comment-ref': nativeMessageVersionRef(),
    target,
    parent: params.parent_id || target,
    state: 'active',
    author: profile?.id,
    body: comment,
    'claim-id': target,
    'parent-id': params.parent_id,
    'profile-id': profile?.id,
    'profile-name': profile?.name,
    'version-ref': nativeMessageVersionRef(),
    timestamp: Math.floor(Date.now() / 1000),
    'support-amount': params.amount || params.support_amount,
    'support-tx-id': params.support_tx_id,
    sticker: params.sticker,
    'mentioned-channels': params.mentioned_channels,
    'is-protected': params.is_protected,
    replies: 0,
    'is-pinned': false,
  });
}

function nativeCommentRevisionMessage(
  root: any,
  current: any,
  params: CommentEditParams,
  operation: 'edit' | 'delete' = 'edit'
): Record<string, any> {
  const comment = operation === 'delete' ? '' : nativeCommentText(params.comment || params.body);
  const updatedAt = Math.floor(Date.now() / 1000);
  return compactParams({
    schema: 'odysee-comment@1.0',
    type: 'comment',
    'comment-ref': root.comment_ref || root.comment_id,
    target: root.claim_id,
    parent: root.parent_id || root.claim_id,
    state: operation === 'delete' ? 'deleted' : 'active',
    author: root.hyperbeam_profile_id,
    body: comment,
    'claim-id': root.claim_id,
    'parent-id': root.parent_id,
    'profile-id': root.hyperbeam_profile_id,
    'profile-name': root.channel_name,
    timestamp: root.timestamp,
    'updated-at': updatedAt,
    'revision-of': root.comment_id,
    'previous-version': current.version_ref || current.hyperbeam_message_id || current.comment_id,
    'version-ref': nativeMessageVersionRef(),
    revision: toNumber(current.revision, 0) + 1,
    'revision-timestamp': Date.now(),
    operation,
    'support-amount': root.support_amount,
    'support-tx-id': root.support_tx_id,
    sticker: root.sticker,
    'mentioned-channels': root.mentioned_channels,
    'is-protected': root.is_protected,
    replies: root.replies,
    'is-pinned': root.is_pinned,
  });
}

function nativeCommentText(raw: any): string {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('Native comment text is required');
  if (raw.length > FF_MAX_CHARS_IN_COMMENT) {
    throw new Error(`Native comments cannot exceed ${FF_MAX_CHARS_IN_COMMENT} characters`);
  }
  return raw;
}

async function fetchNativeCommentById(id: string): Promise<any | null> {
  const comment = await fetchNativeCommentByIdRaw(id);
  if (!comment) return null;
  const chain = [comment];
  const seen = new Set([comment.comment_id]);
  let parent = comment.parent_id;
  while (parent) {
    if (seen.has(parent)) return null;
    seen.add(parent);
    const ancestor = await fetchNativeCommentByIdRaw(parent);
    if (!ancestor || ancestor.claim_id !== comment.claim_id) return null;
    chain.push(ancestor);
    parent = ancestor.parent_id;
  }
  const projected = await projectNativeCommentCollection(chain);
  return projected.items.some((item) => item.removed || item.hidden || item.blocked) ? null : projected.items[0];
}

async function fetchNativeCommentByIdRaw(id: string): Promise<any | null> {
  let direct = await fetchNativeCommentVersionById(id);
  if (!direct) {
    const byReference = await fetchNativeCommentCollection({
      schema: 'odysee-comment@1.0',
      type: 'comment',
      'comment-ref': id,
    });
    direct = byReference.find((comment) => comment.comment_id === id) || null;
  }
  if (!direct) return null;

  const rootId = direct.revision_of || direct.comment_id;
  const comments = await fetchNativeCommentCollection({
    schema: 'odysee-comment@1.0',
    type: 'comment',
    'claim-id': direct.claim_id,
  });
  return comments.find((comment) => comment.comment_id === rootId) || direct;
}

async function fetchNativeCommentRoot(rootId: string): Promise<any | null> {
  const direct = await fetchNativeCommentVersionById(rootId);
  if (direct && !direct.revision_of) return direct;

  const versions = await fetchNativeCommentVersions({
    schema: 'odysee-comment@1.0',
    type: 'comment',
    'comment-ref': rootId,
  });
  return versions.find((comment) => comment.comment_id === rootId && !comment.revision_of) || null;
}

async function fetchNativeCommentVersionById(id: string): Promise<any | null> {
  if (!isNativeMessageId(id)) return null;
  const normalizedId = id.replace(/^\/+/, '');
  const result = await fetchCachedImmutableJsonOrNull(normalizedId);
  const verified = await fetchVerifiedNativeMessage(normalizedId, storePayload(result));
  const payload = verified?.payload;
  if (!payload || !verified) return null;
  const profile = await verifiedNativeCommentProfile(payload, verified.owner);
  const message = {
    ...payload,
    'message-id': normalizedId,
    'comment-id': value(payload, 'comment-id', 'comment_id') || normalizedId,
    'verified-profile-id': profile?.id,
    'verified-profile-name': profile?.name,
  };
  if (!isNativeComment(message)) return null;
  const comment = commentFromHyperbeam(message);
  const activeOwner = await activeHyperbeamAccountOwner();
  return {
    ...comment,
    hyperbeam_owner: verified.owner,
    hyperbeam_committers: verified.committers,
    hyperbeam_commitment_verification: 'verified',
    is_my_comment: Boolean(activeOwner && activeOwner === verified.owner),
  };
}

async function verifiedNativeCommentProfile(payload: any, owner: string): Promise<{ id: string; name: string } | null> {
  const profileId = value(payload, 'profile-id', 'profile_id', 'author');
  const profileName = value(payload, 'profile-name', 'profile_name');
  if (!isNativeMessageId(profileId) || typeof profileName !== 'string' || !profileName.trim()) return null;

  const verified = await fetchVerifiedNativeMessage(String(profileId));
  const storedName = value(verified?.payload || {}, 'name');
  if (
    !verified ||
    verified.owner !== owner ||
    value(verified.payload, 'type') !== 'channel' ||
    typeof storedName !== 'string' ||
    storedName !== profileName
  ) {
    return null;
  }
  return { id: String(profileId), name: storedName };
}

async function activeHyperbeamAccountOwner(): Promise<string | null> {
  const account = getHyperbeamAccount();
  if (!account || !isNativeMessageId(account.id)) return null;
  if (!activeAccountOwnerCache.has(account.id)) activeAccountOwnerCache.clear();
  return cachedNativeQuery(activeAccountOwnerCache, account.id, () =>
    Promise.all([verifyHyperbeamAccountProfile(account), fetchNativePreferenceOwner()]).then(
      ([verified, cookieOwner]) => (verified ? cookieOwner : null)
    )
  );
}

type NativeCommentControlState = {
  owner: string | null;
  controls: Map<string, NativeCommentControl>;
};

async function projectNativeCommentCollection(
  comments: Array<any>
): Promise<{ items: Array<any>; hasHiddenComments: boolean }> {
  const groups = new Map<string, Array<any>>();
  comments.forEach((comment) => {
    const target = String(comment?.claim_id || '');
    if (!target) return;
    const group = groups.get(target) || [];
    group.push(comment);
    groups.set(target, group);
  });

  const states = new Map<string, NativeCommentControlState>();
  await Promise.all(
    Array.from(groups.entries()).map(async ([target, targetComments]) => {
      states.set(target, await fetchNativeCommentControlState(target, targetComments));
    })
  );

  let hasHiddenComments = false;
  const items = comments.map((comment) => {
    const state = states.get(String(comment?.claim_id || ''));
    const controls = state?.controls || new Map<string, NativeCommentControl>();
    const projection = projectNativeCommentControlState(comment, state?.owner || null, controls);
    const deleted = comment.state === 'deleted' || comment.operation === 'delete';
    if (deleted || projection.removed || projection.hidden || projection.blocked) hasHiddenComments = true;
    return {
      ...comment,
      ...projection,
      removed: deleted || projection.removed,
      native_owner_id: state?.owner || undefined,
    };
  });

  return { items, hasHiddenComments };
}

async function fetchNativeCommentControlState(
  target: string,
  comments: Array<any>
): Promise<NativeCommentControlState> {
  const owner = await nativeCommentTargetOwner(target);
  if (!owner) return { owner, controls: new Map() };

  const authors = new Set(comments.map((comment) => String(comment?.channel_id || '')).filter(Boolean));
  const controls = (
    await fetchNativeCommentControls({
      schema: NATIVE_COMMENT_CONTROL_SCHEMA,
      type: NATIVE_COMMENT_CONTROL_TYPE,
      owner,
    })
  ).filter(
    (control) =>
      control.target === target ||
      (control.control === 'block' &&
        control.target === owner &&
        Boolean(control.subject && authors.has(control.subject)))
  );
  const byId = new Map<string, NativeCommentControl>();
  controls.forEach((control) => {
    if (control.hyperbeam_message_id) byId.set(control.hyperbeam_message_id, control);
  });
  const authorized = (
    await Promise.all(
      Array.from(byId.values()).map(async (control) =>
        (await authorizeNativeCommentControl(control, target, owner, comments)) ? control : null
      )
    )
  ).filter(Boolean);
  return { owner, controls: latestNativeCommentControls(authorized) };
}

async function fetchNativeCommentControls(selectors: Record<string, any>): Promise<Array<NativeCommentControl>> {
  const request = nativeQueryRequest(selectors);
  const key = stableJson(request);
  return cachedNativeQuery(nativeCommentControlQueryCache, key, async () => {
    const paths = uniquePaths(queryPaths(await fetchPublicQueryJson(request)));
    const controls = await resolveNativeCommentControlPaths(paths);
    return controls.filter((control) => nativeCommentControlMatchesSelectors(control, selectors));
  });
}

function nativeCommentControlMatchesSelectors(control: NativeCommentControl, selectors: Record<string, any>): boolean {
  return Object.entries(selectors).every(([key, expected]) => {
    const field = key === 'target-id' ? 'target' : key.replace(/-([a-z])/g, (_, char) => `_${char}`);
    return control[field] === expected;
  });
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

async function resolveNativeCommentControlPaths(paths: Array<string>): Promise<Array<NativeCommentControl>> {
  const controls = Array.from({ length: paths.length });
  let cursor = 0;
  const workers = Array.from({ length: Math.min(paths.length, NATIVE_COMMENT_READ_CONCURRENCY) }, async () => {
    while (cursor < paths.length) {
      const index = cursor++;
      controls[index] = await fetchNativeCommentControlById(paths[index]);
    }
  });
  await Promise.all(workers);
  return controls.filter(Boolean);
}

async function fetchNativeCommentControlById(id: string): Promise<NativeCommentControl | null> {
  if (!isNativeMessageId(id)) return null;
  const normalizedId = id.replace(/^\/+/, '');
  const result = await fetchCachedImmutableJsonOrNull(normalizedId);
  const verified = await fetchVerifiedNativeMessage(normalizedId, storePayload(result));
  if (!verified) return null;
  const control = normalizeNativeCommentControl({
    ...verified.payload,
    'message-id': normalizedId,
    hyperbeam_owner: verified.owner,
    hyperbeam_committers: verified.committers,
    hyperbeam_commitment_verification: 'verified',
  });
  if (!isNativeCommentControl(control)) return null;
  return control;
}

function isNativeCommentControl(control: NativeCommentControl): boolean {
  return Boolean(
    control.schema === NATIVE_COMMENT_CONTROL_SCHEMA &&
    control.type === NATIVE_COMMENT_CONTROL_TYPE &&
    control.signature_scope === NATIVE_COMMENT_CONTROL_SIGNATURE_SCOPE &&
    control.control &&
    control.action &&
    control.target &&
    control.owner &&
    control.actor &&
    control.actor_name &&
    control.event_timestamp &&
    control.hyperbeam_message_id &&
    control.hyperbeam_owner &&
    control.hyperbeam_commitment_verification === 'verified'
  );
}

async function authorizeNativeCommentControl(
  control: NativeCommentControl,
  target: string,
  owner: string | null,
  comments: Array<any>
): Promise<boolean> {
  const comment = comments.find((item) => String(item?.comment_id || '') === String(control.comment_id || ''));
  return (
    hasNativeCommentControlAuthority(control, { target, owner, comment }) &&
    hasNativeCommentControlCommitterAuthority(control, { targetOwner: owner, comment })
  );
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

function nativeCommentControlMessage(params: {
  control: string;
  action: string;
  authority: string;
  target: string;
  owner: string;
  actor: string;
  actorName: string;
  sourceSystem?: string;
  commentId?: string;
  subject?: string;
  subjectName?: string;
  expiresAt?: number;
}): Record<string, any> {
  return compactParams({
    schema: NATIVE_COMMENT_CONTROL_SCHEMA,
    type: NATIVE_COMMENT_CONTROL_TYPE,
    'control-ref': nativeMessageVersionRef(),
    control: params.control,
    action: params.action,
    authority: params.authority,
    'target-id': params.target,
    owner: params.owner,
    actor: params.actor,
    'actor-name': params.actorName,
    'channel-id': params.actor,
    'channel-name': params.actorName,
    'source-system': params.sourceSystem,
    'comment-id': params.commentId,
    subject: params.subject,
    'subject-name': params.subjectName,
    'event-timestamp': Date.now(),
    'expires-at': params.expiresAt,
    'signature-scope': NATIVE_COMMENT_CONTROL_SIGNATURE_SCOPE,
  });
}

async function writeNativeCommentControl(message: Record<string, any>, label: string): Promise<string> {
  const id = await writeNativeMessage(message, label);
  clearNativeCommentCaches();
  if (!(await fetchNativeCommentControlById(id))) {
    throw new Error(`HyperBEAM native ${label} failed commitment verification`);
  }
  return id;
}

function clearNativeCommentCaches() {
  nativeCommentQueryCache.clear();
  nativeCommentControlQueryCache.clear();
  nativeCommentTargetOwnerCache.clear();
}

function nativeCommentId(message: any): string | undefined {
  const direct = value(message, 'comment-id', 'comment_id');
  if (typeof direct === 'string' && direct) return direct;

  const commitments = value(message, 'commitments');
  if (isObject(commitments)) {
    for (const [id, commitment] of Object.entries(commitments)) {
      if (value(commitment, 'type') !== 'hmac-sha256') continue;
      const signature = value(commitment, 'signature');
      return normalizeMessageId(typeof signature === 'string' ? signature : id);
    }
  }

  const signatureInput = String(value(message, 'signature-input') || '');
  const hmacInput = signatureInput.split(/,\s+(?=[^=,\s]+=\()/).find((part) => part.includes('alg="hmac-sha256"'));
  const label = hmacInput?.match(/^([^=]+)=/)?.[1];
  if (!label) return undefined;

  const signature = String(value(message, 'signature') || '');
  const match = signature.match(new RegExp(`(?:^|,\\s*)${escapeRegExp(label)}=:([^:]+):`));
  return match?.[1] ? normalizeMessageId(match[1]) : undefined;
}

function normalizeMessageId(id: string): string {
  return id.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function escapeRegExp(source: string): string {
  return source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

function isNativeComment(message: any): boolean {
  return Boolean(
    message &&
    value(message, 'device') !== 'cacheviz@1.0' &&
    String(value(message, 'method') || '').toUpperCase() !== 'GET' &&
    message.type === 'comment' &&
    message.schema === 'odysee-comment@1.0' &&
    nativeCommentBody(message) !== undefined &&
    typeof value(message, 'target', 'claim-id', 'claim_id') === 'string' &&
    Boolean(nativeCommentId(message))
  );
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
      credentials: hyperbeamFetchCredentials(baseUrl),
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

export async function fetchHyperbeamLocalNameId(name: string): Promise<string | null> {
  const baseUrl = hyperbeamBaseUrl();
  if (!baseUrl || !name) return null;

  try {
    const response = await fetch(buildDeviceUrl(baseUrl, `~local-name@1.0/${encodeDataPath(name)}/snapshot-id`), {
      method: 'GET',
      credentials: hyperbeamFetchCredentials(baseUrl),
      headers: { accept: 'text/plain' },
      signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const parsed = parseDeviceJson((await response.text()).trim());
    const id = String(typeof parsed === 'string' ? parsed : value(parsed, 'body', 'value') || '').trim();
    return isNativeMessageId(id) ? id : null;
  } catch {
    return null;
  }
}

async function fetchPublicDeviceJson(path: string, body: Record<string, any>): Promise<any> {
  const baseUrl = hyperbeamBaseUrl();
  if (!baseUrl) throw new Error('HyperBEAM node is not configured');
  const response = await fetch(buildDeviceUrl(baseUrl, path), {
    method: 'POST',
    credentials: hyperbeamFetchCredentials(baseUrl),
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

function fetchPreferenceDeviceJson(method: 'owner' | 'seal' | 'open', body: Record<string, any>): Promise<any> {
  return fetchAuthDeviceJson(PREFERENCE_DEVICE, method, body);
}

// The signed-in owner's hosted wallet, exported through the cookie-authenticated
// secret@1.0 boundary and held in memory only. It is the WeaveMail recipient:
// identity and key are the same wallet, so recovery follows the account.
// Always requested bundled: an unbundled reply offloads its nested wallet record
// into the node's public store (HyperBEAM hb_link offload), a bundled one does not.
const walletKeyfiles = new Map<string, Promise<WalletKeyfile>>();

function ownerWalletKeyfile(owner: string): Promise<WalletKeyfile> {
  let pending = walletKeyfiles.get(owner);
  if (!pending) {
    pending = fetchAuthDeviceJson(SECRET_DEVICE, 'export', {}, { 'accept-bundle': 'true' }).then((exported) => {
      const wallets = Array.isArray(exported)
        ? exported
        : exported?.wallet
          ? [exported]
          : Object.values(exported || {});
      const entry = wallets.find((wallet) => wallet && value(wallet, 'address') === owner);
      const keyfile = typeof entry?.wallet === 'string' ? JSON.parse(entry.wallet) : null;
      if (!keyfile?.n || !keyfile?.d) throw new Error('The signed-in owner wallet is unavailable');
      return withRsaPrimes(keyfile) as WalletKeyfile;
    });
    pending.catch(() => walletKeyfiles.delete(owner));
    walletKeyfiles.set(owner, pending);
  }
  return pending;
}

async function fetchAuthDeviceJson(
  device: string,
  method: string,
  body: Record<string, any>,
  headers: Record<string, string> = {}
): Promise<any> {
  const baseUrl = hyperbeamBaseUrl();
  if (!baseUrl) throw new Error('HyperBEAM node is not configured');
  const direct = typeof window === 'undefined' || isServedFromManifest();
  const url = direct
    ? buildDeviceUrl(baseUrl, `${device}/${method}`)
    : `${HYPERBEAM_AUTH_DEVICE_PROXY_BASE}/${device}/${method}`;
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
    signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`HyperBEAM ${device} ${method} failed with ${response.status}`);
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

export async function fetchHyperbeamCommentEdit(params: CommentEditParams): Promise<CommentEditResponse | null> {
  const current = await fetchNativeCommentByIdRaw(params.comment_id);
  if (!current) throw new Error('HyperBEAM native comment is unavailable');

  const rootId = current.revision_of || current.comment_id;
  const root = current.revision_of ? await fetchNativeCommentRoot(rootId) : current;
  if (!root) throw new Error('HyperBEAM native comment root is unavailable');
  if (current.state === 'deleted') throw new Error('A deleted native comment cannot be edited');
  if ((await activeHyperbeamAccountOwner()) !== root.hyperbeam_owner) {
    throw new Error('HyperBEAM native comment must be edited by its original cookie identity');
  }

  const message = nativeCommentRevisionMessage(root, current, params);
  const revisionId = await writeNativeMessage(message, 'comment revision');
  clearNativeCommentCaches();
  const revision = await fetchNativeCommentVersionById(revisionId);
  if (!revision || !isNextNativeCommentRevision(root, current, revision)) {
    throw new Error('HyperBEAM native comment revision failed ownership or chain validation');
  }
  return revision;
}

export async function fetchHyperbeamCommentPin(params: CommentPinParams): Promise<CommentPinResponse | null> {
  const comment = await fetchNativeCommentByIdRaw(params.comment_id);
  if (!comment) throw new Error('HyperBEAM native comment is unavailable');
  const owner = await nativeCommentTargetOwner(comment.claim_id);
  const activeOwner = await activeHyperbeamAccountOwner();
  if (!owner || activeOwner !== owner) throw new Error('Only the content owner can pin this native comment');
  if (comment.parent_id) throw new Error('Only top-level native comments can be pinned');
  const account = getHyperbeamAccount();

  await writeNativeCommentControl(
    nativeCommentControlMessage({
      control: 'pin',
      action: params.remove ? 'unpinned' : 'pinned',
      authority: 'owner',
      target: comment.claim_id,
      owner,
      actor: owner,
      actorName: account?.name || owner,
      commentId: comment.comment_id,
    }),
    params.remove ? 'comment unpin' : 'comment pin'
  );
  return { items: { ...comment, is_pinned: !params.remove } } as unknown as CommentPinResponse;
}

export async function fetchHyperbeamCommentVisibility(commentId: string, hidden: boolean): Promise<void> {
  const comment = await fetchNativeCommentByIdRaw(commentId);
  if (!comment || comment.state === 'deleted') throw new Error('Native comment is unavailable');
  const owner = await nativeCommentTargetOwner(comment.claim_id);
  const actor = await activeHyperbeamAccountOwner();
  if (!owner || actor !== owner) throw new Error('Only the content owner can hide or restore this comment');
  await writeNativeCommentControl(
    nativeCommentControlMessage({
      control: 'visibility',
      action: hidden ? 'hidden' : 'visible',
      authority: 'owner',
      target: comment.claim_id,
      owner,
      actor,
      actorName: getHyperbeamAccount()?.name || actor,
      commentId: comment.comment_id,
    }),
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
  const items = projected.items.filter((comment) => comment.hidden && !comment.removed);
  return paginateNativeComments(params, {
    items,
    totalItems: items.length,
    totalFilteredItems: items.length,
    hasHiddenComments: items.length > 0,
  });
}

export async function fetchHyperbeamCommentAbandon(
  params: CommentAbandonParams
): Promise<CommentAbandonResponse | null> {
  const current = await fetchNativeCommentByIdRaw(params.comment_id);
  if (!current) throw new Error('HyperBEAM native comment is unavailable');
  const rootId = current.revision_of || current.comment_id;
  const root = current.revision_of ? await fetchNativeCommentRoot(rootId) : current;
  if (!root) throw new Error('HyperBEAM native comment root is unavailable');
  if (current.state === 'deleted') throw new Error('HyperBEAM native comment is already deleted');
  if ((await activeHyperbeamAccountOwner()) !== root.hyperbeam_owner) {
    throw new Error('HyperBEAM native comment must be deleted by its original cookie identity');
  }

  const message = nativeCommentRevisionMessage(root, current, { comment_id: rootId }, 'delete');
  const revisionId = await writeNativeMessage(message, 'comment deletion');
  clearNativeCommentCaches();
  const revision = await fetchNativeCommentVersionById(revisionId);
  if (!revision || !isNextNativeCommentRevision(root, current, revision)) {
    throw new Error('HyperBEAM native comment deletion failed ownership or chain validation');
  }
  return { abandoned: true, claim_id: root.claim_id };
}

export async function fetchHyperbeamReactionReact(params: ReactionReactParams): Promise<ReactionReactResponse | null> {
  const ids = stringList(params.comment_ids);
  const comments = await Promise.all(ids.map(fetchNativeCommentByIdRaw));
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
  const account = getHyperbeamAccount();
  if (!activeOwner || !account) throw new Error('A HyperBEAM account is required for a creator heart');
  await Promise.all(
    native.map(async (comment) => {
      const owner = await nativeCommentTargetOwner(comment.claim_id);
      if (!owner || activeOwner !== owner) {
        throw new Error('Only the content owner can add a creator heart to this native comment');
      }
      await writeNativeCommentControl(
        nativeCommentControlMessage({
          control: 'creator-like',
          action: params.remove ? 'unliked' : 'liked',
          authority: 'owner',
          target: comment.claim_id,
          owner,
          actor: activeOwner,
          actorName: account.name,
          commentId: comment.comment_id,
        }),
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
  const comment = await fetchNativeCommentByIdRaw(offendingCommentId);
  if (!comment) throw new Error('The offending native comment is unavailable');

  const owner = await nativeCommentTargetOwner(comment.claim_id);
  const activeOwner = await activeHyperbeamAccountOwner();
  const account = getHyperbeamAccount();
  if (!owner || !activeOwner || activeOwner !== owner || !account) {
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
  await writeNativeCommentControl(
    nativeCommentControlMessage({
      control: 'block',
      action: unblock ? 'unblocked' : 'blocked',
      authority: 'owner',
      target: owner,
      owner,
      actor: owner,
      actorName: account.name,
      subject,
      subjectName: String(comment.channel_name || subject),
      expiresAt: !unblock && timeout > 0 ? Math.floor(Date.now() / 1000) + timeout : undefined,
    }),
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
  const comments = (await Promise.all(ids.map(fetchNativeCommentByIdRaw))).filter(Boolean);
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
  const offset = (page - 1) * pageSize;
  const request = hyperbeamClaimSearchRequest(params, offset, pageSize);
  const response = await fetchPublicOrProxiedDeviceJson(`${SEARCH_DEVICE}/query`, { q: '', ...request });
  const locators = (await searchResultIds(responsePayload(response))).map(String).filter(Boolean);
  const items = (
    await Promise.all(locators.map((locator) => resolveImmutableClaimById(locator).catch(() => null)))
  ).filter(Boolean) as Array<Claim>;
  const hasNextPage = locators.length === pageSize;
  const discoveredItems = offset + items.length;
  return {
    items,
    page,
    page_size: pageSize,
    has_more: hasNextPage,
    total_items: discoveredItems + (hasNextPage ? 1 : 0),
    total_pages: hasNextPage ? page + 1 : page,
  };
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
    sourcePage: 1,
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
  const query = sourceClaimQuery({
    ...params,
    page: state.sourcePage,
    page_size: HOMEPAGE_CONTINUATION_BATCH_SIZE,
  });
  const response = await fetchStoreJsonOrNull(storePath('odysee/source-claims', JSON.stringify(query)));
  if (response === null) throw new Error(`Homepage continuation source page ${state.sourcePage} was unavailable`);

  const entries = sourceClaimEntries(response);
  state.sourcePage += 1;
  if (entries.length < HOMEPAGE_CONTINUATION_BATCH_SIZE) state.sourceExhausted = true;
  if (!entries.length) return;

  const claims = await Promise.all(
    entries.map(({ locator, channelLocator, sourceClaim }) =>
      resolveImmutableClaimById(locator, undefined, channelLocator)
        .then((claim) => withSourceClaimMediaMetadata(claim, sourceClaim))
        .catch(() => null)
    )
  );
  claims.forEach((claim) => {
    if (!claim || !isHomepageEligibleClaim(claim, (params as any).homepage_include_future === true)) return;
    if (!homepageClaimMatchesChannelConstraints(claim, params)) return;
    const identity = String(claim.immutable_id || claim.claim_id || claim.canonical_url || '');
    if (!identity || state.discovered.has(identity)) return;
    state.discovered.add(identity);
    state.queued.push(claim);
  });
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
  const locatorSets = await Promise.all(
    Array.from(new Set(channelIds)).map(async (channelId) =>
      uniquePaths(
        queryPaths(
          await fetchPublicQueryJson(nativeQueryRequest({ schema: NATIVE_UPLOAD_SCHEMA, 'channel-id': channelId }))
        )
      )
    )
  );
  const tips = (await fetchNativeUploadTips(Array.from(new Set(locatorSets.flat())))).filter(
    (tip) => tip.state !== 'deleted'
  );
  const claims = (
    await Promise.all(
      tips.map(async (tip) => {
        return resolveNativeUploadTip(tip);
      })
    )
  )
    .filter((claim): claim is Claim => Boolean(claim && claim.value_type === 'stream'))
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

export async function fetchSearchIds(query: string, options: number | HyperbeamSearchRequest): Promise<Array<string>> {
  const trimmed = String(query || '').trim();
  if (!trimmed) return [];
  const request = typeof options === 'number' ? { limit: options } : options;
  const response = await fetchPublicOrProxiedDeviceJson(`${SEARCH_DEVICE}/query`, {
    q: trimmed,
    limit: Math.max(1, Math.min(SEARCH_MAX_LIMIT, toNumber(request.limit, 20))),
    ...(request.offset ? { offset: Math.max(0, Math.min(10000, toNumber(request.offset, 0))) } : {}),
    ...(request.filter ? { filter: request.filter } : {}),
    ...(request.sort?.length ? { sort: request.sort } : {}),
  });
  const ids = await searchResultIds(responsePayload(response));
  const canonicalIds = await Promise.all(
    ids.map(async (id) => {
      const locator = String(id || '');
      const outpoint = outpointParts(locator);
      if (!outpoint) return locator;
      // Reading the claim output makes the node load it, after which the
      // claim is served under its commitment ID.
      const result = await fetchCachedImmutableJsonOrNull(locator).catch(() => null);
      return storePayload(result) ? lbryOutpointCommitmentId(outpoint.txid, outpoint.nout) : null;
    })
  );
  return canonicalIds.filter((id): id is string => typeof id === 'string' && Boolean(id));
}

async function searchResultIds(result: any): Promise<Array<any>> {
  if (Array.isArray(result)) return result.map(searchHitId).filter(Boolean);
  if (!isObject(result)) return [];
  if (Array.isArray(result.ids)) return result.ids;
  const inline = searchIndexedValues(result.ids);
  if (inline.length) return inline;
  const rootIndexed = searchIndexedValues(result);
  if (rootIndexed.length) return rootIndexed.map(searchHitId).filter(Boolean);
  const link = value(result, 'ids+link', 'ids-link');
  if (typeof link !== 'string' || !link) return [];
  const linked = responsePayload(await fetchPublicOrProxiedDeviceJson(`${CACHE_DEVICE}/read`, { read: link }));
  const linkedIds = Array.isArray(linked) ? linked : searchIndexedValues(linked);
  return linkedIds.map(searchHitId).filter(Boolean);
}

function searchHitId(hit: any): string | null {
  if (typeof hit === 'string') return hit;
  if (!isObject(hit)) return null;
  const id = value(hit, 'message+link', 'message-link', 'message', 'id');
  return typeof id === 'string' && id ? id : null;
}

async function fetchPublicOrProxiedDeviceJson(path: string, body: Record<string, any>): Promise<any> {
  if (isServedFromManifest()) return fetchPublicDeviceJson(path, body);
  const response = await fetch(`${HYPERBEAM_PUBLIC_DEVICE_PROXY_BASE}/${path}`, {
    method: 'POST',
    credentials: 'same-origin',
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

function searchIndexedValues(source: any): Array<any> {
  if (!isObject(source)) return [];
  return Object.keys(source)
    .filter((key) => /^[1-9]\d*$/.test(key))
    .sort((left, right) => Number(left) - Number(right))
    .map((key) => source[key]);
}

async function fetchHyperbeamSourceClaimSearch(params: ClaimSearchOptions): Promise<ClaimSearchResponse> {
  const page = Math.max(1, toNumber(params.page, 1));
  const pageSize = Math.max(1, toNumber(params.page_size, 20));
  const query = sourceClaimQuery({ ...params, page, page_size: pageSize });
  const response = await fetchStoreJsonOrNull(storePath('odysee/source-claims', JSON.stringify(query)));
  const entries = sourceClaimEntries(response);
  const claims = (
    await Promise.all(
      entries.map(({ locator, channelLocator, sourceClaim }) =>
        resolveImmutableClaimById(locator, undefined, channelLocator)
          .then((claim) => withSourceClaimMediaMetadata(claim, sourceClaim))
          .catch(() => null)
      )
    )
  ).filter(Boolean) as Array<Claim>;

  const hasNextPage = entries.length === pageSize;
  const discoveredItems = (page - 1) * pageSize + claims.length;
  return {
    items: claims,
    page,
    page_size: pageSize,
    total_items: discoveredItems + (hasNextPage ? 1 : 0),
    total_pages: hasNextPage ? page + 1 : page,
  };
}

function sourceClaimEntries(
  response: any
): Array<{ locator: string; channelLocator?: string; sourceClaim?: Record<string, any> }> {
  const payload = responsePayload(response);
  const explicit = paramValues(payload, 'locators');
  if (explicit.length) return explicit.map((locator) => ({ locator }));

  const items = value(payload, 'items');
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    const locator =
      value(item, 'immutable_id', 'immutable-id') || claimOutpoint(value(item, 'txid'), value(item, 'nout'));
    if (!locator) return [];
    const signingChannel = value(item, 'signing_channel', 'signing-channel');
    const channelLocator = isObject(signingChannel)
      ? claimOutpoint(value(signingChannel, 'txid'), value(signingChannel, 'nout')) ||
        value(signingChannel, 'claim_id', 'claim-id') ||
        undefined
      : undefined;
    return [{ locator: String(locator), channelLocator, sourceClaim: item }];
  });
}

function withSourceClaimMediaMetadata(claim: any, sourceClaim?: Record<string, any>): any {
  if (!claim || !sourceClaim) return claim;
  const sourceValue = isObject(value(sourceClaim, 'value')) ? value(sourceClaim, 'value') : {};
  return withClaimMediaMetadata(claim, sourceValue);
}

function withClaimMediaMetadata(claim: any, mediaMetadata?: Record<string, any>): any {
  if (!claim || !mediaMetadata) return claim;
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

function sourceClaimQuery(params: ClaimSearchOptions): Record<string, any> {
  const supportedKeys = [
    'channel_ids',
    'claim_ids',
    'not_channel_ids',
    'claim_type',
    'stream_types',
    'any_tags',
    'all_tags',
    'not_tags',
    'order_by',
    'any_languages',
    'page',
    'page_size',
    'limit_claims_per_channel',
    'duration',
    'fee_amount',
    'has_source',
    'has_no_source',
    'has_channel_signature',
    'valid_channel_signature',
    'reposted_claim_id',
    'timestamp',
    'release_time',
    'exclude_shorts',
  ];
  const query = Object.fromEntries(
    supportedKeys
      .map((key) => [key, value(params, key, key.replaceAll('_', '-'))])
      .filter(([, item]) => item !== undefined && item !== null && item !== '')
  );
  const snapshotCreatedAt = toNumber((params as any).homepage_snapshot_created_at, 0);
  if (snapshotCreatedAt > 0) {
    delete query.timestamp;
    query.release_time = `<${Math.floor(snapshotCreatedAt)}`;
  }
  return query;
}
// List the active cookie identity's native uploads as claims. The match-index
// discovers every `odysee-upload@1.0' record on the node, so ownership is
// verified from each exact commitment before pagination.
// ── Upload revisions (edit/delete as plain /id writes) ─────────────────────

async function fetchNativeUploadRevisionItem(id: string): Promise<NativeUploadRevision | null> {
  const normalizedId = String(id || '').replace(/^\/+/, '');
  if (!isNativeMessageId(normalizedId)) return null;
  // Compact JSON retains links for lists/multiline metadata. Hydrate the
  // complete exact bundle before projecting or copying fields into a save.
  const verified = await fetchVerifiedNativeMessage(normalizedId);
  if (!verified) return null;
  return normalizeNativeUploadRevision(verified.payload, normalizedId, verified.owner);
}

async function fetchNativeUploadTips(ids: Array<string>): Promise<Array<NativeUploadRevision>> {
  const items = (await Promise.all(ids.map((id) => fetchNativeUploadRevisionItem(id).catch(() => null)))).filter(
    (item): item is NativeUploadRevision => Boolean(item)
  );
  const roots = items.filter((item) => !item.revision_of);
  const acknowledged = (
    await Promise.all(
      roots.flatMap((root) => uploadVersionHints(uploadWriteKey(root)).map(fetchNativeUploadRevisionItem))
    )
  ).filter((item): item is NativeUploadRevision => Boolean(item));
  return collapseNativeUploadRevisions([...items, ...acknowledged]);
}

function uploadWriteKey(root: NativeUploadRevision): string {
  return `hyperbeam-upload-versions:${hyperbeamBaseUrl()}:${root.hyperbeam_owner}:${root.record_id}`;
}

async function resolveNativeUploadTip(tip: NativeUploadRevision): Promise<any | null> {
  if (tip.state === 'deleted') return null;
  return resolveImmutableClaimById(String(tip.hyperbeam_message_id));
}

// Root claims stay the source of truth for identity and media; an edited
// tip only contributes metadata on top of them.
function overlayNativeUploadTip(claim: any, tip: NativeUploadRevision): any {
  if (!claim) return claim;
  const metadata = nativeUploadTipMetadata(tip);
  return {
    ...claim,
    value: {
      ...claim.value,
      ...(metadata.title !== undefined ? { title: metadata.title } : {}),
      ...(metadata.description !== undefined ? { description: metadata.description } : {}),
      ...(metadata.license !== undefined ? { license: metadata.license } : {}),
      ...(metadata.license_url !== undefined ? { license_url: metadata.license_url } : {}),
      ...(metadata.release_time !== undefined ? { release_time: metadata.release_time } : {}),
      ...(metadata.thumbnail_url !== undefined ? { thumbnail: { url: metadata.thumbnail_url } } : {}),
      ...(metadata.tags !== undefined ? { tags: metadata.tags } : {}),
      ...(metadata.languages !== undefined ? { languages: metadata.languages } : {}),
    },
  };
}

async function fetchNativeUploadChainForClaim(claim: any): Promise<{
  root: NativeUploadRevision;
  tip: NativeUploadRevision;
}> {
  const hyperbeam = claim?.hyperbeam || {};
  const rootId = String(
    hyperbeam['record-id'] || hyperbeam.record_id || hyperbeam.immutable_id || hyperbeam['immutable-id'] || ''
  );
  if (!isNativeMessageId(rootId)) throw new Error('HyperBEAM record ID not found for this claim.');
  const root = await fetchNativeUploadRevisionItem(rootId);
  if (!root || root.revision_of) throw new Error('This upload could not be verified.');
  const owner = await activeHyperbeamAccountOwner();
  if (!owner || root.hyperbeam_owner !== owner) throw new Error('Only the uploader can modify this upload.');

  const ids = root.data_id
    ? uniquePaths(
        queryPaths(
          await fetchPublicQueryJson(nativeQueryRequest({ schema: NATIVE_UPLOAD_SCHEMA, 'data-id': root.data_id }))
        )
      )
    : [rootId];
  const revisionIds = [...new Set([...ids, ...uploadVersionHints(uploadWriteKey(root))])];
  const revisions = (await Promise.all(revisionIds.map((id) => fetchNativeUploadRevisionItem(id)))).filter(
    (item): item is NativeUploadRevision => Boolean(item && item.revision_of === root.record_id)
  );
  const tip = latestNativeUploadRevision(root, revisions);
  if (uniqueNativeUploadVersions(revisions.filter((item) => isNextNativeUploadRevision(root, tip, item))).length > 1) {
    throw new Error('This upload has conflicting edits. Resolve the conflict before saving again.');
  }
  return { root, tip };
}

export async function fetchHyperbeamUploadUpdate(claim: any, metadata: NativeUploadMetadata): Promise<any> {
  const initial = await fetchNativeUploadChainForClaim(claim);
  return serializeUploadWrite(uploadWriteKey(initial.root), async () => {
    const { root, tip } = await fetchNativeUploadChainForClaim(claim);
    const message = nativeUploadRevisionMessage(root, tip, metadata, 'edit');
    const messageId = await writeNativeMessage(message, 'upload revision');
    const written = await fetchNativeUploadRevisionItem(messageId);
    if (!written || !isNextNativeUploadRevision(root, tip, written)) {
      throw new Error('HyperBEAM upload revision failed commitment or ownership verification');
    }
    rememberUploadVersion(uploadWriteKey(root), messageId);
    return resolveNativeUploadTip(written);
  });
}

export async function fetchHyperbeamUploadDelete(claim: any): Promise<void> {
  const initial = await fetchNativeUploadChainForClaim(claim);
  return serializeUploadWrite(uploadWriteKey(initial.root), async () => {
    const { root, tip } = await fetchNativeUploadChainForClaim(claim);
    const message = nativeUploadRevisionMessage(root, tip, {}, 'delete');
    const messageId = await writeNativeMessage(message, 'upload deletion');
    const written = await fetchNativeUploadRevisionItem(messageId);
    if (!written || !isNextNativeUploadRevision(root, tip, written)) {
      throw new Error('HyperBEAM upload deletion failed commitment or ownership verification');
    }
    rememberUploadVersion(uploadWriteKey(root), messageId);
  });
}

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

  // Select by the account's channel id instead of scanning every upload on
  // the node; attribution is mandatory at publish, so own uploads always
  // carry it. Ownership is still verified per claim below.
  const request = nativeQueryRequest({ schema: NATIVE_UPLOAD_SCHEMA, 'channel-id': account.id });
  const recordIds = uniquePaths(queryPaths(await fetchPublicQueryJson(request)));
  const tips = (await fetchNativeUploadTips(recordIds)).filter((tip) => tip.state !== 'deleted');
  const claims = (
    await Promise.all(
      tips.map(async (tip) => {
        return resolveNativeUploadTip(tip);
      })
    )
  ).filter((claim) => claim?.is_my_output === true && verifiedNativeOwnerMatches(claim?.hyperbeam?.owner, owner));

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

async function fetchStoreClaimByAnyId(id: string): Promise<Array<Claim>> {
  if (isNativeMessageId(id)) {
    const playlist = await fetchHyperbeamPlaylistById(id).catch(() => null);
    if (playlist) return [playlist];
  }
  if (isClaimId(id)) {
    const claim = await fetchStoreClaimById(id).catch(() => null);
    return claim ? [claim] : [];
  }
  if (!isOutpointId(id) && !isStandaloneImmutableId(id)) return [];
  const claims = await fetchHyperbeamImmutableClaim(id);
  if (claims.length) return claims;
  // Native upload records serve their media bytes at `GET /<id>` with the
  // claim fields in headers, so the JSON-body read above yields nothing.
  // Fall back to the headers-aware immutable-route builder.
  const nativeClaim = await resolveImmutableClaimById(id).catch(() => null);
  return nativeClaim ? [nativeClaim] : [];
}

async function fetchHyperbeamImmutableClaim(claimId: string): Promise<Array<Claim>> {
  const baseUrl = hyperbeamBaseUrl();
  if (!baseUrl) return [];

  try {
    const url = `${baseUrl}/${hyperbeamStoreReadPath(claimId)}`;
    const requestHeaders = {
      accept: 'application/json',
    };
    const callId = `immutable-read-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const immutablePath = `/${hyperbeamStoreReadPath(claimId)}`;
    pushHyperbeamDebug(
      'request',
      {
        ...debugPageContext(),
        callId,
        method: 'GET',
        url,
        urlParts: urlParts(url),
        devicePath: immutablePath,
        deviceLayer: 'store',
        sourceLayer: 'store',
        nativeSource: 'store',
        requestHeaders,
        requestKey: `claim:${claimId}`,
      },
      'info'
    );
    const response = await fetch(url, {
      method: 'GET',
      credentials: hyperbeamFetchCredentials(baseUrl),
      headers: requestHeaders,
      signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
    });
    const json = await response.json().catch(() => null);
    const claimPayload = responsePayload(json);
    const expandedClaim = await expandHyperbeamImmutableClaim(baseUrl, claimId, cacheReadClaim(claimPayload));
    pushHyperbeamDebug(
      'response',
      {
        ...debugPageContext(),
        callId,
        method: 'GET',
        status: response.status,
        ok: response.ok,
        url,
        urlParts: urlParts(url),
        devicePath: immutablePath,
        deviceLayer: 'store',
        sourceLayer: 'store',
        nativeSource: 'store',
        requestHeaders,
        responseHeaders: debugResponseHeaders(response),
        contentType: response.headers.get('content-type'),
        contentLength: response.headers.get('content-length'),
        requestKey: `claim:${claimId}`,
        claimKeys: claimId,
        body: expandedClaim || json,
      },
      response.ok ? 'ok' : 'error'
    );
    if (!response.ok || !json) return [];

    const claim = sdkClaimFromHyperbeam(expandedClaim || cacheReadClaim(claimPayload), claimId);
    return claim?.claim_id ? [claim] : [];
  } catch {
    return [];
  }
}

async function expandHyperbeamImmutableClaim(baseUrl: string, claimId: string, claim: any) {
  if (!claim || typeof claim !== 'object') return claim;
  const needsHyperbeam = !claim.hyperbeam && Boolean(value(claim, 'hyperbeam+link', 'hyperbeam-link'));
  const needsValue = !claim.value && Boolean(value(claim, 'value+link', 'value-link'));
  const needsMeta = !claim.meta && Boolean(value(claim, 'meta+link', 'meta-link'));
  const needsSigningChannel =
    !claim.signing_channel && Boolean(value(claim, 'signing_channel+link', 'signing-channel+link'));
  const existingValue = claim.value;
  const needsSource = Boolean(
    existingValue &&
    !existingValue.source &&
    (value(existingValue, 'source+link', 'source-link') || value(claim, 'value+link', 'value-link'))
  );
  const needsThumbnail = Boolean(
    existingValue &&
    !existingValue.thumbnail &&
    (value(existingValue, 'thumbnail+link', 'thumbnail-link') || value(claim, 'value+link', 'value-link'))
  );
  const needsCover = Boolean(
    existingValue &&
    !existingValue.cover &&
    (value(existingValue, 'cover+link', 'cover-link') || value(claim, 'value+link', 'value-link'))
  );
  if (
    !needsHyperbeam &&
    !needsValue &&
    !needsMeta &&
    !needsSigningChannel &&
    !needsSource &&
    !needsThumbnail &&
    !needsCover
  )
    return claim;

  const [hyperbeam, claimValue0, meta, signingChannel0] = await Promise.all([
    needsHyperbeam ? fetchHyperbeamImmutableSubmessage(baseUrl, claimId, 'hyperbeam') : Promise.resolve(null),
    needsValue ? fetchHyperbeamImmutableSubmessage(baseUrl, claimId, 'value') : Promise.resolve(null),
    needsMeta ? fetchHyperbeamImmutableSubmessage(baseUrl, claimId, 'meta') : Promise.resolve(null),
    needsSigningChannel
      ? fetchHyperbeamImmutableSubmessage(baseUrl, claimId, 'signing_channel')
      : Promise.resolve(null),
  ]);
  const claimValue = claimValue0 || existingValue;
  const signingChannel = signingChannel0 ? await expandHyperbeamLinkedChannel(baseUrl, claimId, signingChannel0) : null;
  const source =
    claimValue && !claimValue.source && value(claimValue, 'source+link', 'source-link')
      ? await fetchHyperbeamImmutableSubmessage(baseUrl, claimId, 'value/source')
      : null;
  const thumbnail =
    claimValue && !claimValue.thumbnail && value(claimValue, 'thumbnail+link', 'thumbnail-link')
      ? await fetchHyperbeamImmutableSubmessage(baseUrl, claimId, 'value/thumbnail')
      : null;
  const cover =
    claimValue && !claimValue.cover && value(claimValue, 'cover+link', 'cover-link')
      ? await fetchHyperbeamImmutableSubmessage(baseUrl, claimId, 'value/cover')
      : null;
  const expandedValue = claimValue
    ? {
        ...claimValue,
        ...(source ? { source } : {}),
        ...(thumbnail ? { thumbnail } : {}),
        ...(cover ? { cover } : {}),
      }
    : null;

  return {
    ...claim,
    ...(hyperbeam ? { hyperbeam } : {}),
    ...(meta ? { meta } : {}),
    ...(signingChannel ? { signing_channel: signingChannel } : {}),
    ...(expandedValue ? { value: expandedValue } : {}),
  };
}

async function expandHyperbeamLinkedChannel(baseUrl: string, claimId: string, channel: any) {
  if (!channel || typeof channel !== 'object') return channel;
  if (channel.value || !value(channel, 'value+link', 'value-link')) return channel;

  const channelValue = await fetchHyperbeamImmutableSubmessage(baseUrl, claimId, 'signing_channel/value');
  return channelValue ? { ...channel, value: channelValue } : channel;
}

async function fetchHyperbeamImmutableSubmessage(baseUrl: string, claimId: string, path: string) {
  try {
    const response = await fetch(`${baseUrl}/${hyperbeamStoreReadPath(`${claimId}/${path}`)}`, {
      method: 'GET',
      credentials: hyperbeamFetchCredentials(baseUrl),
      headers: { accept: 'application/json' },
      signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    return responsePayload(await response.json().catch(() => null));
  } catch {
    return null;
  }
}

function debugPageContext() {
  if (typeof window === 'undefined') return {};
  return {
    pageUrl: window.location.href,
    pagePath: `${window.location.pathname}${window.location.search}${window.location.hash}`,
  };
}

function urlParts(url: string) {
  try {
    const parsed = new URL(url, typeof window !== 'undefined' ? window.location.href : undefined);
    return {
      origin: parsed.origin,
      path: parsed.pathname,
      query: Object.fromEntries(parsed.searchParams.entries()),
    };
  } catch {
    return { path: url };
  }
}

function debugResponseHeaders(response: Response) {
  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });
  if (Object.keys(responseHeaders).length === 0) {
    responseHeaders['capture-note'] = 'No response headers are exposed to frontend JavaScript for this response.';
  }
  return responseHeaders;
}

export async function fetchHyperbeamResolveClaimIds(params: ClaimSearchOptions): Promise<ClaimSearchResponse | null> {
  const claimIds = stringList((params as any).claim_ids || (params as any).claimIds);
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

export async function fetchHyperbeamChannel(claim: Claim | null | undefined): Promise<HyperbeamChannel | null> {
  if (!claim || isHyperbeamUploadClaim(claim)) return null;

  const channelClaim = claim.signing_channel || (claim.value_type === 'channel' ? claim : null);
  const channelId = value(channelClaim || {}, 'claim_id', 'claim-id');
  const target = isClaimId(channelId) ? String(channelId) : value(channelClaim || {}, 'permanent_url', 'canonical_url');
  if (!target) return null;

  const result = await fetchCachedStoreJsonOrNull(storePath('odysee/channel', String(target))).catch(() => null);
  const payload = storePayload(result);
  return payload ? channelFromHyperbeam(payload) : null;
}

export async function fetchHyperbeamStreamVerification(
  claim: Claim | null | undefined,
  uri: string
): Promise<any | null> {
  if (!claim || isHyperbeamUploadClaim(claim)) return null;

  const outpoint = claimOutpoint(claim.txid, claim.nout);
  return outpoint ? fetchStoreStreamEvidenceForOutpoint(outpoint) : fetchStoreStreamEvidenceForUri(uri);
}

function isFetchTimeoutOrNetworkError(error: any) {
  const name = String(error?.name || '');
  const message = String(error?.message || error || '');
  return (
    name === 'TimeoutError' || name === 'AbortError' || message === 'Failed to fetch' || message === 'signal timed out'
  );
}

function hyperbeamBaseUrl(): string {
  return resolveHyperbeamNodeBase({
    override: hyperbeamNodeOverride(),
    manifestOrigin: typeof window !== 'undefined' && isServedFromManifest() ? window.location.origin : '',
    baseUrl: HYPERBEAM_BASE_URL,
    nodeApi: ODYSEE_HYPERBEAM_NODE_API,
  });
}

function buildDeviceUrl(baseUrl: string, path: string): string {
  return `${baseUrl}/${path}`;
}

function hyperbeamFetchCredentials(baseUrl: string): RequestCredentials {
  if (typeof window === 'undefined') return 'include';

  try {
    return new URL(baseUrl, window.location.href).origin === window.location.origin ? 'include' : 'omit';
  } catch (_e) {
    return 'omit';
  }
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

function commentFromHyperbeam(comment: any): any {
  const target = value(comment, 'target', 'claim-id', 'claim_id');
  const rawParentId = value(comment, 'parent-id', 'parent_id', 'parent');
  const parentId = rawParentId === target ? undefined : rawParentId;
  const profileId = value(comment, 'verified-profile-id', 'verified_profile_id');
  const profileName = value(comment, 'verified-profile-name', 'verified_profile_name');
  const channelId = profileId || value(comment, 'channel-id', 'channel_id');
  const channelName = profileName || value(comment, 'channel-name', 'channel_name');
  const channelUrl = commentChannelUrl(comment);
  const commentRef = value(comment, 'comment-ref', 'comment_ref');
  const revisionOf = value(comment, 'revision-of', 'revision_of');
  const revision = value(comment, 'revision');
  const revisionTimestamp = value(comment, 'revision-timestamp', 'revision_timestamp');
  const operation = value(comment, 'operation');
  const state = value(comment, 'state');
  const body = nativeCommentBody(comment);
  return compactParams({
    ...comment.source,
    schema: value(comment, 'schema'),
    type: value(comment, 'type'),
    comment_id: revisionOf || commentRef || value(comment, 'comment-id', 'comment_id', 'id'),
    comment_ref: commentRef,
    hyperbeam_message_id: value(comment, 'message-id', 'message_id', 'comment-id', 'comment_id', 'id'),
    revision_of: revisionOf,
    previous_version: value(comment, 'previous-version', 'previous_version'),
    version_ref: value(comment, 'version-ref', 'version_ref'),
    revision: revision === undefined || revision === null ? undefined : toNumber(revision, 0),
    revision_timestamp:
      revisionTimestamp === undefined || revisionTimestamp === null ? undefined : toNumber(revisionTimestamp, 0),
    operation,
    state,
    // Normalize an omitted zero-length tombstone body back to the authored
    // empty string. This keeps transport encoding details out of revision
    // validation and projection.
    comment: body,
    claim_id: target,
    parent_id: parentId === 'root' ? undefined : parentId,
    channel_id: channelId,
    channel_name: channelName,
    channel_url: channelUrl,
    hyperbeam_profile_id: profileId,
    timestamp: toNumber(value(comment, 'timestamp', 'created_at'), 0),
    updated_at: value(comment, 'updated-at', 'updated_at'),
    signature: value(comment, 'channel-signature'),
    signing_ts: value(comment, 'signing-ts', 'signing_ts'),
    signature_scope: value(comment, 'signature-scope', 'signature_scope'),
    is_pinned: toBoolean(value(comment, 'is-pinned', 'is_pinned')),
    replies: toNumber(value(comment, 'replies'), 0),
    support_amount: value(comment, 'support-amount', 'support_amount'),
    support_tx_id: value(comment, 'support-tx-id', 'support_tx_id'),
    sticker: toBoolean(value(comment, 'sticker')),
    mentioned_channels: value(comment, 'mentioned-channels', 'mentioned_channels'),
    is_protected: toBoolean(value(comment, 'is-protected', 'is_protected')),
    removed: toBoolean(value(comment, 'removed')),
    hidden: toBoolean(value(comment, 'hidden')),
    blocked: toBoolean(value(comment, 'blocked')),
    hyperbeam_signature_verification: value(comment, 'signature-verification'),
  });
}

function commentChannelUrl(comment: any): string | undefined {
  const existing = value(comment, 'channel-url', 'channel_url');
  if (validChannelUrl(existing)) return existing;

  const channelName = value(comment, 'channel-name', 'channel_name');
  const channelId = value(comment, 'channel-id', 'channel_id', 'author');
  if (typeof channelName !== 'string' || !channelName.trim() || typeof channelId !== 'string' || !channelId.trim()) {
    return undefined;
  }

  const url = buildURI({ channelName: channelName.trim(), channelClaimId: channelId.trim() }, true);
  return validChannelUrl(url) ? url : undefined;
}

function validChannelUrl(url: any): url is string {
  if (typeof url !== 'string' || !url) return false;
  try {
    return Boolean(parseURI(url).channelName);
  } catch {
    return false;
  }
}

function nativeChannelIdentityFromUri(uri: string): { id: string; name: string } | null {
  try {
    const parsed = parseURI(String(uri));
    return parsed.channelName && !parsed.streamName && isNativeMessageId(parsed.channelClaimId)
      ? { id: String(parsed.channelClaimId), name: String(parsed.channelName) }
      : null;
  } catch {
    return null;
  }
}

function nativeChannelUri(name: any, id: any): string | undefined {
  if (!name || !isNativeMessageId(id)) return undefined;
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
  const nout = value(claim, 'nout', 'n-out');
  const outpoint = nativeUpload ? null : claimOutpoint(txid, nout);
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
            read_path: value(hyperbeam, 'read_path', 'read-path') || (mediaId ? `/${mediaId}` : undefined),
          },
        }
      : {}),
    ...(outpoint
      ? {
          outpoint,
          immutable_id: outpoint,
          immutable_store_path:
            value(claim, 'claim-output-store-path', 'claim-proof-store-path') || `odysee/claim-output/${txid}/${nout}`,
        }
      : {}),
    name: value(claim, 'name', 'claim-name') || claim.name,
    ...(nativeUpload
      ? {
          streaming_url: `${hyperbeamBaseUrl()}/${encodeDataPath(String(claimId))}`,
          download_url: `${hyperbeamBaseUrl()}/${encodeDataPath(String(claimId))}`,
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

function claimOutpoint(txid: any, nout: any): string | null {
  if (!txid && txid !== 0) return null;
  if (nout === undefined || nout === null || nout === '') return null;
  return `${txid}:${nout}`;
}

function cacheReadClaim(result: any): any {
  if (Array.isArray(result?.items) && result.items.length) return result.items[0];
  if (Array.isArray(result?.claims) && result.claims.length) return result.claims[0];
  return result;
}

// Maps a store claim/channel evidence message (hyphenated wire keys:
// claim-id, claim-name, txid, nout, sd-hash, value, public-key...) onto the
// SDK claim shape the UI expects.
function storeClaimFromHyperbeam(payload: any, channelPayload?: any, fallbackName?: string): any | null {
  if (!payload) return null;
  const claimId = value(payload, 'claim-id', 'claim_id');
  if (!isClaimId(claimId)) return null;

  const name = value(payload, 'claim-name', 'claim_name', 'name') || fallbackName;
  const txid = value(payload, 'txid');
  const nout = value(payload, 'nout');
  const outpoint = claimOutpoint(txid, nout);
  const claimValue = isObject(value(payload, 'value')) ? value(payload, 'value') : {};
  const source = isObject(value(claimValue, 'source')) ? value(claimValue, 'source') : {};
  const sdHash = value(payload, 'sd-hash', 'sd_hash') || value(source, 'sd_hash', 'sd-hash');
  const mediaType = value(source, 'media_type', 'media-type');
  const isChannel = Boolean(value(payload, 'public-key', 'public_key')) || String(name || '').startsWith('@');
  const signingChannel = !isChannel && channelPayload ? storeClaimFromHyperbeam(channelPayload) : undefined;
  const mediaUrl = !isChannel ? hyperbeamMediaUrl(outpoint, sdHash) : '';
  const url = name ? claimUrl(String(name), String(claimId)) : undefined;
  const thumbnail = value(claimValue, 'thumbnail');

  return compactParams({
    address: value(payload, 'address'),
    amount: value(payload, 'amount'),
    claim_id: String(claimId),
    claim_op: value(payload, 'claim-op', 'claim_op'),
    name,
    txid,
    nout,
    ...(outpoint ? { outpoint, immutable_id: outpoint, immutable_store_path: `odysee/outpoint/${outpoint}` } : {}),
    type: 'claim',
    value_type: value(payload, 'value-type', 'value_type') || (isChannel ? 'channel' : 'stream'),
    canonical_url: value(payload, 'canonical-url', 'canonical_url') || url,
    permanent_url: value(payload, 'permanent-url', 'permanent_url') || url,
    short_url: value(payload, 'short-url', 'short_url') || url,
    height: value(payload, 'height'),
    timestamp: value(payload, 'timestamp'),
    confirmations: toNumber(value(payload, 'confirmations'), 1),
    meta: normalizeHyperbeamClaimMeta(isObject(value(payload, 'meta')) ? value(payload, 'meta') : {}),
    is_channel_signature_valid: signingChannel ? true : undefined,
    signing_channel: signingChannel,
    ...(mediaUrl ? { streaming_url: mediaUrl, download_url: mediaUrl } : {}),
    value: compactParams({
      ...claimValue,
      title: value(claimValue, 'title'),
      description: value(claimValue, 'description'),
      thumbnail: typeof thumbnail === 'string' ? { url: thumbnail } : thumbnail,
      tags: value(claimValue, 'tags'),
      release_time: value(claimValue, 'release_time', 'release-time'),
      stream_type:
        value(claimValue, 'stream_type', 'stream-type') ||
        streamTypeFromMediaType(mediaType) ||
        (value(claimValue, 'video') ? 'video' : value(claimValue, 'audio') ? 'audio' : undefined),
      ...(sdHash || Object.keys(source).length
        ? {
            source: compactParams({
              ...source,
              sd_hash: sdHash,
              media_type: mediaType,
              size: value(source, 'size', 'byte-size', 'byte_size'),
            }),
          }
        : {}),
    }),
  });
}

function playbackPayloadFromStoreStream(payload: any): any | null {
  if (!payload) return null;
  const claimValue = isObject(value(payload, 'value')) ? value(payload, 'value') : {};
  const source = isObject(value(claimValue, 'source')) ? value(claimValue, 'source') : {};
  const txid = value(payload, 'txid');
  const nout = value(payload, 'nout');
  const outpoint = value(payload, 'outpoint') || claimOutpoint(txid, nout);
  const sdHash = value(payload, 'sd-hash', 'sd_hash') || value(source, 'sd_hash', 'sd-hash');
  const mediaUrl = hyperbeamMediaUrl(outpoint, sdHash);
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

function channelFromHyperbeam(channel: any): HyperbeamChannel {
  const channelValue = channel.value || {};
  const thumbnail = value(channel, 'thumbnail') || channelValue.thumbnail;
  const cover = value(channel, 'cover') || channelValue.cover;
  const claimId = value(channel, 'claim-id', 'claim_id');
  const name = value(channel, 'claim-name', 'claim_name', 'name');
  const fallbackUrl = name && claimId ? claimUrl(String(name), String(claimId)) : undefined;

  return compactParams({
    ...channel.source,
    claim_id: claimId,
    name,
    permanent_url: value(channel, 'permanent-url', 'permanent_url') || fallbackUrl,
    canonical_url: value(channel, 'canonical-url', 'canonical_url') || fallbackUrl,
    short_url: value(channel, 'short-url', 'short_url') || fallbackUrl,
    value: compactParams({
      ...channelValue,
      title: value(channel, 'title') || channelValue.title,
      description: value(channel, 'description') || channelValue.description,
      thumbnail: typeof thumbnail === 'string' ? { url: thumbnail } : thumbnail,
      cover: typeof cover === 'string' ? { url: cover } : cover,
    }),
    hyperbeam_signature_valid: value(channel, 'signature-valid'),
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

// --- Generic-path upload/read-by-id support (ported from bhavyagor/auth-upload) ---

async function fetchHyperbeamImmutableResolve(uri: string, immutableSigningChannelId?: string): Promise<any | null> {
  const immutableId = immutableRouteIdFromUri(uri);
  if (!immutableId) return null;

  // A token route (lbry://out_.../immutable_...) has no real claim name to
  // compare against; only enforce the name when the uri carries one.
  let name;
  try {
    const parsed = parseURI(uri);
    name = parsed.streamName || parsed.claimName;
  } catch {}
  if (name && immutableIdFromRouteToken(String(name))) name = undefined;
  // Friendly name#root links are logical upload routes. immutable_<ID>
  // routes and playlist item IDs always read that exact version.
  if (name && isNativeMessageId(immutableId)) {
    const root = await fetchNativeUploadRevisionItem(immutableId);
    if (root && !root.revision_of && root.name === name) {
      const paths = await fetchHyperbeamQueryPaths({ schema: NATIVE_UPLOAD_SCHEMA, 'data-id': root.data_id });
      const items = (
        await Promise.all(
          [...new Set([...paths, ...uploadVersionHints(uploadWriteKey(root))])].map(fetchNativeUploadRevisionItem)
        )
      ).filter((item): item is NativeUploadRevision => Boolean(item));
      return resolveNativeUploadTip(latestNativeUploadRevision(root, items));
    }
  }
  return resolveImmutableClaimById(immutableId, name, immutableSigningChannelId);
}

// Read a record by its immutable/store id and build a claim. Shared by the
// immutable-id route and the upload name bridge.
async function resolveImmutableClaimById(
  immutableId: string,
  name?: string,
  immutableSigningChannelId?: string
): Promise<any | null> {
  const result = await fetchCachedImmutableJsonOrNull(immutableId).then(responsePayload);
  if (isContentRestriction(result)) {
    return contentRestrictionClaim(immutableUri(immutableId) || `lbry://immutable_${immutableId}`, result, immutableId);
  }
  const payload = storePayload(result);
  const canonicalImmutableId = lbryClaimCommitmentId(payload) || immutableId;
  if (value(payload, 'schema') === NATIVE_PROFILE_SCHEMA) return exactProfileRevision(canonicalImmutableId);
  const decodedClaim = decodeClaimMetadata(payload);
  const nativeSigningChannelId = value(payload, 'channel-id', 'channel_id');
  const signingChannelId = immutableSigningChannelId || nativeSigningChannelId || decodedClaim?.signedChannelId;
  const isNativeRecord =
    isNativeMessageId(canonicalImmutableId) && !hasLbryOutpointCommitment(payload, canonicalImmutableId);
  const nativeRecord = isNativeRecord
    ? await fetchVerifiedNativeMessage(canonicalImmutableId, payload).catch(() => null)
    : null;
  if (isNativeRecord && !nativeRecord) return null;
  // A revision is an exact snapshot. Verify its ancestry, but never query a
  // later head to replace an exact ID (including an old playlist item).
  if (
    isNativeRecord &&
    nativeRecord &&
    value(payload, 'schema') === NATIVE_UPLOAD_SCHEMA &&
    value(payload, 'type') === 'upload'
  ) {
    const version = await fetchNativeUploadRevisionItem(canonicalImmutableId);
    if (version?.revision_of) {
      const root = await fetchNativeUploadRevisionItem(version.revision_of);
      if (!root || root.revision_of || root.hyperbeam_owner !== version.hyperbeam_owner) return null;
      const revisions = [version];
      let ancestor = version;
      const visited = new Set<string>();
      while (Number(ancestor.revision) > 1) {
        const previous = String(ancestor.previous_version || '');
        if (!previous || visited.has(previous)) return null;
        visited.add(previous);
        // New revisions link exact IDs. Legacy UUID predecessors use exact
        // query only to locate their independently verified message.
        const ids = isNativeMessageId(previous)
          ? [previous]
          : await fetchHyperbeamQueryPaths({ schema: NATIVE_UPLOAD_SCHEMA, 'version-ref': previous });
        const candidates = uniqueNativeUploadVersions(
          (await Promise.all(ids.map(fetchNativeUploadRevisionItem))).filter((item): item is NativeUploadRevision =>
            Boolean(item && isNextNativeUploadRevision(root, item, ancestor))
          )
        );
        if (candidates.length !== 1) return null;
        ancestor = candidates[0];
        revisions.push(ancestor);
      }
      const tip = latestNativeUploadRevision(root, revisions);
      if (tip.version_ref !== version.version_ref || tip.revision !== version.revision || tip.state === 'deleted')
        return null;
      const original = await resolveImmutableClaimById(String(root.record_id));
      if (!original) return null;
      const logicalUri = `lbry://${root.name}#${root.record_id}`;
      return {
        ...overlayNativeUploadTip(original, tip),
        immutable_id: canonicalImmutableId,
        canonical_url: logicalUri,
        permanent_url: logicalUri,
        short_url: logicalUri,
        hyperbeam: { ...original.hyperbeam, 'record-id': root.record_id, immutable_id: canonicalImmutableId },
      };
    }
  }
  let signingChannel = signingChannelId
    ? await fetchCachedImmutableChannelJsonOrNull(signingChannelId)
        .then(responsePayload)
        .catch(() => null)
    : null;
  if (isNativeRecord && nativeSigningChannelId && signingChannel) {
    const profile = await fetchVerifiedNativeMessage(String(nativeSigningChannelId), storePayload(signingChannel));
    if (
      !nativeRecord ||
      !profile ||
      nativeRecord.owner !== profile.owner ||
      value(profile.payload, 'type') !== 'channel'
    ) {
      signingChannel = null;
    }
  }
  const claim = await withCompatibilityDate(
    immutableClaimFromHyperbeam(result, canonicalImmutableId, signingChannel, decodedClaim, name, signingChannelId)
  );
  if (!claim) return null;

  if (name && claim.name !== name) return null;
  if (!nativeRecord) return claim;
  const uploadMessage =
    value(payload, 'schema') === NATIVE_UPLOAD_SCHEMA
      ? await fetchVerifiedNativeMessage(canonicalImmutableId)
      : nativeRecord;
  const upload =
    uploadMessage && normalizeNativeUploadRevision(uploadMessage.payload, canonicalImmutableId, nativeRecord.owner);
  const revisedClaim = upload ? overlayNativeUploadTip(claim, upload) : claim;
  const activeOwner = await activeHyperbeamAccountOwner();
  return {
    ...revisedClaim,
    is_my_output: Boolean(activeOwner && activeOwner === nativeRecord.owner),
    hyperbeam: {
      ...revisedClaim.hyperbeam,
      owner: nativeRecord.owner,
      committers: nativeRecord.committers,
      commitment_verification: 'verified',
    },
  };
}

function lbryClaimCommitmentId(payload: any): string | null {
  return lbryEvidenceCommitmentId(payload, 'claim');
}

// Pre-2019 claims may have no release time in their verified claim bytes. The
// compatibility timestamp is display metadata only and stays outside the
// immutable evidence object served by the claim path.
async function withCompatibilityDate(claim: any): Promise<any> {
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
  const claimId = claim.claim_id;
  if (!isClaimId(claimId)) return { ...claim, value: claimValue };

  const meta = storePayload(
    await fetchCachedStoreJsonOrNull(storePath('odysee/claim-meta', String(claimId))).catch(() => null)
  );
  const timestamp = toNumber(value(meta || {}, 'timestamp'), 0);
  if (!timestamp) return { ...claim, value: claimValue };

  return {
    ...claim,
    value: claimValue,
    timestamp,
    meta: { ...claim.meta, creation_timestamp: timestamp },
  };
}

function fetchCachedImmutableJsonOrNull(id: string): Promise<any | null> {
  return cachedNativeRead(
    storeReadCache,
    `immutable:${id}`,
    () => fetchImmutableJsonOrNull(id),
    HYPERBEAM_READ_CACHE_MS
  );
}

export async function fetchVerifiedNativeMessage<T extends Record<string, any> = Record<string, any>>(
  messageId: string,
  knownPayload?: T | null
): Promise<VerifiedNativeMessage<T> | null> {
  return verifyNativeMessage<T>(
    messageId,
    {
      loadPayload: async (id) => storePayload(await fetchImmutableBundleOrNull(id)) as T | null,
      verifyCommitment: fetchNativeMessageCommitmentVerification,
      loadCommitter: fetchNativeMessageCommitter,
    },
    knownPayload
  );
}

// A reference delegates /verify to its current value. Give message@1.0
// the exact record and just its selected commitment as the subject.
async function fetchVerifiedReference(id: string): Promise<VerifiedNativeMessage | null> {
  const base = hyperbeamBaseUrl();
  if (!base || !isNativeMessageId(id)) return null;
  const response = await fetch(`${base}/${hyperbeamStoreReadPath(id)}&accept-bundle=true`, {
    headers: { accept: 'application/json' },
    signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
  });
  if (!response.ok) return null;
  const record = await response.json();
  const commitment = record.commitments?.[id];
  if (record.device !== REFERENCE_DEVICE || !commitment?.committer) return null;
  record.commitments = { [id]: commitment };
  return verifyNativeMessage(id, {
    loadPayload: async () => record,
    loadCommitter: async () => commitment.committer,
    verifyCommitment: async () => {
      const result = await fetch(`${base}/~message@1.0/verify`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ 'message-subject': 'record', record, ids: id }),
        signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
      });
      return result.ok && String((await result.json()).body) === 'true';
    },
  });
}

async function fetchNativeMessageCommitmentVerification(messageId: string): Promise<boolean> {
  const baseUrl = hyperbeamBaseUrl();
  if (!baseUrl) return false;

  try {
    const encodedId = encodeURIComponent(messageId);
    const response = await fetch(`${baseUrl}/${CACHE_DEVICE}/read/verify?read=${encodedId}&ids=${encodedId}`, {
      method: 'GET',
      credentials: hyperbeamFetchCredentials(baseUrl),
      headers: { accept: 'application/json' },
      signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const parsed = parseDeviceJson(await response.text());
    const result = isObject(parsed) ? value(parsed, 'body', 'result', 'value') : parsed;
    return (
      result === true ||
      String(result || '')
        .trim()
        .toLowerCase() === 'true'
    );
  } catch {
    return false;
  }
}

async function fetchNativeMessageCommitter(messageId: string): Promise<string | null> {
  const baseUrl = hyperbeamBaseUrl();
  if (!baseUrl) return null;

  try {
    const encodedId = encodeURIComponent(messageId);
    // Bind authority to the exact verified commitment named by the query
    // path. `/<id>/committers/1` is shorter, but byte-identical messages may
    // be co-signed and share a stored content group; selecting the first
    // group committer could then attribute a record to the wrong owner.
    const response = await fetch(
      `${baseUrl}/${CACHE_DEVICE}/read?read=${encodedId}/commitments/${encodedId}/committer`,
      {
        method: 'GET',
        credentials: hyperbeamFetchCredentials(baseUrl),
        headers: { accept: 'application/json' },
        signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
      }
    );
    if (!response.ok) return null;
    const text = await response.text();
    const parsed = parseDeviceJson(text);
    const committer =
      (isObject(parsed) && value(parsed, 'committer', 'owner', 'body')) || (typeof parsed === 'string' ? parsed : text);
    const normalized = String(committer || '')
      .replace(/^"|"$/g, '')
      .trim();
    return normalized && normalized.length <= 1024 ? normalized : null;
  } catch {
    return null;
  }
}

function playbackPayloadFromUploadClaim(claim: any): any | null {
  if (!claim) return null;

  const source = claim.value?.source || {};
  const hyperbeam = claim.hyperbeam || {};
  const dataId = value(hyperbeam, 'data-id', 'data_id') || value(source, 'sd_hash', 'sd-hash', 'source');
  const recordId = value(hyperbeam, 'record-id', 'record_id') || value(claim, 'claim_id', 'claim-id');
  const explicitMediaUrl = absoluteHyperbeamUrl(claim.streaming_url || claim.download_url || source.url);
  const mediaUrl =
    explicitMediaUrl ||
    (recordId ? `${hyperbeamBaseUrl()}/${encodeDataPath(String(recordId))}` : '') ||
    (dataId ? `${hyperbeamBaseUrl()}/${encodeDataPath(String(dataId))}` : '');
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
  decodedClaim?: DecodedClaimMetadata | null,
  fallbackName?: string,
  immutableSigningChannelId?: string
): any | null {
  const payload = storePayload(result);
  if (!payload) return null;

  const immutableOutpoint = outpointParts(immutableId);
  const claimMetadata = decodedClaim || decodeClaimMetadata(payload);
  const decodedValue: Record<string, any> = claimMetadata?.value || {};
  const decodedSource: Record<string, any> = isObject(decodedValue.source) ? decodedValue.source : {};
  const channelPayload = storePayload(channelResult);
  const channelSourceClaim = channelPayload
    ? storeClaimFromHyperbeam(channelPayload) || sdkClaimFromHyperbeam(channelPayload) || channelPayload
    : null;
  const decodedChannelValue = channelPayload ? decodeClaimMetadata(channelPayload)?.value : null;
  const channelClaim0 = channelPayload
    ? normalizeHyperbeamChannelClaim({
        ...channelSourceClaim,
        value: {
          ...(isObject(decodedChannelValue) ? decodedChannelValue : {}),
          ...(isObject(channelSourceClaim?.value) ? channelSourceClaim.value : {}),
        },
      })
    : null;
  const channelImmutableId =
    lbryEvidenceCommitmentId(channelPayload, 'channel') ||
    (isStandaloneImmutableId(immutableSigningChannelId) ? immutableSigningChannelId : null) ||
    value(channelClaim0, 'immutable_id', 'immutable-id', 'outpoint');
  const channelImmutableUri = immutableUri(channelImmutableId);
  const channelName = channelClaim0 && channelClaimName(value(channelClaim0, 'name', 'claim-name', 'claim_name'));
  const channelNativeUri = nativeChannelUri(channelName, channelImmutableId);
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
          canonical_url: channelNativeUri || channelImmutableUri || channelClaim0.canonical_url,
          permanent_url: channelNativeUri || channelImmutableUri || channelClaim0.permanent_url,
          short_url: channelNativeUri || channelImmutableUri || channelClaim0.short_url,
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
  // Keeping output zero here makes wrapped legacy evidence use the verified
  // `odysee/media/stream-id/<txid>:0` store route, not its evidence-message ID.
  const { txid, nout } = resolveHyperbeamPayloadOutpoint(
    value(payload, 'txid'),
    value(payload, 'nout'),
    immutableOutpoint
  );
  const device = value(payload, 'device');
  const isNativeChannelProfile = value(payload, 'type') === 'channel';
  const isChannelEvidence = Boolean(value(payload, 'public-key', 'public_key'));
  const outpoint =
    typeof txid === 'string' && (typeof nout === 'number' || typeof nout === 'string') ? `${txid}:${nout}` : null;
  const storeId = immutableId || outpoint || value(payload, 'id') || sourceClaimId;
  if (!storeId) return null;
  const frontendClaimId = sourceClaimId || String(storeId);
  const routeClaimId = webSafeImmutableId(storeId);

  const decodedTitle = value(decodedValue, 'title');
  const rawName =
    fallbackName ||
    value(payload, 'claim-name', 'claim_name', 'name') ||
    value(claim, 'name') ||
    slugFromText(decodedTitle);
  const name = isNativeChannelProfile
    ? channelClaimName(rawName || `store-${String(storeId).slice(0, 8)}`)
    : safeClaimName(rawName || `store-${String(storeId).slice(0, 8)}`);
  const title = value(existingValue, 'title') || value(payload, 'title') || decodedTitle || rawName || name;
  const description =
    value(existingValue, 'description') || value(payload, 'description') || value(decodedValue, 'description') || '';
  const sdHash =
    value(payload, 'sd_hash', 'sd-hash') ||
    value(payloadSource, 'sd_hash', 'sd-hash') ||
    value(valueSource, 'sd_hash', 'sd-hash') ||
    value(decodedSource, 'sd_hash', 'sd-hash');
  const payloadContentType = value(payload, 'content-type');
  const mediaType =
    value(payload, 'media_type', 'media-type') ||
    value(payloadSource, 'media_type', 'media-type') ||
    value(valueSource, 'media_type', 'media-type') ||
    value(decodedSource, 'media_type', 'media-type') ||
    (isMediaContentType(payloadContentType) ? payloadContentType : undefined) ||
    // A native upload message carries a field named `content-type`, which the
    // node shadows with the multipart/form-data response header whenever the
    // message has a list field; recover the real media type from the stored
    // file name in that case.
    mediaTypeFromFileName(value(payload, 'filename', 'file-name', 'file_name')) ||
    (device === 'lbry-stream@1.0' && sdHash ? 'video/mp4' : undefined);
  const explicitMediaUrl = absoluteHyperbeamUrl(
    value(payload, 'streaming_url', 'streaming-url', 'download_url', 'download-url') ||
      value(payloadSource, 'url') ||
      value(valueSource, 'url')
  );
  const directMediaUrl =
    !String(storeId).includes(':') && isMediaContentType(mediaType)
      ? `${hyperbeamBaseUrl()}/${encodeDataPath(storeId)}`
      : '';
  const mediaUrl = explicitMediaUrl || hyperbeamMediaUrl(outpoint, sdHash) || directMediaUrl;
  const immutableCanonicalUrl = immutableUri(storeId);
  const nativeChannelCanonicalUrl = isNativeChannelProfile ? nativeChannelUri(name, storeId) : undefined;
  const canonicalUrl =
    nativeChannelCanonicalUrl ||
    immutableCanonicalUrl ||
    value(claim, 'canonical_url', 'canonical-url') ||
    value(payload, 'canonical_url', 'canonical-url') ||
    claimUrl(name, routeClaimId);
  const permanentUrl =
    nativeChannelCanonicalUrl ||
    immutableCanonicalUrl ||
    value(claim, 'permanent_url', 'permanent-url') ||
    value(payload, 'permanent_url', 'permanent-url') ||
    claimUrl(name, routeClaimId);
  const valueType =
    value(claim, 'value_type', 'value-type') ||
    value(payload, 'value_type', 'value-type') ||
    (isNativeChannelProfile || isChannelEvidence || device === 'lbry-channel@1.0' || device === 'odysee-channel@1.0'
      ? 'channel'
      : 'stream');
  const sourceName =
    value(payloadSource, 'name') ||
    value(valueSource, 'name') ||
    value(decodedSource, 'name') ||
    value(payload, 'filename') ||
    (mediaType === 'video/mp4' ? `${name}.mp4` : undefined);
  const signingChannel =
    channelClaim &&
    (!claimMetadata?.signedChannelId || value(channelClaim, 'claim_id', 'claim-id') === claimMetadata.signedChannelId)
      ? channelClaim
      : undefined;

  return compactParams({
    ...(isNativeChannelProfile ? {} : claim),
    address: value(claim, 'address') || '',
    amount: value(claim, 'amount') || '0',
    claim_id: frontendClaimId,
    claim_op: value(claim, 'claim_op', 'claim-op') || 'create',
    claim_sequence: toNumber(value(claim, 'claim_sequence', 'claim-sequence'), 1),
    immutable_id: String(storeId),
    txid: txid || (isNativeMessageId(storeId) ? String(storeId) : undefined),
    nout: nout ?? (isNativeMessageId(storeId) ? 0 : undefined),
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
    streaming_url: mediaUrl || value(claim, 'streaming_url', 'streaming-url'),
    download_url: mediaUrl || value(claim, 'download_url', 'download-url'),
    value: compactParams({
      ...existingValue,
      title,
      description,
      thumbnail: thumbnailObject(
        value(existingValue, 'thumbnail') ||
          value(payload, 'thumbnail', 'thumbnail-url', 'thumbnail_url') ||
          value(decodedValue, 'thumbnail'),
        mediaUrl,
        mediaType
      ),
      cover: thumbnailObject(
        value(existingValue, 'cover') || value(payload, 'cover') || value(decodedValue, 'cover'),
        '',
        undefined
      ),
      stream_type:
        value(existingValue, 'stream_type', 'stream-type') ||
        value(decodedValue, 'stream_type', 'stream-type') ||
        streamTypeFromMediaType(mediaType),
      tags: value(existingValue, 'tags') || value(decodedValue, 'tags'),
      license: value(existingValue, 'license') || value(payload, 'license') || value(decodedValue, 'license'),
      release_time:
        value(existingValue, 'release_time', 'release-time') ||
        value(payload, 'release-time', 'release_time') ||
        value(decodedValue, 'release_time', 'release-time'),
      video: value(existingValue, 'video') || value(decodedValue, 'video') || nativeMediaValue(payload, 'video'),
      audio: value(existingValue, 'audio') || value(decodedValue, 'audio') || nativeMediaValue(payload, 'audio'),
      source: compactParams({
        ...payloadSource,
        ...valueSource,
        sd_hash: sdHash,
        media_type: mediaType,
        name: sourceName,
        size:
          value(payloadSource, 'size') ||
          value(valueSource, 'size') ||
          value(decodedSource, 'size') ||
          value(payload, 'byte-size', 'source-size'),
        hash: value(payloadSource, 'hash') || value(valueSource, 'hash') || value(decodedSource, 'hash'),
        url: mediaUrl || value(payloadSource, 'url') || value(valueSource, 'url'),
      }),
    }),
    hyperbeam: compactParams({
      ...(isObject(value(claim, 'hyperbeam')) ? value(claim, 'hyperbeam') : {}),
      immutable_id: String(storeId),
      'immutable-id': String(storeId),
      'store-path': `/${encodeDataPath(String(storeId))}`,
      'source-claim-id': sourceClaimId,
      txid,
      nout,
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

async function fetchStoreJsonOrNull(path: string, preferJson: boolean = true): Promise<any | null> {
  const baseUrl = hyperbeamBaseUrl();
  if (!baseUrl) return null;
  if (!allowHyperbeamCompatibilityReads() && isCompatibilityStorePath(path)) return null;

  // JSON is preferred for browser hydration because cross-origin credentialed
  // requests cannot rely on wildcard-exposed custom response headers. The
  // node response still includes the evidence bytes and commitments. Native
  // multipart remains available to callers that explicitly request it.
  const cacheReadTarget = longCacheReadTarget(path);
  const url = cacheReadTarget
    ? `${buildDeviceUrl(baseUrl, `${CACHE_DEVICE}/read`)}?accept-bundle=true`
    : `${buildDeviceUrl(baseUrl, path)}${path.includes('?') ? '&' : '?'}accept-bundle=true`;
  try {
    const response = await fetch(url, {
      method: cacheReadTarget ? 'POST' : 'GET',
      headers: {
        ...(preferJson ? { accept: 'application/json' } : {}),
        ...(cacheReadTarget ? { 'content-type': 'application/json' } : {}),
      },
      ...(cacheReadTarget ? { body: JSON.stringify({ read: cacheReadTarget }) } : {}),
      signal: timeoutSignal(HYPERBEAM_TIMEOUT_MS),
    });
    const parsed = await parseStoreResponse(response);
    if (response.ok) return parsed;
    return normalizeContentRestrictionResponse(parsed, response.status);
  } catch {
    return null;
  }
}

function longCacheReadTarget(path: string): string | null {
  const prefix = `${CACHE_DEVICE}/read?`;
  if (path.length < 4_096 || !path.startsWith(prefix)) return null;
  return new URLSearchParams(path.slice(prefix.length)).get('read');
}

function fetchCachedStoreJsonOrNull(path: string, preferJson: boolean = true): Promise<any | null> {
  const key = `store:${preferJson ? 'json' : 'native'}:${path}`;
  return cachedNativeRead(storeReadCache, key, () => fetchStoreJsonOrNull(path, preferJson), HYPERBEAM_READ_CACHE_MS);
}

// Stock HyperBEAM does not resolve bare store paths; arbitrary store paths
// are served by the cache device (`~cache@1.0/read?read=<path>`), the same
// shape hb_store_remote_node uses. Every odysee/* read builds its request
// path here, so a node-side bare-path surface would be a one-line change.
export function hyperbeamStoreReadPath(path: string): string {
  return `${CACHE_DEVICE}/read?read=${encodeURIComponent(path)}`;
}

function storePath(prefix: string, value: string): string {
  return hyperbeamStoreReadPath(`${prefix}/${value}`);
}

function isCompatibilityStorePath(path: string): boolean {
  const readPrefix = `${CACHE_DEVICE}/read?read=`;
  const targetPath = path.startsWith(readPrefix) ? decodeURIComponent(path.slice(readPrefix.length)) : path;
  return [
    'odysee/claim/',
    'odysee/claim-id/',
    'odysee/channel/',
    'odysee/stream/',
    'odysee/stream-id/',
    'odysee/outpoint/',
    'odysee/transaction/',
    'odysee/descriptor/',
    'odysee/blob/',
    'odysee/media/stream-id/',
  ].some((prefix) => targetPath.startsWith(prefix));
}

function encodeDataPath(id: string): string {
  return id
    .split('/')
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join('/');
}

function absoluteHyperbeamUrl(url: any): string {
  if (typeof url !== 'string' || !url) return '';
  if (/^https?:\/\//.test(url)) return url;
  const baseUrl = hyperbeamBaseUrl();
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

async function parseStoreResponse(response: Response): Promise<any> {
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const headers = responseHeadersObject(response);
    const parsed = parseDeviceJson(await response.text());
    return isObject(parsed) ? { ...headers, ...parsed } : { ...headers, body: parsed };
  }

  const body = new Uint8Array(await response.arrayBuffer());
  const headers = responseHeadersObject(response);
  if (contentType.includes('multipart/form-data')) {
    return {
      ...headers,
      ...parseMultipartBytes(body, contentType),
    };
  }

  return {
    ...headers,
    body: new TextDecoder().decode(body),
  };
}

// Browsers decode response headers as latin-1, but flat store messages
// carry UTF-8 field values in headers; reinterpret when the bytes are
// valid UTF-8.
function decodeHeaderUtf8(value: string): string {
  if (!/[\x80-\xff]/.test(value)) return value;
  try {
    const bytes = Uint8Array.from(value, (char) => char.charCodeAt(0) & 0xff);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return value;
  }
}

function responseHeadersObject(response: Response): Record<string, any> {
  const headers: Record<string, any> = {};
  response.headers.forEach((value, key) => {
    headers[key] = decodeHeaderUtf8(value);
  });
  const types = parseAoTypesValue(headers['ao-types']);
  for (const [key, type] of Object.entries(types)) {
    if (key !== '.' && headers[key] !== undefined) headers[key] = decodeAoTypedValue(type, headers[key]);
  }
  return headers;
}

const BINARY_PART_NAMES = new Set(['claim', 'claim-envelope', 'raw-transaction']);

function parseMultipartBytes(body: Uint8Array, contentType: string): Record<string, any> {
  const boundary = contentType.match(/boundary="?([^";]+)"?/i)?.[1];
  if (!boundary) return { body: new TextDecoder().decode(body) };

  const text = bytesToBinaryString(body);
  const result: Record<string, any> = {};
  for (const segment of text.split(`--${boundary}`)) {
    // Sub-message parts (e.g. `value`, `value/source`) are header-only and have
    // no `\r\n\r\n` body separator; blob parts (`claim`, `raw-transaction`) do.
    const separator = segment.indexOf('\r\n\r\n');
    const rawHeaders = separator === -1 ? segment : segment.slice(0, separator);
    const name = rawHeaders.match(/name="([^"]+)"/i)?.[1];
    if (!name) {
      // Flat messages with a scalar root body (comments are the important
      // example) encode it as an unnamed `content-disposition: inline` part.
      // Dropping this part makes the message verify but strips its content on
      // a cold read, so a newly-created comment disappears after refresh.
      if (separator !== -1 && /content-disposition:\s*inline/i.test(rawHeaders)) {
        const partBody = segment.slice(separator + 4).replace(/\r\n$/, '');
        result.body = latin1ToUtf8(partBody);
      }
      continue;
    }
    if (isBundleHousekeepingPart(name)) continue;

    const path = name.split('/').filter(Boolean);
    const fields = parsePartHeaderFields(rawHeaders);
    if (Object.keys(fields).length > 0) {
      // Scalar fields live in the part headers; reconstruct the nested object.
      Object.assign(ensureNestedObject(result, path), fields);
    } else if (separator !== -1) {
      // Known evidence parts stay hex. Other named bodies may simply be text
      // that could not fit in a header, such as a multiline description.
      const partBody = segment.slice(separator + 4).replace(/\r\n$/, '');
      const text = BINARY_PART_NAMES.has(path[path.length - 1]) ? null : utf8FromLatin1(partBody);
      setNestedValue(result, path, text === null ? latin1ToHex(partBody) : text);
    }
  }

  return arrayifyNumericMaps(result);
}

function isBundleHousekeepingPart(name: string): boolean {
  const segments = name.split('/');
  return segments.includes('commitments') || segments[segments.length - 1] === 'committed';
}

function parsePartHeaderFields(rawHeaders: string): Record<string, any> {
  const types = parseAoTypes(rawHeaders);
  const fields: Record<string, any> = {};
  for (const line of rawHeaders.split(/\r\n/)) {
    const separator = line.indexOf(':');
    if (separator === -1) continue;

    const key = line.slice(0, separator).trim().toLowerCase();
    const raw = line.slice(separator + 1).trim();
    if (!key || BUNDLE_META_HEADERS.has(key)) continue;

    // Header values are latin1 slices of the raw bytes; text fields must be
    // re-decoded as UTF-8 (e.g. accented titles) rather than left as mojibake.
    fields[key] = decodeAoTypedValue(types[key], latin1ToUtf8(raw));
  }
  return fields;
}

function latin1ToUtf8(value: string): string {
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) bytes[index] = value.charCodeAt(index) & 0xff;
  return new TextDecoder().decode(bytes);
}

function parseAoTypes(rawHeaders: string): Record<string, string> {
  const line = rawHeaders.match(/ao-types:\s*([^\r\n]+)/i)?.[1];
  return parseAoTypesValue(line);
}

// `ao-types` is a structured-field dictionary with one member per type, whose
// inner list holds the keys of that type:
// `atom=("complete"), integer=("category-count" "epoch-hour")`.
function parseAoTypesValue(value: any): Record<string, string> {
  if (typeof value !== 'string' || !value) return {};

  const types: Record<string, string> = {};
  for (const [, type, keys] of value.matchAll(/([a-z0-9_.-]+)\s*=\s*\(([^)]*)\)/gi)) {
    for (const [, key] of keys.matchAll(/"([^"]+)"/g)) types[key.toLowerCase()] = type.toLowerCase();
  }
  return types;
}

// A float is a decimal rounded to three places, with its exact IEEE 754
// bytes as a parameter: `1797101068.432;binary64="QdrHZYMboA4"`.
function decodeAoFloat(value: any): number {
  const [decimal, exact] = String(value).split(';binary64=');
  const bytes = exact ? base64UrlToBytes(exact.replace(/"/g, '')) : null;
  return bytes?.length === 8 ? new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0) : Number(decimal);
}

function decodeAoTypedValue(type: string | undefined, value: any): any {
  if (type === 'integer') return Number(value);
  if (type === 'float') return decodeAoFloat(value);
  if (type !== 'atom') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'undefined') return null;
  return value;
}

function ensureNestedObject(root: Record<string, any>, path: Array<string>): Record<string, any> {
  let current = root;
  for (const key of path) {
    if (typeof current[key] !== 'object' || current[key] === null) current[key] = {};
    current = current[key];
  }
  return current;
}

function setNestedValue(root: Record<string, any>, path: Array<string>, value: any): void {
  if (!path.length) return;
  const leaf = path[path.length - 1];
  ensureNestedObject(root, path.slice(0, -1))[leaf] = value;
}

function arrayifyNumericMaps(value: any): any {
  if (!isObject(value)) return value;

  const keys = Object.keys(value);
  const isSequential = keys.length > 0 && keys.every((key, index) => key === String(index + 1));
  if (isSequential) return keys.map((key) => arrayifyNumericMaps(value[key]));

  const result: Record<string, any> = {};
  for (const key of keys) result[key] = arrayifyNumericMaps(value[key]);
  return result;
}

function bytesToBinaryString(bytes: Uint8Array): string {
  let result = '';
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    result += String.fromCharCode(...bytes.slice(index, index + chunkSize));
  }
  return result;
}

function utf8FromLatin1(value: string): string | null {
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) bytes[index] = value.charCodeAt(index) & 0xff;

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function latin1ToHex(value: string): string {
  let hex = '';
  for (let index = 0; index < value.length; index += 1) {
    hex += (value.charCodeAt(index) & 0xff).toString(16).padStart(2, '0');
  }
  return hex;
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

function isContentRestriction(result: any): boolean {
  const payload = storePayload(result);
  return Boolean(payload && value(payload, 'content-restriction', 'content_restriction'));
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

function decodeClaimMetadata(payload: any): DecodedClaimMetadata | null {
  // Signing info can arrive as a decoded claim-envelope sub-map or as the
  // raw claim bytes (hex) whose envelope names the signing channel.
  const envelope = value(payload, 'claim-envelope', 'claim_envelope');
  const envelopeChannelId = isObject(envelope)
    ? value(envelope, 'channel-id', 'channel_id', 'signing-channel-id', 'signing_channel_id')
    : undefined;

  const claimHex = value(payload, 'claim', 'claim-envelope', 'claim_envelope', 'claim-value-hex', 'claim_value_hex');
  const bytes = hexToBytes(claimHex) || base64UrlToBytes(claimHex);
  if (!bytes) return isClaimId(envelopeChannelId) ? { signedChannelId: String(envelopeChannelId) } : null;

  try {
    const decodedEnvelope = claimEnvelope(bytes);
    return {
      signedChannelId:
        decodedEnvelope.signedChannelId || (isClaimId(envelopeChannelId) ? String(envelopeChannelId) : undefined),
      value: decodeLegacyChannelMetadata(decodedEnvelope.message),
    };
  } catch {
    return null;
  }
}

function decodeLegacyChannelMetadata(claim: Uint8Array): Record<string, any> | undefined {
  const channel = protoLengthField(claim, 2);
  if (!channel) return undefined;

  const title = protoStringField(claim, 8);
  const description = protoStringField(claim, 9);
  const thumbnail = protoImageField(claim, 10);
  const cover = protoImageField(channel, 4);
  return compactParams({
    title,
    description,
    thumbnail: thumbnail ? { url: thumbnail } : undefined,
    cover: cover ? { url: cover } : undefined,
  });
}

function protoImageField(message: Uint8Array, fieldNumber: number): string | undefined {
  const image = protoLengthField(message, fieldNumber);
  return image ? protoStringField(image, 5) || protoStringField(image, 1) : undefined;
}

function protoStringField(message: Uint8Array, fieldNumber: number): string | undefined {
  const bytes = protoLengthField(message, fieldNumber);
  return bytes ? new TextDecoder().decode(bytes) : undefined;
}

function protoLengthField(message: Uint8Array, fieldNumber: number): Uint8Array | undefined {
  let offset = 0;
  while (offset < message.length) {
    const key = readProtoVarint(message, offset);
    if (!key) return undefined;
    offset = key.offset;
    const number = key.value >>> 3;
    const wireType = key.value & 7;
    if (wireType === 0) {
      const item = readProtoVarint(message, offset);
      if (!item) return undefined;
      offset = item.offset;
    } else if (wireType === 1) {
      offset += 8;
    } else if (wireType === 2) {
      const size = readProtoVarint(message, offset);
      if (!size || size.offset + size.value > message.length) return undefined;
      const bytes = message.slice(size.offset, size.offset + size.value);
      if (number === fieldNumber) return bytes;
      offset = size.offset + size.value;
    } else if (wireType === 5) {
      offset += 4;
    } else {
      return undefined;
    }
  }
  return undefined;
}

function readProtoVarint(message: Uint8Array, start: number): { value: number; offset: number } | undefined {
  let value = 0;
  let shift = 0;
  let offset = start;
  while (offset < message.length && shift < 35) {
    const byte = message[offset++];
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value, offset };
    shift += 7;
  }
  return undefined;
}

function claimEnvelope(bytes: Uint8Array): { message: Uint8Array; signedChannelId?: string } {
  if (bytes[0] === 0 && bytes.length > 1) {
    return { message: bytes.slice(1) };
  }

  if (bytes[0] === 1 && bytes.length > 85) {
    return {
      signedChannelId: bytesToHex(Array.from(bytes.slice(1, 21)).reverse()),
      message: bytes.slice(85),
    };
  }

  return { message: bytes };
}

function hexToBytes(value: any): Uint8Array | null {
  if (typeof value !== 'string' || value.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(value)) return null;
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function base64UrlToBytes(value: any): Uint8Array | null {
  if (typeof value !== 'string' || !/^[0-9A-Za-z_-]+$/.test(value)) return null;
  try {
    const padded = value
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(Math.ceil(value.length / 4) * 4, '=');
    const decoded = atob(padded);
    return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

function bytesToHex(value: Uint8Array | Array<number>): string {
  return Array.from(value)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function safeClaimName(name: any): string {
  const cleaned = String(name || '')
    .replace(/^lbry:\/\//, '')
    .replace(/[ =&#:$@%?;/\\\n"<>%{}|^~[\]`]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return cleaned || 'store-object';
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

function isOutpointId(id: any): boolean {
  return /^[0-9a-f]{64}:[0-9]+$/i.test(String(id || ''));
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

function outpointParts(id: any): { txid: string; nout: number } | null {
  const match = String(id || '').match(/^([0-9a-f]{64}):([0-9]+)$/i);
  return match ? { txid: match[1], nout: Number(match[2]) } : null;
}

function webSafeImmutableId(id: any): string {
  const value = String(id || '');
  const outpoint = value.match(/^([0-9a-f]{64}):([0-9]+)$/i);
  return outpoint ? `out_${outpoint[1]}_${outpoint[2]}` : value;
}

function immutableUri(id: any): string | undefined {
  const text = String(id || '');
  const outpoint = text.match(/^([0-9a-f]{64}):([0-9]+)$/i);
  if (outpoint) return `lbry://out_${outpoint[1]}_${outpoint[2]}`;
  return isStandaloneImmutableId(text) ? `lbry://immutable_${text}` : undefined;
}

function immutableRouteIdFromUri(uri: string): string | null {
  // The /$/id/ web routes put the immutable token in name position
  // (lbry://out_<txid>_<nout>, lbry://immutable_<id>); accept those before
  // parseURI, which only models the token as a claim-id modifier.
  const nameToken = immutableIdFromRouteToken(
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

  const outpoint = modifier.match(/^out_([0-9a-f]{64})_([0-9]+)$/i);
  if (outpoint) return `${outpoint[1]}:${outpoint[2]}`;
  return isStandaloneImmutableId(modifier) ? String(modifier) : null;
}

function immutableIdFromRouteToken(token: string): string | null {
  const outpoint = token.match(/^out_([0-9a-f]{64})_([0-9]+)$/i);
  if (outpoint) return `${outpoint[1]}:${outpoint[2]}`;
  const immutable = token.match(/^immutable_([0-9A-Za-z_-]{41,128})$/);
  if (immutable) return immutable[1];
  return null;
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
  if (typeof value === 'string') return { url: value };
  return isObject(value) ? value : undefined;
}

function claimIdFromChannelUri(uri: string): string | null {
  const match = String(uri).match(/^lbry:\/\/@[^/]+#([0-9a-f]{40})$/i);
  return match ? match[1] : null;
}

// Decrypted legacy media is addressed through stream evidence so node policy
// can evaluate the claim and signing channel before bytes are returned.
function hyperbeamMediaUrl(outpoint: any, _sdHash: any): string {
  const baseUrl = hyperbeamBaseUrl();
  if (!baseUrl || !allowHyperbeamCompatibilityReads()) return '';

  if (isOutpointId(outpoint)) return `${baseUrl}/${storePath('odysee/media/stream-id', String(outpoint))}`;
  return '';
}

const BUNDLE_META_HEADERS = new Set([
  'content-disposition',
  'content-type',
  'ao-types',
  'content-digest',
  'signature',
  'signature-input',
]);

// Legacy outpoints read the store's immutable stream/outpoint routes; native
// immutable ids read the bare message store. `accept-bundle` inlines the
// node-decoded native `value` sub-message so the client reads `claim.value.*`
// the same way for legacy and native content.
async function fetchImmutableJsonOrNull(id: string): Promise<any | null> {
  if (isOutpointId(id)) {
    const stream = await fetchStoreJsonOrNull(storePath('odysee/stream-id', id));
    if (stream) return stream;
    return fetchStoreJsonOrNull(storePath('odysee/outpoint', id));
  }
  if (!isStandaloneImmutableId(id)) return null;
  return fetchStoreJsonOrNull(hyperbeamStoreReadPath(id));
}

function fetchImmutableBundleOrNull(id: string): Promise<any | null> {
  if (!isStandaloneImmutableId(id)) return Promise.resolve(null);
  return fetchStoreJsonOrNull(hyperbeamStoreReadPath(id), false);
}

function fetchCachedImmutableChannelJsonOrNull(id: string): Promise<any | null> {
  const key = `immutable-channel:${id}`;
  return cachedNativeRead(
    storeReadCache,
    key,
    () =>
      isOutpointId(id)
        ? (() => {
            const outpoint = outpointParts(id);
            return outpoint
              ? fetchStoreJsonOrNull(hyperbeamStoreReadPath(`odysee/claim-output/${outpoint.txid}/${outpoint.nout}`))
              : Promise.resolve(null);
          })()
        : isStandaloneImmutableId(id)
          ? fetchStoreJsonOrNull(hyperbeamStoreReadPath(id))
          : fetchStoreJsonOrNull(storePath('odysee/channel', id)),
    HYPERBEAM_READ_CACHE_MS
  );
}

function timeoutSignal(ms: number): AbortSignal | undefined {
  const timeout = typeof AbortSignal !== 'undefined' && (AbortSignal as any).timeout;
  return typeof timeout === 'function' ? timeout(ms) : undefined;
}
