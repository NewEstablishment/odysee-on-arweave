// The server's reads: what the page reads, the way the page reads it, for the
// metadata, oEmbed and RSS it renders. The page's own modules do the reading
// and checking. Its orchestration (`ui/util/hyperbeam.ts`) imports page
// aliases that Node cannot resolve, so the part the server needs is copied
// here under the same function names. Keep the two in step.
//
// The server trusts what the page trusts. A legacy claim is decoded from its
// transaction's bytes, whose TxID is recomputed, and a channel signature
// counts only if the channel's own key verifies it. The claim table and the
// search index only locate units. A native item counts only if its ANS-104
// signature verifies. A reference's head is chosen with the device's rules
// over the sets that the node's query device reports, and must be signed by
// the reference's authority. A node can withhold an item or a newer set, and
// the server then shows an older head; it cannot forge one. A read the node
// restricts shows nothing.
const { HYPERBEAM_BASE_URL, ODYSEE_HYPERBEAM_NODE_API, URL: SITE_URL } = require('../../config.cjs');
const { MATURE_TAGS } = require('../../ui/constants/tags.ts');
const {
  claimPath,
  claimPathParts,
  hyperbeamImmutableIdFromToken,
  hyperbeamImmutableIdFromUri,
  hyperbeamImmutableUri,
  hyperbeamImmutableWebPath,
} = require('../../ui/util/hyperbeam-route.ts');
const { hyperbeamStoreReadPath } = require('../../ui/util/hyperbeamRead.ts');
const {
  SEARCH_HEADERS,
  SEARCH_PATH,
  fetchSearchPage,
  hyperbeamClaimSearchRequest,
  readSearchPage,
} = require('../../ui/util/hyperbeamSearch.ts');
const { readClaim, readSigningChannel, readTransaction, transactionClaims } = require('../../ui/util/lbryUnits.ts');
const { decodeClaim } = require('../../ui/util/lbryV1.ts');
const { normalizeNativeChannel } = require('../../ui/util/nativeChannels.ts');
const { committerUri, verifyNativeMessage } = require('../../ui/util/nativeMessageVerification.ts');
const {
  REFERENCE_DEVICE,
  normalizeReferenceMessage,
  referenceAuthority,
  referenceQueryPage,
  referenceSetsQuery,
  referenceSigner,
  selectReferenceSet,
} = require('../../ui/util/nativeReferences.ts');
const {
  NATIVE_UPLOAD_TYPES,
  nativeUploadDescription,
  normalizeNativeUpload,
} = require('../../ui/util/nativeUploads.ts');
const { buildURI, isNameValid, parseURI } = require('./lbryURI');

const TIMEOUT_MS = 15000;
const QUERY_DEVICE = '~query@1.0';
const LEGACY_UNSET_RELEASE_TIME = 2_147_483_647;

// The node this server forwards the page's node requests to.
function nodeBase() {
  return String(HYPERBEAM_BASE_URL || ODYSEE_HYPERBEAM_NODE_API || '').replace(/\/+$/, '');
}

// A page's node is the origin that served it, so links name this site and
// never the node behind it (`hyperbeamNodeForward.js`).
function siteBase() {
  return String(SITE_URL || '').replace(/\/+$/, '');
}

// ── Resolve ─────────────────────────────────────────────────────────────────
// `fetchHyperbeamResolve`: every uri resolves through reads by ID.

async function resolve(params) {
  const source = params?.urls || params?.uris || params?.url || params?.uri;
  const urls = (Array.isArray(source) ? source : [source]).filter(Boolean);
  const entries = await Promise.all(
    urls.map(async (uri) => [uri, await resolveStoreClaimForUri(uri).catch(() => null)])
  );
  return Object.fromEntries(
    entries.map(([uri, claim]) => [
      uri,
      claim || { error: { code: 'NOT_FOUND', message: `No claim was found for ${uri}` } },
    ])
  );
}

