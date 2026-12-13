import {
  MEMBERS_ONLY_TAGS,
  PURCHASE_TAG,
  PURCHASE_TAG_OLD,
  RENTAL_TAG,
  RENTAL_TAG_OLD,
  SCHEDULED_TAGS,
  VISIBILITY_TAGS,
} from 'constants/tags';
import { hyperbeamNodeBase } from 'util/hyperbeamDevices';
import type { WalletSigner } from 'util/walletSigner';
import { activeWalletSigner, getHyperbeamAccount } from 'util/hyperbeamAccount';
import {
  fetchHyperbeamQueryPaths,
  fetchHyperbeamResolve,
  fetchHyperbeamUploadDelete,
  fetchHyperbeamUploadUpdate,
  fetchVerifiedNativeMessage,
  hyperbeamStoreReadPath,
} from 'util/hyperbeam';
import { sha256 } from 'util/nativeHls';
import { nativeUploadSearchFields, type NativeUploadMetadata } from 'util/nativeUploadRevisions';

const METADATA_KEYS = [
  'title',
  'description',
  'thumbnail_url',
  'tags',
  'languages',
  'license',
  'license_url',
  'release_time',
];
const UNSUPPORTED_EXACT_TAGS = new Set([
  ...MEMBERS_ONLY_TAGS,
  PURCHASE_TAG,
  RENTAL_TAG,
  ...Object.values(VISIBILITY_TAGS),
  ...Object.values(SCHEDULED_TAGS),
]);

export function canPublishThroughHyperbeam(
  filePath: any,
  publishPayload: PublishParams,
  publishType?: PublishType
): filePath is Blob {
  return Boolean(
    hyperbeamNodeBase() &&
    publishType === 'file' &&
    isBlob(filePath) &&
    !hasValue(publishPayload.claim_id) &&
    !hasValue(publishPayload.remote_url) &&
    !hasValue(publishPayload.fee_amount) &&
    !hasValue(publishPayload.fee_currency) &&
    !publishPayload.optimize_file &&
    !hasUnsupportedTags(publishPayload.tags)
  );
}

export function canUpdateThroughHyperbeam(claim: any, publishPayload: PublishParams) {
  return Boolean(hyperbeamNodeBase() && hasValue(publishPayload.claim_id) && hyperbeamClaimRecordId(claim));
}

export function canDeleteThroughHyperbeam(claim: any) {
  // The account profile is a channel claim with a record id too; it must
  // never be fed into the upload-deletion path.
  if (claim?.value_type === 'channel') return false;
  return Boolean(hyperbeamNodeBase() && hyperbeamClaimRecordId(claim));
}

// Edits and deletes are signed revisions. See ui/util/nativeUploadRevisions.ts.
export async function updateThroughHyperbeam(
  claim: any,
  publishPayload: PublishParams,
  myChannels?: Array<ChannelClaim> | null
): Promise<PublishResponse> {
  if (
    hasValue(publishPayload.remote_url) ||
    hasValue(publishPayload.fee_amount) ||
    hasValue(publishPayload.fee_currency) ||
    publishPayload.optimize_file ||
    hasUnsupportedTags(publishPayload.tags)
  ) {
    throw new Error('Native upload edits support public metadata only.');
  }
  const updated = await fetchHyperbeamUploadUpdate(claim, publishMetadata(publishPayload));
  return normalizePublishResponse({ outputs: [updated] }, publishPayload, null, myChannels);
}

export async function deleteThroughHyperbeam(claim: any): Promise<void> {
  await fetchHyperbeamUploadDelete(claim);
}

function hyperbeamClaimRecordId(claim: any) {
  const hyperbeam = claim?.hyperbeam;
  // record-id/record_id come from a fresh publish response; a claim resolved
  // from the node after a reload carries the same id as immutable_id.
  return (
    hyperbeam?.['record-id'] ||
    hyperbeam?.record_id ||
    hyperbeam?.['data-id'] ||
    hyperbeam?.data_id ||
    hyperbeam?.immutable_id ||
    hyperbeam?.['immutable-id'] ||
    ''
  );
}

