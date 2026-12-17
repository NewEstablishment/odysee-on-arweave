// A channel is a `reference@1.0` (see `nativeReferences.ts`) whose ID is the
// channel's identity: uploads, comments, playlists and follows name it. The
// reference points to the profile item: a signed item of type `channel` with
// the handle (`name`) and, once edited, the display name (`title`), the bio
// (`description`) and the IDs of the avatar and banner images. A profile edit
// is a new item with the same handle and a `set` on the reference. The
// reference's authority owns the channel.

export const NATIVE_CHANNEL_TYPE = 'channel';
const idPattern = /^[A-Za-z0-9_-]{43}$/;

export type ProfileMetadata = {
  title: string;
  description: string;
  avatar_id: string;
  banner_id: string;
};

export type NativeChannelProfile = ProfileMetadata & { name: string };

export function validProfileMetadata(input: any): input is ProfileMetadata {
  return Boolean(
    input &&
    typeof input.title === 'string' &&
    input.title.trim() &&
    input.title.length <= 200 &&
    typeof input.description === 'string' &&
    input.description.length <= 5000 &&
    [input.avatar_id, input.banner_id].every((id) => typeof id === 'string' && (id === '' || idPattern.test(id)))
  );
}

// The profile item: the handle alone at signup, with the metadata after an edit.
export function nativeChannelItem(name: string, metadata?: ProfileMetadata): Record<string, any> {
  const handle = String(name || '').trim();
  if (!handle) throw new Error('A name is required.');
  if (metadata && !validProfileMetadata(metadata))
    throw new Error('Enter a display name (up to 200 characters), bio (up to 5000), and valid image IDs.');
  return Object.fromEntries(
    Object.entries({
      type: NATIVE_CHANNEL_TYPE,
      name: handle,
      title: metadata?.title.trim(),
      description: metadata?.description,
      'avatar-id': metadata?.avatar_id,
      'banner-id': metadata?.banner_id,
    }).filter(([, value]) => value)
  );
}

// Inputs must already have exact commitment verification. A long bio is the
// item's data.
export function normalizeNativeChannel(payload: Record<string, any>): NativeChannelProfile | null {
  if (payload?.type !== NATIVE_CHANNEL_TYPE || payload.schema !== undefined || typeof payload.name !== 'string')
    return null;
  const name = payload.name.trim();
  const title = payload.title ?? name;
  const profile = {
    name,
    title,
    description: payload.description ?? payload.body ?? payload.data ?? '',
    avatar_id: payload['avatar-id'] ?? '',
    banner_id: payload['banner-id'] ?? '',
  };
  return name && validProfileMetadata(profile) ? profile : null;
}