async function resolveStoreClaimForUri(uri) {
  let parsed;
  try {
    parsed = parseURI(uri);
  } catch {}
  const nativeChannelLink = parsed?.streamName && isAoId(parsed.channelClaimId);
  const immutableId = immutableRouteIdFromUri(uri);
  const immutableClaim = await fetchHyperbeamImmutableResolve(uri).catch(() => null);
  if (immutableClaim && (nativeChannelLink || immutableClaim.hyperbeam?.commitment_verification === 'verified'))
    return matchesUploadChannel(immutableClaim, parsed) ? immutableClaim : null;
  if (immutableClaim) return immutableClaim;
  if (immutableId) return null;

  const nativeChannel = nativeChannelIdentityFromUri(uri);
  if (nativeChannel) {
    const channel = await fetchNativeChannel(nativeChannel.id);
    const claim = channel && nativeChannelClaim(channel);
    return claim && claim.name.replace(/^@/, '') === safeClaimName(nativeChannel.name) ? claim : null;
  }

  if (nativeChannelLink || !(parsed?.streamClaimId || parsed?.channelClaimId)) {
    const nativeUpload = await fetchUploadClaimByName(parsed).catch(() => null);
    if (nativeUpload || nativeChannelLink) return nativeUpload;
  }
  return parsed ? legacyClaimForUri(parsed) : null;
}

function matchesUploadChannel(claim, parsed) {
  if (!parsed?.channelName || !parsed.streamName) return true;
  const channel = claim.signing_channel;
  return (
    claim.hyperbeam?.commitment_verification === 'verified' &&
    channel?.name === '@' + parsed.channelName &&
    (!parsed.channelClaimId || channel.claim_id === parsed.channelClaimId)
  );
}

async function fetchUploadClaimByName(parsed) {
  if (parsed?.channelName && parsed.streamClaimId) return null;
  const name = parsed?.streamName || parsed?.claimName;
  if (!name) return null;

  const itemIds = await fetchNativeUploadItemIds({ name });
  const claims = (await resolveNativeUploadItems(itemIds)).filter(
    (claim) => claim.name === name && matchesUploadChannel(claim, parsed)
  );
  claims.sort(
    (left, right) => (right.timestamp || 0) - (left.timestamp || 0) || right.claim_id.localeCompare(left.claim_id)
  );
  return claims[0] || null;
}

function nativeChannelIdentityFromUri(uri) {
  try {
    const parsed = parseURI(String(uri));
    return parsed.channelName && !parsed.streamName && isAoId(parsed.channelClaimId)
      ? { id: String(parsed.channelClaimId), name: String(parsed.channelName) }
      : null;
  } catch {
    return null;
  }
}

