import { HLS_TYPE } from './nativeHls.ts';

// An upload is ordinary permaweb data named by a `reference@1.0` (see
// `nativeReferences.ts`), whose ID is the upload's identity. The reference
// points to the upload item: an ANS-110 item with the metadata as tags
// (Title, Type, Description, one Topic per tag, and the fields the page
// shows). A video's item is its HLS playlist. Any other file's item names
// the stored bytes by `data-id`, so that reading the metadata never reads the
// file. A metadata edit is a new item with the same content and a `set` on
// the reference. A delete is a `set` to a tombstone item.

export const NATIVE_UPLOAD_TYPES = ['video', 'music', 'image', 'blog-post', 'social-post'];
// ANS-110 bounds. A longer description is its own text item, `description-id`.
export const NATIVE_UPLOAD_TITLE_CHARS = 150;
export const NATIVE_UPLOAD_DESCRIPTION_CHARS = 300;
export const NATIVE_UPLOAD_DESCRIPTION_TYPE = 'text/plain; charset=utf-8';
const NATIVE_UPLOAD_DELETED = 'deleted';

export type NativeUploadMetadata = {
  title?: string;
  description?: string;
  thumbnail_url?: string;
  license?: string;
  license_url?: string;
  release_time?: number | string;
  tags?: Array<string>;
  languages?: Array<string>;
};

export type NativeUploadSource = {
  name: string;
  filename?: string;
  media_type: string;
  size?: string;
  channel_id?: string;
  channel_name?: string;
  video_duration?: number;
  video_width?: number;
  video_height?: number;
  audio_duration?: number;
};

// An HLS playlist is the item's own body. Other files are separate items.
export type NativeUploadContent = { playlist: string } | { data_id: string; streaming_url: string };

export type NativeUpload = {
  type: string;
  source: NativeUploadSource;
  content: NativeUploadContent;
  metadata: NativeUploadMetadata & {
    title: string;
    description: string;
    tags: Array<string>;
    languages: Array<string>;
  };
  description_id?: string;
};

// ANS-110 asset type for a media type.
export function nativeUploadType(mediaType: string): string {
  const media = String(mediaType || '').toLowerCase();
  if (media.startsWith('video/')) return 'video';
  if (media.startsWith('audio/')) return 'music';
  if (media.startsWith('image/')) return 'image';
  if (media.startsWith('text/markdown')) return 'blog-post';
  return 'social-post';
}

// Search filters: the MIME major type and whether a tag marks mature content.
export function nativeUploadSearchFields(tags?: Array<string>, contentType?: string) {
  return {
    ...(contentType && { media: contentType.split('/')[0].toLowerCase() }),
    nsfw: tags?.some((tag) => /^(nsfw|mature)$/i.test(tag.trim())) ? 1 : 0,
  };
}

// The full description when it does not fit the ANS-110 field.
export function nativeUploadLongDescription(description?: string): string | undefined {
  return Array.from(description || '').length > NATIVE_UPLOAD_DESCRIPTION_CHARS ? description : undefined;
}

export function nativeUploadDescriptionItem(description: string): Record<string, any> {
  return { body: description, 'content-type': NATIVE_UPLOAD_DESCRIPTION_TYPE };
}

export function nativeUploadDescription(payload: Record<string, any>): string | null {
  const text = payload?.data ?? payload?.body;
  return payload?.['content-type'] === NATIVE_UPLOAD_DESCRIPTION_TYPE && typeof text === 'string' ? text : null;
}

// The item for a new upload, or for an edit with the current source and content.
export function nativeUploadItem(
  source: NativeUploadSource,
  content: NativeUploadContent,
  metadata: NativeUploadMetadata,
  descriptionId?: string
): Record<string, any> {
  const name = String(source.name || '').trim();
  const title = String(metadata.title || '').trim();
  if (!name) throw new Error('An upload needs a URL name.');
  if (!title || Array.from(title).length > NATIVE_UPLOAD_TITLE_CHARS)
    throw new Error(`Upload titles must be 1 to ${NATIVE_UPLOAD_TITLE_CHARS} characters.`);
  if (nativeUploadLongDescription(metadata.description) && !descriptionId)
    throw new Error('A long description needs its own item.');
  const topics = new Map<string, string>();
  for (const topic of metadata.tags || []) {
    const key = topic.toLowerCase();
    if (!topics.has(key)) topics.set(key, topic);
  }
  return compact({
    ...('playlist' in content
      ? { body: content.playlist, 'content-type': HLS_TYPE }
      : { 'data-id': content.data_id, 'streaming-url': content.streaming_url }),
    title,
    type: nativeUploadType(source.media_type),
    description: Array.from(metadata.description || '')
      .slice(0, NATIVE_UPLOAD_DESCRIPTION_CHARS)
      .join(''),
    'description-id': descriptionId,
    name,
    filename: source.filename,
    'media-type': source.media_type,
    ...nativeUploadSearchFields(metadata.tags, source.media_type),
    'source-size': source.size,
    'video-duration': source.video_duration,
    'video-width': source.video_width,
    'video-height': source.video_height,
    'audio-duration': source.audio_duration,
    'channel-id': source.channel_id,
    'channel-name': source.channel_name,
    languages: metadata.languages || [],
    'thumbnail-url': metadata.thumbnail_url || undefined,
    license: metadata.license || undefined,
    'license-url': metadata.license_url || undefined,
    'release-time': metadata.release_time || undefined,
    // Spaces and + introduce types, dots scope keys in the singleton parser.
    ...Object.fromEntries(
      Array.from(topics.values(), (topic) => [`Topic:${encodeURIComponent(topic).replaceAll('.', '%2E')}`, topic])
    ),
  });
}