export async function publishThroughHyperbeam(
  file: Blob,
  publishPayload: PublishParams,
  myChannels?: Array<ChannelClaim> | null
): Promise<PublishResponse> {
  // Every native upload is attributed to the signed-in profile: an anonymous
  // index message can never be claimed by a channel later, so without an
  // account the upload would be permanently orphaned.
  const account = getHyperbeamAccount();
  if (!account) throw new Error('Sign in with your account before publishing.');
  const signingChannel = signingChannelFromPayload(publishPayload, myChannels);
  const channel = signingChannel ? channelSummary(signingChannel) : { claim_id: account.id, name: account.name };
  const uploadPayload = {
    filename: fileName(file, publishPayload),
    content_type: file.type || publishPayload.content_type || 'application/octet-stream',
    size: file.size,
    name: publishPayload.name,
    metadata: {
      ...publishMetadata(publishPayload),
      ...(await fileMediaMetadata(file)),
      channel,
    },
  };
  const signer = activeWalletSigner();
  let playlist;
  if (file.type === 'video/mp4') {
    const { uploadHls } = await import('./hlsUpload');
    playlist = await uploadHls(file, uploadPayload.metadata, (blob, hash) =>
      storeVideoItem(blob, hash, account.id, signer)
    );
  }
  const dataId = playlist ? await storePlaylist(playlist.message, signer) : await signer.write(file, 'media');
  // Single-file reads select the byte field. HLS pins the whole playlist.
  const readPath = playlist
    ? `/${dataId}#sha256=${playlist.digest}`
    : `/${hyperbeamStoreReadPath(dataId, account.wallet ? 'data' : 'body')}`;
  const recordId = await signer.write(uploadRecord(dataId, readPath, uploadPayload), 'upload');

  // Read the record back through the verified resolver so the claim carries
  // the node-checked committer and channel attribution, not a client claim.
  // All writes are committed by now, so a missed readback is retried once
  // and then reported without pretending the upload failed.
  const uri = `lbry://immutable_${recordId}`;
  let claim = (await fetchHyperbeamResolve({ urls: [uri] }))?.[uri];
  if (!claim || claim.error) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    claim = (await fetchHyperbeamResolve({ urls: [uri] }))?.[uri];
  }
  if (!claim || claim.error) {
    throw new Error(
      `HyperBEAM stored upload ${recordId} but could not verify it yet. Check your uploads before publishing again.`
    );
  }

  if (claim.hyperbeam?.owner !== (await signer.owner())) throw new Error('The upload signer changed.');
  return normalizePublishResponse(
    { 'record-id': recordId, 'read-path': readPath, outputs: [claim] },
    publishPayload,
    file,
    myChannels
  );
}

// A retry can discover a piece even when the first POST lost its reply.
// The disposable key is gone after a reload. Verify the named commitment
// and the bytes, then bind that exact ID and digest in the signed playlist.
export async function storeVideoItem(blob: Blob, hash: string, profile: string, signer: WalletSigner) {
  const fields = { 'channel-id': profile, 'hls-key': hash };
  for (const id of await fetchHyperbeamQueryPaths(fields)) {
    const response = await fetch(`${hyperbeamNodeBase()}/${hyperbeamStoreReadPath(id)}`, { redirect: 'error' });
    if (response.status !== 200) throw new Error('Could not read the previous upload. Retry publishing.');
    const item = await fetchVerifiedNativeMessage(id, Object.fromEntries(response.headers));
    if (!item) throw new Error('Could not verify the previous upload. Retry publishing.');
    if (item.payload['hls-key'] !== hash || item.payload['content-type'] !== blob.type) continue;
    if ((await sha256(await response.arrayBuffer())) === hash) return id;
  }
  return signer.write(blob, 'video piece', fields);
}

async function storePlaylist(message: Record<string, string>, signer: WalletSigner) {
  // Keep the playlist's public tags limited to ANS-110 and Content-Type.
  const paths = await fetchHyperbeamQueryPaths({ title: message.title, type: message.type });
  if (paths.length) {
    const owner = await signer.owner();
    for (const id of paths) {
      const response = await fetch(`${hyperbeamNodeBase()}/${hyperbeamStoreReadPath(id)}`, {
        headers: { accept: 'application/json', 'accept-bundle': 'true' },
        redirect: 'error',
      });
      if (!response.ok) throw new Error('Could not read the previous playlist.');
      const payload = await response.json();
      const item = await fetchVerifiedNativeMessage(id, payload);
      if (!item || item.owner !== owner) continue;
      // ANS-104 uses data. Gateway HTTP signatures cover body.
      if ((payload.data ?? payload.body) !== message.body) continue;
      if (
        Object.keys(payload).filter((key) => key.startsWith('topic:')).length !==
        Object.keys(message).filter((key) => key.startsWith('Topic:')).length
      )
        continue;
      if (Object.entries(message).every(([k, v]) => k === 'body' || payload[k.toLowerCase()] === v)) return id;
    }
  }
  return signer.write(message, 'playlist');
}