function immutableRouteIdFromUri(uri) {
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

async function fetchHyperbeamImmutableResolve(uri) {
  const immutableId = immutableRouteIdFromUri(uri);
  if (!immutableId) return null;

  let name;
  try {
    const parsed = parseURI(uri);
    name = parsed.streamName || parsed.claimName;
  } catch {}
  if (name && hyperbeamImmutableIdFromToken(String(name))) name = undefined;
  return resolveImmutableClaimById(immutableId, name);
}

// Read a unit by its ID: an LBRY transaction or one of its outputs, an
// Odysee upload or channel, or any other signed permaweb item.
async function resolveImmutableClaimById(immutableId, name) {
  const legacy = await resolveLbryUnit(immutableId, name);
  if (legacy !== undefined) return legacy;
  const record = isAoId(immutableId) ? await fetchVerifiedNativeMessage(immutableId) : null;
  if (!record) return null;
  const reference = await resolveNativeReference(record);
  if (reference !== undefined) return reference && (!name || reference.name === name) ? reference : null;
  const claim = permawebItemClaim(record);
  return claim && (!name || claim.name === name) ? claim : null;
}

// ── LBRY units ──────────────────────────────────────────────────────────────

// A uri's names resolve one part at a time: the channel, then the stream in
// it. A full claim ID reads the claim table; a name, with or without a prefix
// of its claim ID, is found through the search index's exact filters.
async function legacyClaimForUri(parsed) {
  const channel = parsed.channelName ? await legacyNamedClaim('@' + parsed.channelName, parsed.channelClaimId) : null;
  if (parsed.channelName && channel?.value_type !== 'channel') return null;
  if (!parsed.streamName) return channel;
  const claim = await legacyNamedClaim(parsed.streamName, parsed.streamClaimId, channel?.claim_id);
  return !channel || claim?.signing_channel?.claim_id === channel.claim_id ? claim : null;
}

async function legacyNamedClaim(name, prefix, channelId) {
  if (prefix && !/^[0-9a-f]{1,40}$/i.test(prefix)) return null;
  const id = prefix?.toLowerCase() || '';
  if (isClaimId(id)) {
    const claim = await readClaim(nodeBase(), id);
    return claim?.['claim-name'] === name ? lbryClaimWithChannel(claim) : null;
  }
  const where = { 'claim-name': name, ...(channelId && { 'signing-channel-id': channelId }) };
  const { ids } = await fetchSearchLocators({ where: JSON.stringify(where), limit: 20 });
  for (const txId of ids) {
    const tx = await readTransaction(nodeBase(), txId).catch(() => null);
    const claims = tx ? await transactionClaims(tx) : [];
    const found = claims.find((item) => item['claim-name'] === name && item['claim-id'].startsWith(id));
    if (found) return legacyNamedClaim(name, found['claim-id']);
  }
  return null;
}

async function legacyClaimById(claimId) {
  const claim = await readClaim(nodeBase(), claimId.toLowerCase());
  return claim && lbryClaimWithChannel(claim);
}

// A 43-character ID is an LBRY unit only if its bytes are a transaction with
// that TxID; undefined means it is not one.
async function resolveLbryUnit(id, name) {
  const point = claimPathParts(id);
  const txId = point ? point.id : isAoId(id) ? id : null;
  if (!txId) return undefined;
  let tx;
  try {
    tx = await readTransaction(nodeBase(), txId);
  } catch (error) {
    if (point) throw error;
  }
  if (!tx) return point ? null : undefined;
  const claims = point ? [await decodeClaim(tx, point.nout)] : await transactionClaims(tx);
  const claim = claims.find((item) => !name || item['claim-name'] === name);
  return claim ? lbryClaimWithChannel(claim) : null;
}

// The channel whose own key verified the signature and, for a repost, the
// stream it names.
async function lbryClaimWithChannel(claim) {
  const node = nodeBase();
  const channel = await readSigningChannel(node, claim);
  const signer = channel ? lbryClaimToSdk(channel) : undefined;
  if (claim.kind !== 'repost') return lbryClaimToSdk(claim, signer);
  const target = await readClaim(node, claim['repost-target']);
  if (target?.kind !== 'stream') return null;
  const targetChannel = await readSigningChannel(node, target);
  const stream = lbryClaimToSdk(target, targetChannel ? lbryClaimToSdk(targetChannel) : undefined);
  const uri = stream && hyperbeamImmutableUri(stream.immutable_id);
  return stream && lbryClaimToSdk(claim, signer, { ...stream, canonical_url: uri, permanent_url: uri });
}

// `lbryClaimToSdk` and `legacyClaim`: the fields the server renders.
function lbryClaimToSdk(claim, channel, repost) {
  const name = claim['claim-name'];
  const id = claim['claim-id'];
  if (!isNameValid(name.replace(/^@/, ''))) return null;
  const permanent = `lbry://${name}#${id}`;
  const locator = claimPath(claim.id, claim.nout);
  const mediaUrl = claim.kind !== 'channel' ? legacyPlaybackUrl(locator) : undefined;
  const value = { ...claim.value };
  if (value.source) value.source = { ...value.source, url: mediaUrl };
  if (value.release_time === LEGACY_UNSET_RELEASE_TIME) delete value.release_time;
  return compact({
    claim_id: id,
    name,
    value_type: claim.kind,
    canonical_url: channel ? `lbry://${channel.name}#${channel.claim_id}/${name}#${id}` : permanent,
    permanent_url: permanent,
    short_url: permanent,
    immutable_id: locator,
    txid: claim.id,
    nout: claim.nout,
    meta: { creation_timestamp: 0 },
    is_channel_signature_valid: claim.signed ? Boolean(channel) : undefined,
    signing_channel: channel,
    reposted_claim: repost,
    streaming_url: mediaUrl,
    download_url: mediaUrl,
    value,
  });
}

// `legacyPlaybackUrl`: a legacy stream's bytes are LBRY blobs, which only the
// page's playback worker reads, checks and decrypts, under `lbry/` at the
// claim's path.
function legacyPlaybackUrl(locator) {
  const url = new URL(`lbry/${locator}`, siteBase() + '/');
  url.searchParams.set('node', url.origin);
  return url.href;
}

// ── Native items ────────────────────────────────────────────────────────────

function fetchVerifiedNativeMessage(messageId) {
  return verifyNativeMessage(messageId, {
    loadItem: async (id) => {
      const response = await fetch(`${nodeBase()}/${hyperbeamStoreReadPath(id)}`, {
        headers: { accept: 'application/ans104' },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return response.ok ? response.arrayBuffer() : null;
    },
  });
}

async function fetchReferenceMessage(id) {
  if (!isAoId(id)) return null;
  const verified = await fetchVerifiedNativeMessage(id);
  return verified?.payload.device === REFERENCE_DEVICE ? verifiedReferenceMessage(verified) : null;
}

function verifiedReferenceMessage(verified) {
  return normalizeReferenceMessage(verified.payload, verified.messageId, verified.owner, verified.committers[0]);
}

async function fetchReferenceInit(message) {
  if (!message || message.is_init) return message;
  const init = await fetchReferenceMessage(message.reference_id);
  return init?.is_init ? init : null;
}

async function fetchReferenceCandidates(signer, referenceId) {
  const query = referenceSetsQuery(signer, referenceId);
  const candidates = [];
  let after;
  do {
    const page = referenceQueryPage(
      await fetchPublicDeviceJson(`${QUERY_DEVICE}/graphql`, { query, variables: after ? { after } : {} })
    );
    candidates.push(...page.candidates);
    after = page.next;
  } while (after);
  return candidates;
}

// The newest valid set, else the init.
async function fetchReferenceHead(init) {
  const signer = referenceSigner(init);
  if (!signer) return null;
  const candidates = await fetchReferenceCandidates(signer, init.id);
  return (await selectReferenceSet(init, candidates, fetchReferenceMessage)) || init;
}

// The item the head names, or null when the reference's authority did not
// sign it.
async function fetchReferenceItem(init) {
  const authority = referenceAuthority(init);
  const head = authority ? await fetchReferenceHead(init) : null;
  if (!head?.reference_value) return null;
  const item = await fetchVerifiedNativeMessage(head.reference_value);
  return item?.owner === authority ? { authority, head, item } : null;
}

// The references whose init or a set names this item, by their init.
async function fetchReferencesNaming(itemId) {
  const pointers = await fetchHyperbeamQueryPaths({ 'reference-value': itemId });
  const inits = await Promise.all(pointers.map(async (id) => fetchReferenceInit(await fetchReferenceMessage(id))));
  return inits.filter((init, index) => init && inits.findIndex((other) => other?.id === init.id) === index);
}

// An upload or a channel by any of its IDs shows its reference's head.
// Undefined when the message is neither a reference nor such an item.
async function resolveNativeReference(record) {
  const reference = verifiedReferenceMessage(record);
  if (reference) {
    const init = await fetchReferenceInit(reference);
    return init ? nativeReferenceClaim(init) : null;
  }
  if (!normalizeNativeUpload(record.payload) && !normalizeNativeChannel(record.payload)) return undefined;
  const inits = (await fetchReferencesNaming(record.messageId)).filter(
    (init) => referenceAuthority(init) === record.owner
  );
  for (const init of inits) {
    const claim = await nativeReferenceClaim(init);
    if (claim) return claim;
  }
  return null;
}

// A tombstone or any other item at the head is neither, so it shows nothing.
async function nativeReferenceClaim(init) {
  const current = await fetchReferenceItem(init);
  if (!current) return null;
  const channel = nativeChannelFromItem(init, current.item);
  if (channel) return nativeChannelClaim(channel);
  const upload = normalizeNativeUpload(current.item.payload);
  return upload ? nativeUploadClaim(init, current.item, upload) : null;
}

async function fetchNativeChannel(id) {
  const init = await fetchReferenceMessage(id);
  if (!init?.is_init) return null;
  const current = await fetchReferenceItem(init);
  return current && nativeChannelFromItem(init, current.item);
}

function nativeChannelFromItem(init, item) {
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

function nativeChannelClaim(channel) {
  const name = '@' + safeClaimName(channel.name);
  const uri = buildURI({ channelName: safeClaimName(channel.name), channelClaimId: channel.id }, true);
  const image = (id) => (id ? { url: `${siteBase()}/${hyperbeamStoreReadPath(id)}` } : undefined);
  return compact({
    claim_id: channel.id,
    immutable_id: channel.id,
    name,
    value_type: 'channel',
    canonical_url: uri,
    permanent_url: uri,
    short_url: uri,
    timestamp: Math.floor(channel.timestamp / 1000),
    meta: { creation_timestamp: 0 },
    value: compact({
      title: channel.title || name,
      description: channel.description,
      thumbnail: image(channel.avatar_id),
      cover: image(channel.banner_id),
    }),
    hyperbeam: {
      reference_id: channel.id,
      item_id: channel.item_id,
      owner: channel.owner,
      commitment_verification: 'verified',
    },
  });
}

// `nativeUploadHead` and `nativeUploadClaim`. Only the uploader's own channel
// signs the upload.
async function nativeUploadClaim(init, item, upload) {
  const authority = referenceAuthority(init);
  const { source, metadata, content } = upload;
  const long = upload.description_id ? await fetchVerifiedNativeMessage(upload.description_id) : null;
  const description = (long?.owner === item.owner && nativeUploadDescription(long.payload)) || metadata.description;
  const channel = source.channel_id ? await fetchNativeChannel(source.channel_id) : null;
  const signingChannel = channel?.owner === authority ? nativeChannelClaim(channel) : undefined;
  const mediaUrl =
    'playlist' in content
      ? `${siteBase()}/${hyperbeamStoreReadPath(item.messageId)}`
      : `${siteBase()}/${hyperbeamStoreReadPath(content.data_id)}`;
  const name = safeClaimName(source.name);
  const uri = hyperbeamImmutableUri(init.id);
  const timestamp = Math.floor(Number(init.timestamp ?? 0n) / 1000);
  return compact({
    claim_id: init.id,
    immutable_id: init.id,
    name,
    value_type: 'stream',
    canonical_url: uri,
    permanent_url: uri,
    short_url: uri,
    timestamp,
    // An upload without a release time is dated by its signed timestamp.
    meta: { creation_timestamp: timestamp },
    is_channel_signature_valid: signingChannel ? true : undefined,
    signing_channel: signingChannel,
    streaming_url: mediaUrl,
    download_url: mediaUrl,
    value: compact({
      title: metadata.title,
      description,
      thumbnail: thumbnailObject(metadata.thumbnail_url, mediaUrl, source.media_type),
      stream_type: streamTypeFromMediaType(source.media_type),
      tags: metadata.tags,
      languages: metadata.languages,
      license: metadata.license,
      release_time: metadata.release_time,
      video: mediaValue(source.video_duration, source.video_width, source.video_height),
      audio: mediaValue(source.audio_duration),
      source: compact({
        media_type: source.media_type,
        name: source.filename,
        size: source.size,
        url: mediaUrl,
      }),
    }),
    hyperbeam: {
      reference_id: init.id,
      item_id: item.messageId,
      owner: authority,
      commitment_verification: 'verified',
    },
  });
}

// `permawebItemFields`: any other signed item shows what its own ANS-110 tags
// say, and its data plays or shows by content type. Odysee records with a
// schema are only shown in their own forms.
function permawebItemClaim(record) {
  const { payload, messageId: id } = record;
  const { schema, title, description } = payload;
  const contentType = String(payload['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (schema !== undefined || !(typeof title === 'string' || contentType)) return null;
  const name =
    typeof title === 'string' && title.trim() ? safeClaimName(title).toLowerCase() : `store-${id.slice(0, 8)}`;
  const mediaType = contentType || 'application/octet-stream';
  const mediaUrl = `${siteBase()}/${hyperbeamStoreReadPath(id, 'data')}`;
  const uri = hyperbeamImmutableUri(id);
  return compact({
    claim_id: id,
    immutable_id: id,
    name,
    value_type: 'stream',
    canonical_url: uri,
    permanent_url: uri,
    short_url: uri,
    meta: { creation_timestamp: 0 },
    streaming_url: mediaUrl,
    download_url: mediaUrl,
    value: compact({
      title: typeof title === 'string' ? title : name,
      description: typeof description === 'string' ? description : '',
      thumbnail: thumbnailObject(undefined, mediaUrl, mediaType),
      stream_type: streamTypeFromMediaType(mediaType) || (mediaType.startsWith('text/') ? 'document' : 'binary'),
      source: { media_type: mediaType, url: mediaUrl },
    }),
    hyperbeam: { owner: record.owner, commitment_verification: 'verified' },
  });
}

// Upload items match these selectors in any version. `type` keeps out the
// other messages that carry them.
async function fetchNativeUploadItemIds(selectors) {
  const sets = await Promise.all(NATIVE_UPLOAD_TYPES.map((type) => fetchHyperbeamQueryPaths({ ...selectors, type })));
  return Array.from(new Set(sets.flat()));
}

// The head of each upload that the items belong to, once per reference.
async function resolveNativeUploadItems(ids) {
  const claims = await Promise.all(ids.map((id) => resolveImmutableClaimById(id).catch(() => null)));
  return claims.filter(
    (claim, index) =>
      claim?.value_type === 'stream' &&
      Boolean(claim.hyperbeam?.reference_id) &&
      claims.findIndex((other) => other?.claim_id === claim.claim_id) === index
  );
}

// ── Search ──────────────────────────────────────────────────────────────────
// `fetchHyperbeamSearch`: the page's request, then every hit read and checked.

async function claim_search(params) {
  const claimIds = stringList(params.claim_ids || params.claim_id);
  if (claimIds.length) {
    const items = (await Promise.all(claimIds.map((id) => fetchStoreClaimByAnyId(id).catch(() => null)))).filter(
      Boolean
    );
    return { items, page: 1, page_size: items.length };
  }

  const page = Math.max(1, Number(params.page) || 1);
  const now = Math.floor(Date.now() / 1000);
  const channels = stringList(params.channel_ids || params.channel_id);
  const request = { ...hyperbeamClaimSearchRequest(params, now), ...(await channelSigner(channels)) };
  const { ids: locators, cursor } = await fetchSearchPage(request, page, undefined, fetchSearchLocators);
  // Anyone can sign a channel's ID into an item, so a channel's listing keeps
  // what that channel signed. Every version of an upload is a hit; each shows
  // its reference's head once, if the head still matches the filters.
  const items = (
    await Promise.all(locators.map((locator) => resolveImmutableClaimById(locator).catch(() => null)))
  ).filter(
    (claim, index, claims) =>
      claim &&
      (!channels.length || channels.includes(claim.signing_channel?.claim_id)) &&
      claims.findIndex((other) => other?.claim_id === claim.claim_id) === index &&
      (!claim.hyperbeam?.reference_id ||
        ((params.nsfw === true || !isClaimNsfw(claim)) && nativeClaimMatchesSearchFilters(claim, params)))
  );
  return { items, page, page_size: request.limit, has_more: Boolean(cursor) };
}

async function fetchStoreClaimByAnyId(id) {
  if (isClaimId(id)) return legacyClaimById(id);
  if (!claimPathParts(id) && !isStandaloneImmutableId(id)) return null;
  return resolveImmutableClaimById(id);
}

// A native channel is a reference@1.0 init and holds what its authority
// signs, so its listing asks the index for that committer. LBRY items have no
// committer, and one signer cannot scope a feed of several channels.
async function channelSigner(channels) {
  if (channels.length !== 1 || isClaimId(channels[0])) return {};
  const init = await fetchReferenceMessage(channels[0]);
  const signer = init && referenceSigner(init);
  if (!signer) throw new Error('Search channel unavailable');
  return { signer: committerUri(signer) };
}

async function fetchSearchLocators(request) {
  const response = await fetch(nodeBase() + SEARCH_PATH, {
    method: 'POST',
    headers: SEARCH_HEADERS,
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return readSearchPage(response);
}

function nativeClaimMatchesSearchFilters(claim, params) {
  const claimTags = (claim.value?.tags || []).map(String);
  const anyTags = stringList(params.any_tags);
  if (anyTags.length && !anyTags.some((tag) => claimTags.includes(tag))) return false;
  const notTags = stringList(params.not_tags);
  if (notTags.some((tag) => claimTags.includes(tag))) return false;
  if (params.has_no_source && claim.value?.source) return false;
  if (params.has_source && !claim.value?.source) return false;
  const releaseTime = Number(claim.value?.release_time || claim.timestamp) || 0;
  for (const constraint of stringList(params.release_time)) {
    const match = constraint.match(/^([<>]=?)(\d+)$/);
    if (!match) continue;
    const bound = Number(match[2]);
    if (match[1] === '>' && !(releaseTime > bound)) return false;
    if (match[1] === '>=' && !(releaseTime >= bound)) return false;
    if (match[1] === '<' && !(releaseTime < bound)) return false;
    if (match[1] === '<=' && !(releaseTime <= bound)) return false;
  }
  return true;
}

function isClaimNsfw(claim) {
  return (claim.value?.tags || []).some((tag) => MATURE_TAGS.includes(String(tag).toLowerCase()));
}

// ── Node requests ───────────────────────────────────────────────────────────

async function fetchPublicDeviceJson(path, body) {
  const response = await fetch(`${nodeBase()}/${path}`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    throw Object.assign(new Error(`HyperBEAM ${path} failed with ${response.status}`), {
      status: response.status,
      responseBody: text,
    });
  }
  return parseDeviceJson(text);
}

// No-match responses vary by node build: stock nodes 500 with a `not_found`
// case_clause, patched nodes 404, and a bare `not_found` store result is a
// 400 whose body is "not-found".
async function fetchHyperbeamQueryPaths(selectors) {
  let answer;
  try {
    answer = await fetchPublicDeviceJson(`${QUERY_DEVICE}/only`, {
      ...selectors,
      only: Object.keys(selectors),
      return: 'paths',
      'cache-control': ['no-store', 'no-cache'],
    });
  } catch (error) {
    const responseBody = String(error?.responseBody || '');
    if (
      error?.status === 404 ||
      (error?.status === 400 && responseBody.includes('not-found')) ||
      (error?.status === 500 && responseBody.includes('not_found'))
    )
      return [];
    throw error;
  }
  return Array.from(
    new Set(
      queryPaths(answer)
        .map((path) => path.replace(/^\/+/, ''))
        .filter(Boolean)
    )
  );
}

function queryPaths(response) {
  let payload = responsePayload(response);
  if (isObject(payload) && payload['ao-result'] === 'body' && payload.body !== undefined) payload = payload.body;
  if (typeof payload === 'string') payload = parseDeviceJson(payload);
  if (Array.isArray(payload)) return payload.map(String).filter(Boolean);
  const paths = payload?.paths ?? payload?.items;
  if (Array.isArray(paths)) return paths.map(String).filter(Boolean);
  if (!isObject(payload)) return [];
  return Object.keys(payload)
    .filter((key) => /^[1-9]\d*$/.test(key))
    .sort((left, right) => Number(left) - Number(right))
    .map((key) => String(payload[key]))
    .filter(Boolean);
}

function responsePayload(response) {
  if (!response) return null;
  let body = null;
  if (typeof response.body === 'string') {
    try {
      body = JSON.parse(response.body);
    } catch {}
  }
  const payload = body || response;
  if (payload.jsonrpc && payload.result !== undefined) return payload.result;
  if (payload.success === true && payload.data !== undefined) return payload.data;
  if (payload.result !== undefined) return payload.result;
  if (payload.data !== undefined) return payload.data;
  return payload;
}

function parseDeviceJson(text) {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { body: text };
  }
}

// ── Values ──────────────────────────────────────────────────────────────────

function safeClaimName(name) {
  const cleaned = String(name || '')
    .replace(/^lbry:\/\//, '')
    .replace(/[ =&#:$@%?;/\\\n"<>%{}|^~[\]`]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  const limit = cleaned.codePointAt(79) > 0xffff ? 79 : 80;
  return cleaned.slice(0, limit) || 'store-object';
}

function streamTypeFromMediaType(mediaType) {
  if (typeof mediaType !== 'string') return undefined;
  if (mediaType.startsWith('video/')) return 'video';
  if (mediaType.startsWith('audio/')) return 'audio';
  if (mediaType.startsWith('image/')) return 'image';
}

function mediaValue(duration, width, height) {
  if (!duration) return undefined;
  return compact({ duration, width, height: width ? height : undefined });
}

// `thumbnailObject` and `absoluteHyperbeamUrl`: an image shows itself; a path
// on the node is a path on this site.
function thumbnailObject(thumbnail, mediaUrl, mediaType) {
  const url = thumbnail || (typeof mediaType === 'string' && mediaType.startsWith('image/') ? mediaUrl : null);
  if (typeof url !== 'string' || !url) return undefined;
  if (/^https?:\/\//.test(url)) return { url };
  if (/^\/[\w-]{43}$/.test(url)) return { url: `${siteBase()}/${hyperbeamStoreReadPath(url.slice(1))}` };
  return url.startsWith('/') ? { url: siteBase() + url } : undefined;
}

// `formatLbryUrlForWeb`: an immutable route is `/$/id/<locator>`.
function webPath(uri) {
  const immutablePath = hyperbeamImmutableWebPath(hyperbeamImmutableIdFromUri(uri));
  return immutablePath || String(uri).replace('lbry://', '/').replace(/#/g, ':');
}

// Bytes another site can fetch: legacy blobs only play through the page's
// worker.
function contentUrl(claim) {
  return claimPathParts(claim?.immutable_id) ? undefined : claim?.streaming_url;
}

function compact(source) {
  return Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined && value !== null));
}

function stringList(source) {
  const values = Array.isArray(source) ? source : source ? [source] : [];
  return values
    .flatMap((entry) => String(entry).split(','))
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function isObject(source) {
  return Boolean(source) && typeof source === 'object' && !Array.isArray(source);
}

function isAoId(id) {
  return /^[A-Za-z0-9_-]{43}$/.test(String(id || ''));
}

function isStandaloneImmutableId(id) {
  return /^[0-9A-Za-z_-]{41,128}$/.test(String(id || ''));
}

function isClaimId(id) {
  return /^[0-9a-f]{40}$/i.test(String(id || ''));
}

module.exports = {
  claim_search,
  contentUrl,
  resolve,
  webPath,
};
