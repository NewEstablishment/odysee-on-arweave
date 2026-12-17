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
import type { WalletSigner, Write } from 'util/walletSigner';
import { activeWalletSigner, getHyperbeamAccount } from 'util/hyperbeamAccount';
import {
  fetchHyperbeamQueryPaths,
  fetchHyperbeamResolve,
  fetchHyperbeamUploadDelete,
  fetchHyperbeamUploadUpdate,
  fetchVerifiedNativeMessage,
} from 'util/hyperbeam';
import { sha256 } from 'util/nativeHls';
import { referenceInitMessage } from 'util/nativeReferences';
import {
  nativeUploadDescriptionItem,
  nativeUploadItem,
  nativeUploadLongDescription,
  type NativeUploadContent,
  type NativeUploadMetadata,
} from 'util/nativeUploads';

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
  return Boolean(hyperbeamNodeBase() && hasValue(publishPayload.claim_id) && hyperbeamReferenceId(claim));
}

export function canDeleteThroughHyperbeam(claim: any) {
  return Boolean(hyperbeamNodeBase() && claim?.value_type === 'stream' && hyperbeamReferenceId(claim));
}

// Edits and deletes set the upload's reference. See ui/util/nativeUploads.ts.
export async function updateThroughHyperbeam(claim: any, publishPayload: PublishParams): Promise<PublishResponse> {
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
  return normalizePublishResponse(updated);
}

export async function deleteThroughHyperbeam(claim: any): Promise<void> {
  await fetchHyperbeamUploadDelete(claim);
}

function hyperbeamReferenceId(claim: any) {
  return claim?.hyperbeam?.reference_id || '';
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
  const mediaType = file.type || publishPayload.content_type || 'application/octet-stream';
  const media = await fileMediaMetadata(file);
  const source = {
    name: publishPayload.name,
    filename: fileName(file, publishPayload),
    media_type: mediaType,
    size: file.size ? String(file.size) : undefined,
    channel_id: channel.claim_id,
    channel_name: channel.name,
    video_duration: media.video?.duration,
    video_width: media.video?.width,
    video_height: media.video?.height,
    audio_duration: media.audio?.duration,
  };
  const metadata = publishMetadata(publishPayload);
  const signer = activeWalletSigner();
  let content: NativeUploadContent | undefined;
  if (file.type === 'video/mp4') {
    const { uploadHls } = await import('./hlsUpload');
    const hls = await uploadHls(file, (pieces) => storeVideoItems(pieces, account.id, signer));
    if (hls) content = { playlist: hls.playlist };
  }
  const referenceId = await signer.write(async (write) => {
    const media = content || { data_id: await write(file, 'media') };
    const long = nativeUploadLongDescription(metadata.description);
    const descriptionId = long ? await write(nativeUploadDescriptionItem(long), 'upload description') : undefined;
    const itemId = await storeUploadItem(nativeUploadItem(source, media, metadata, descriptionId), signer, write);
    return write(referenceInitMessage(itemId, Date.now()), 'upload reference');
  });

  // Read back the signed reference to establish the committer and channel.
  // All writes are committed by now, so a missed readback is retried once
  // and then reported without pretending the upload failed.
  const uri = `lbry://immutable_${referenceId}`;
  let claim = (await fetchHyperbeamResolve({ urls: [uri] }))?.[uri];
  if (!claim || claim.error) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    claim = (await fetchHyperbeamResolve({ urls: [uri] }))?.[uri];
  }
  if (!claim || claim.error) {
    throw new Error(
      `HyperBEAM stored upload ${referenceId} but could not verify it yet. Check your uploads before publishing again.`
    );
  }

  if (claim.hyperbeam?.owner !== (await signer.owner())) throw new Error('The upload signer changed.');
  return normalizePublishResponse(claim);
}

// A retry reuses the pieces an earlier attempt stored, even one whose reply
// was lost: the account's own, with the same bytes. The rest are signed in
// one wallet request. The signed playlist binds each exact ID and digest.
export async function storeVideoItems(
  pieces: Array<{ body: Blob; hash: string }>,
  profile: string,
  signer: WalletSigner
): Promise<Array<string>> {
  const owner = await signer.owner();
  const ids = await Promise.all(
    pieces.map(async ({ body, hash }) => {
      for (const id of await fetchHyperbeamQueryPaths({ 'channel-id': profile, 'hls-key': hash })) {
        const item = await fetchVerifiedNativeMessage(id);
        if (!item) throw new Error('Could not verify the previous upload. Retry publishing.');
        if (item.owner !== owner || item.payload['hls-key'] !== hash || item.payload['content-type'] !== body.type)
          continue;
        if ((await sha256(item.payload.data)) === hash) return id;
      }
      return undefined;
    })
  );
  const missing = pieces.filter((_, index) => !ids[index]);
  const stored = missing.length
    ? await signer.store(
        missing.map(({ body, hash }) => ({ body, fields: { 'channel-id': profile, 'hls-key': hash } })),
        'video piece'
      )
    : [];
  return ids.map((id) => id || stored.shift());
}

// A retry can find the upload item of an earlier attempt that lost its reply.
async function storeUploadItem(message: Record<string, any>, signer: WalletSigner, write: Write) {
  const paths = await fetchHyperbeamQueryPaths({ name: message.name, title: message.title, type: message.type });
  if (paths.length) {
    const owner = await signer.owner();
    for (const id of paths) {
      const item = await fetchVerifiedNativeMessage(id);
      if (!item || item.owner !== owner) continue;
      const { payload } = item;
      if ((payload.data ?? payload.body) !== message.body) continue;
      const keys = Object.keys(message).filter((key) => key !== 'body');
      if (Object.keys(payload).filter((key) => !['data', 'body'].includes(key)).length !== keys.length) continue;
      if (keys.every((key) => String(payload[key.toLowerCase()]) === stored(message[key]))) return id;
    }
  }
  return write(message, 'upload');
}

// A field as a signed tag carries it: structured values as JSON text.
function stored(field: any) {
  return field !== null && typeof field === 'object' ? JSON.stringify(field) : String(field);
}

function publishMetadata(publishPayload: PublishParams): NativeUploadMetadata {
  const payload = publishPayload as any;
  const metadata = METADATA_KEYS.reduce<Record<string, any>>((metadata, key) => {
    // Empty strings and lists are explicit clears; only absent values are omitted.
    if (payload[key] !== undefined && payload[key] !== null) metadata[key] = payload[key];
    return metadata;
  }, {});
  // Thumbnails on this node are kept node-relative.
  const base = hyperbeamNodeBase();
  if (metadata.thumbnail_url?.startsWith(base + '/'))
    metadata.thumbnail_url = metadata.thumbnail_url.slice(base.length);
  return metadata;
}

function normalizePublishResponse(claim: any): PublishResponse {
  if (claim?.value_type !== 'stream' || claim.hyperbeam?.commitment_verification !== 'verified')
    throw new Error('HyperBEAM upload response did not include a published claim.');

  const publishedUri = publishedUriFromClaim(claim);
  return {
    outputs: [
      {
        ...claim,
        permanent_url: publishedUri,
        canonical_url: publishedUri,
        short_url: publishedUri,
      },
    ],
  };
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

function publishedUriFromClaim(claim: any) {
  const channel = claim.signing_channel;
  const channelBaseUrl = channel?.short_url || channel?.canonical_url || channel?.permanent_url;
  if (channelBaseUrl) return `${channelBaseUrl}/${claim.name}`;
  return `lbry://${claim.name}#${claim.claim_id}`;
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