function uploadRecord(dataId: string, readPath: string, uploadPayload: Record<string, any>) {
  const base = hyperbeamNodeBase();
  const metadata = uploadPayload.metadata || {};
  const thumbnail = metadata.thumbnail_url;
  const localThumbnail = thumbnail?.startsWith(base + '/') ? thumbnail.slice(base.length) : thumbnail;
  const channel = metadata.channel || {};
  const message: Record<string, any> = {
    schema: 'odysee-upload@1.0',
    type: 'upload',
    name: uploadPayload.name,
    filename: uploadPayload.filename,
    'content-type': uploadPayload.content_type,
    // Also carry the media type under a non-reserved key: when the message
    // has any list field (tags/languages) the node serializes it as
    // multipart/form-data, and that HTTP Content-Type header shadows the
    // message's own `content-type` field, so the resolver would otherwise
    // never see `video/*` and would render the upload as a plain file.
    'media-type': uploadPayload.content_type,
    ...nativeUploadSearchFields(metadata.tags, uploadPayload.content_type),
    'source-size': String(uploadPayload.size || ''),
    'data-id': dataId,
    'streaming-url': readPath,
    title: metadata.title,
    description: metadata.description,
    tags: metadata.tags,
    languages: metadata.languages,
    'thumbnail-url': localThumbnail,
    license: metadata.license,
    'license-url': metadata.license_url,
    'release-time': metadata.release_time,
    'video-duration': metadata.video?.duration,
    'video-width': metadata.video?.width,
    'video-height': metadata.video?.height,
    'audio-duration': metadata.audio?.duration,
    'channel-id': channel.claim_id,
    'channel-name': channel.name,
    timestamp: Math.floor(Date.now() / 1000),
  };
  return Object.fromEntries(
    Object.entries(message).filter(([, value]) => value !== undefined && value !== null && value !== '')
  );
}

function publishMetadata(publishPayload: PublishParams): NativeUploadMetadata {
  const payload = publishPayload as any;
  return METADATA_KEYS.reduce<Record<string, any>>((metadata, key) => {
    // Empty strings and lists are explicit clears; only absent values are omitted.
    if (payload[key] !== undefined && payload[key] !== null) metadata[key] = payload[key];
    return metadata;
  }, {});
}

function normalizePublishResponse(
  json: any,
  publishPayload: PublishParams,
  file: Blob | null,
  myChannels?: Array<ChannelClaim> | null
): PublishResponse {
  const response = uploadResponse(json);
  const result = response?.result?.outputs ? response.result : response;
  const outputs = Array.isArray(result?.outputs) ? result.outputs : [];
  if (!outputs.length) throw new Error('HyperBEAM upload response did not include a published claim.');

  const mediaUrl = mediaUrlFromResponse(response);
  const source = outputs[0].value?.source || {};
  const signingChannel = signingChannelFromPayload(publishPayload, myChannels);
  const recordId = uploadRecordId(response, outputs[0]);
  const publishedUri = publishedUriFromClaim(outputs[0], publishPayload, signingChannel, recordId);
  const sourceName = source.name || fileName(file, publishPayload);
  const sourceSize = source.size || (file ? String(file.size) : '');
  const claim: any = {
    ...outputs[0],
    ...(publishedUri
      ? {
          permanent_url: publishedUri,
          canonical_url: publishedUri,
          short_url: publishedUri,
        }
      : {}),
    confirmations: outputs[0].confirmations > 0 ? outputs[0].confirmations : 1,
    is_my_output: true,
    is_channel_signature_valid: Boolean(outputs[0].is_channel_signature_valid),
    signing_channel: outputs[0].signing_channel,
    streaming_url: mediaUrl,
    download_url: mediaUrl,
    hyperbeam: {
      ...outputs[0].hyperbeam,
      ...(recordId ? { 'record-id': recordId, record_id: recordId } : {}),
    },
    value: {
      ...outputs[0].value,
      source: {
        ...source,
        name: sourceName,
        size: sourceSize,
        url: mediaUrl,
      },
    },
  };

  return { ...result, outputs: [claim] };
}

function uploadResponse(json: any) {
  if (json?.result?.outputs || Array.isArray(json?.outputs)) return json;
  if (typeof json?.body !== 'string') return json;

  try {
    const body = JSON.parse(json.body);
    return body?.result?.outputs || Array.isArray(body?.outputs) ? body : json;
  } catch {
    return json;
  }
}

function signingChannelFromPayload(publishPayload: PublishParams, myChannels?: Array<ChannelClaim> | null) {
  return publishPayload.channel_id && myChannels
    ? myChannels.find((channel) => channel.claim_id === publishPayload.channel_id)
    : undefined;
}

