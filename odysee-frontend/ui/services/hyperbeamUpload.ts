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
import { getHyperbeamAccount } from 'util/hyperbeamAccount';
import {
  fetchHyperbeamQueryPaths,
  fetchHyperbeamResolve,
  fetchHyperbeamUploadDelete,
  fetchHyperbeamUploadUpdate,
  fetchVerifiedNativeMessage,
  hyperbeamStoreReadPath,
} from 'util/hyperbeam';
import { sha256 } from 'util/nativeHls';
import type { NativeUploadMetadata } from 'util/nativeUploadRevisions';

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

// Edit and delete are append-only revision messages through the generic
// `/id` write path (no app device): see ui/util/nativeUploadRevisions.ts.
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
  let dataId: string;
  let readPath: string;
  if (
    uploadPayload.content_type.startsWith('video/') ||
    /\.(mp4|m4v|mov|webm|mkv|avi|ogv|m3u8|ts)$/i.test(uploadPayload.filename)
  ) {
    const { uploadHls, UNSUPPORTED } = await import('./hlsUpload');
    if (uploadPayload.content_type !== 'video/mp4') throw new Error(UNSUPPORTED);
    const { id, digest } = await uploadHls(file, uploadPayload.metadata, (blob, key, tags) =>
      storeVideoItem(blob, key, account.id, tags)
    );
    dataId = id;
    readPath = `/${id}#sha256=${digest}`;
  } else {
    dataId = await genericStoreWrite(file);
    readPath = `/${dataId}`;
  }
  const indexResponse = await indexUploadResponse(dataId, readPath, uploadPayload);
  if (!indexResponse) throw new Error('HyperBEAM node is not configured.');
  const indexJson = await responseJsonWithHeaders(indexResponse);
  if (!indexResponse.ok) throw new Error(errorMessage(indexJson, indexResponse.status));

  const recordId = storeWriteId(indexJson);
  if (!recordId) throw new Error('HyperBEAM upload index did not return an ID.');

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

  return normalizePublishResponse(
    { 'record-id': recordId, 'read-path': readPath, outputs: [claim] },
    publishPayload,
    file,
    myChannels
  );
}

// Discover even a write whose acknowledgement was lost. A matching index
// entry alone says nothing about who signed the bytes or what they contain.
export async function storeVideoItem(blob: Blob, key: string, profile: string, tags?: Record<string, string>) {
  const fields = { 'channel-id': profile, 'hls-key': key };
  const paths = await fetchHyperbeamQueryPaths(fields);
  if (paths.length) {
    const account = await fetchVerifiedNativeMessage(profile);
    if (!account) throw new Error('Could not verify the upload profile.');
    for (const id of paths) {
      const response = await fetch(`${hyperbeamNodeBase()}/${hyperbeamStoreReadPath(id)}`);
      if (!response.ok) throw new Error('Could not read the previous upload. Retry publishing.');
      const item = await fetchVerifiedNativeMessage(id, Object.fromEntries(response.headers));
      if (!item) throw new Error('Could not verify the previous upload. Retry publishing.');
      if (item.owner !== account.owner || item.payload['hls-key'] !== key) continue;
      const bytes = await response.arrayBuffer();
      if ((await sha256(bytes)) === (await sha256(await blob.arrayBuffer()))) return id;
    }
  }
  // JSON carries Unicode and Topic:<name> keys that cannot be HTTP headers.
  if (tags) {
    const message = { ...fields, ...tags, 'content-type': blob.type, body: await blob.text() };
    return genericStoreWrite(new Blob([JSON.stringify(message)], { type: 'application/json' }));
  }
  return genericStoreWrite(blob, fields);
}

export async function genericStoreWrite(file: Blob, fields: Record<string, string> = {}) {
  const base = hyperbeamNodeBase();
  if (!base) throw new Error('HyperBEAM node is not configured.');

  const response = await fetch(`${base}//id?committers=all&%21`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      ...fields,
      accept: 'application/json',
      'content-type': file.type || 'application/octet-stream',
    },
    body: file,
  });
  const json = await responseJsonWithHeaders(response);
  if (!response.ok) throw new Error(errorMessage(json, response.status));
  const id = storeWriteId(json);
  if (!/^[\w-]{43}$/.test(id)) throw new Error('HyperBEAM store write response did not include an ID.');
  return id;
}

// The index record is a plain native message. Stage 0 is committed with the
// caller's auth-hook identity and persisted exactly like a comment; the
// trailing `id` stage only resolves that immutable identity.
async function indexUploadResponse(dataId: string, readPath: string, uploadPayload: Record<string, any>) {
  const base = hyperbeamNodeBase();
  if (!base) return null;

  const metadata = uploadPayload.metadata || {};
  const thumbnail = metadata.thumbnail_url;
  const localId = thumbnail?.startsWith(base + '/') && thumbnail.slice(base.length + 1);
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
    'source-size': String(uploadPayload.size || ''),
    'data-id': dataId,
    'streaming-url': readPath,
    title: metadata.title,
    description: metadata.description,
    tags: metadata.tags,
    languages: metadata.languages,
    'thumbnail-url': localId && /^[\w-]{43}$/.test(localId) ? `/${hyperbeamStoreReadPath(localId)}` : thumbnail,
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
  const body = Object.fromEntries(
    Object.entries(message).filter(([, value]) => value !== undefined && value !== null && value !== '')
  );

  return fetch(`${base}//id?committers=all&%21`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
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
      ? `/${recordId}`
      : responsePath || (recordId ? `/${recordId}` : '');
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

function storeWriteId(json: any) {
  const path =
    json?.['message-id'] || json?.path || json?.id || json?.['read-path'] || json?.read_path || json?.url || json?.body;
  return typeof path === 'string' ? path.replace(/^\//, '') : '';
}

async function responseJsonWithHeaders(response: Response) {
  const json = await responseJson(response);
  const headers = ['message-id', 'id', 'path', 'read-path', 'url'].reduce<Record<string, string>>((acc, name) => {
    const value = response.headers.get(name);
    if (value) acc[name] = value;
    return acc;
  }, {});
  return { ...json, ...headers };
}

function responseJson(response: Response) {
  return response.text().then((text) => {
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return { error: text };
    }
  });
}

function errorMessage(json: any, status: number) {
  return json?.body || json?.details || json?.error || `HyperBEAM upload failed with ${status}`;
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