// A tombstone names the reference it ends, so that it is never another's.
export function nativeUploadTombstone(referenceId: string): Record<string, any> {
  return { state: NATIVE_UPLOAD_DELETED, 'reference-id': referenceId };
}

export function isNativeUploadTombstone(payload: Record<string, any>, referenceId: string): boolean {
  return payload?.state === NATIVE_UPLOAD_DELETED && payload['reference-id'] === referenceId && !payload.type;
}

// Inputs must already have exact commitment verification. Returns null for
// anything that is not an upload item, including a tombstone. The description
// is the ANS-110 field; `description_id` names the full text when it is longer.
export function normalizeNativeUpload(payload: Record<string, any>): NativeUpload | null {
  const type = stringField(payload, 'type');
  const title = stringField(payload, 'title')?.trim();
  const name = stringField(payload, 'name')?.trim();
  const mediaType = stringField(payload, 'media-type');
  const descriptionId = stringField(payload, 'description-id');
  if (
    !type ||
    !NATIVE_UPLOAD_TYPES.includes(type) ||
    !title ||
    !name ||
    !mediaType ||
    (descriptionId !== undefined && !isId(descriptionId))
  )
    return null;
  let content: NativeUploadContent;
  const body = payload.data ?? payload.body;
  if (payload['content-type'] === HLS_TYPE) {
    if (typeof body !== 'string' || !body.startsWith('#EXTM3U')) return null;
    content = { playlist: body };
  } else {
    const dataId = stringField(payload, 'data-id');
    const streamingUrl = stringField(payload, 'streaming-url');
    if (!dataId || !isId(dataId) || body !== undefined) return null;
    // Only the two byte fields of the named item can be read.
    const read = '/~cache@1.0/read/';
    if (streamingUrl !== `${read}data?read=${dataId}` && streamingUrl !== `${read}body?read=${dataId}`) return null;
    content = { data_id: dataId, streaming_url: streamingUrl };
  }
  return {
    type,
    source: {
      name,
      filename: stringField(payload, 'filename'),
      media_type: mediaType,
      size: stringField(payload, 'source-size'),
      channel_id: stringField(payload, 'channel-id'),
      channel_name: stringField(payload, 'channel-name'),
      video_duration: numberField(payload, 'video-duration'),
      video_width: numberField(payload, 'video-width'),
      video_height: numberField(payload, 'video-height'),
      audio_duration: numberField(payload, 'audio-duration'),
    },
    content,
    metadata: {
      title,
      description: stringField(payload, 'description') ?? '',
      tags: Object.keys(payload)
        .filter((key) => /^topic:/i.test(key))
        .map((key) => String(payload[key])),
      languages: listField(payload, 'languages'),
      thumbnail_url: stringField(payload, 'thumbnail-url'),
      license: stringField(payload, 'license'),
      license_url: stringField(payload, 'license-url'),
      release_time: numberField(payload, 'release-time'),
    },
    description_id: descriptionId,
  };
}

function isId(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

function compact(source: Record<string, any>): Record<string, any> {
  return Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined && value !== null));
}

function listField(source: Record<string, any>, key: string): Array<string> {
  const raw = source[key];
  if (raw === undefined || raw === null || raw === '') return [];
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string' && raw.startsWith('[')) {
    try {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) return list.map(String);
    } catch {
      // A single value can start with a bracket.
    }
  }
  return [String(raw)];
}

function stringField(source: Record<string, any>, key: string): string | undefined {
  const raw = source[key];
  return raw === undefined || raw === null || raw instanceof Uint8Array ? undefined : String(raw);
}

function numberField(source: Record<string, any>, key: string): number | undefined {
  const raw = source[key];
  if (raw === undefined || raw === null || raw === '') return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}