function channelSummary(channel: ChannelClaim) {
  return {
    claim_id: channel.claim_id,
    name: channel.name,
    permanent_url: channel.permanent_url,
    canonical_url: channel.canonical_url,
    value: channel.value,
  };
}

function publishedUriFromClaim(
  claim: any,
  publishPayload: PublishParams,
  signingChannel?: ChannelClaim,
  recordId?: string
) {
  const name = claim.name || publishPayload.name;
  const claimId = claim.claim_id || claim['claim-id'] || recordId;

  if (signingChannel) {
    const channelBaseUrl = signingChannel.short_url || signingChannel.canonical_url || signingChannel.permanent_url;
    if (channelBaseUrl && name) return `${channelBaseUrl}/${name}`;
  }
  if (name && claimId) return `lbry://${name}#${claimId}`;
  if (recordId) return `lbry://${recordId}`;

  return claim.permanent_url || claim.canonical_url || claim.short_url || (name ? `lbry://${name}` : '');
}

function mediaUrlFromResponse(json: any) {
  const base = hyperbeamNodeBase();
  const recordId =
    json?.['record-id'] ||
    json?.record_id ||
    json?.id ||
    json?.record?.['record-id'] ||
    json?.record?.record_id ||
    json?.claim?.hyperbeam?.['record-id'];
  const responsePath = json?.['read-path'] || json?.read_path || json?.url || json?.['media-path'] || json?.media_path;
  const path =
    recordId && String(responsePath || '').includes('/~odysee-upload@1.0/')
      ? `/${hyperbeamStoreReadPath(recordId)}`
      : responsePath || (recordId ? `/${hyperbeamStoreReadPath(recordId)}` : '');
  if (!path) return '';
  if (/^https?:\/\//.test(path)) return path;
  return `${base}${path.startsWith('/') ? '' : '/'}${path}`;
}

function uploadRecordId(json: any, claim: any) {
  return (
    json?.['record-id'] ||
    json?.record_id ||
    json?.id ||
    json?.record?.['record-id'] ||
    json?.record?.record_id ||
    claim?.hyperbeam?.['record-id'] ||
    claim?.hyperbeam?.record_id ||
    claim?.claim_id ||
    claim?.['claim-id']
  );
}

function hasValue(value: any) {
  return value !== undefined && value !== null && value !== '';
}

function hasUnsupportedTags(tags: any) {
  if (!Array.isArray(tags)) return false;

  return tags.some((tag) => {
    const value = typeof tag === 'string' ? tag : tag?.name;
    return (
      typeof value === 'string' &&
      (UNSUPPORTED_EXACT_TAGS.has(value) ||
        value.startsWith(`${PURCHASE_TAG}:`) ||
        value.startsWith(`${RENTAL_TAG}:`) ||
        value.startsWith(PURCHASE_TAG_OLD) ||
        value.startsWith(RENTAL_TAG_OLD))
    );
  });
}

function fileName(file: Blob | null, publishPayload: PublishParams) {
  return typeof File !== 'undefined' && file instanceof File && file.name ? file.name : publishPayload.name || 'upload';
}

function isBlob(value: any): value is Blob {
  return typeof Blob !== 'undefined' && value instanceof Blob;
}

const MEDIA_METADATA_TIMEOUT_MS = 10000;

function fileMediaMetadata(file: Blob): Promise<Record<string, any>> {
  return new Promise((resolve) => {
    const type = file.type || '';
    const isVideo = type.startsWith('video/');
    const isAudio = type.startsWith('audio/');
    if ((!isVideo && !isAudio) || typeof document === 'undefined' || typeof URL === 'undefined') {
      resolve({});
      return;
    }

    const element = document.createElement(isVideo ? 'video' : 'audio');
    const objectUrl = URL.createObjectURL(file);
    let settled = false;
    const finish = (metadata: Record<string, any>) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(objectUrl);
      element.removeAttribute('src');
      resolve(metadata);
    };
    const timeout = setTimeout(() => finish({}), MEDIA_METADATA_TIMEOUT_MS);

    element.preload = 'metadata';
    element.addEventListener('loadedmetadata', () => {
      clearTimeout(timeout);
      const duration = Number.isFinite(element.duration) ? Math.round(element.duration) : 0;
      if (!duration) {
        finish({});
        return;
      }
      if (isAudio) {
        finish({ audio: { duration } });
        return;
      }

      const video = element as HTMLVideoElement;
      finish({
        video: {
          duration,
          ...(video.videoWidth ? { width: video.videoWidth, height: video.videoHeight } : {}),
        },
      });
    });
    element.addEventListener('error', () => {
      clearTimeout(timeout);
      finish({});
    });
    element.src = objectUrl;
  });
}
