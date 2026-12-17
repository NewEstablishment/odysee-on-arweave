// An account's follows are one `reference@1.0` (see `nativeReferences.ts`).
// Its value is the follow list: a signed item whose body lists each followed
// channel with its bell. A follow, a bell change, an unfollow and a re-follow
// each write a new list and a `set`. The init carries the account's channel
// ID (`profile-id`), so `~query@1.0` finds it; the init's signer owns it.
import { boundedText, hasControlCharacters } from './nativeMessageFields.ts';

export const NATIVE_SUBSCRIPTION_SCHEMA = 'odysee-subscription@1.0';
export const NATIVE_SUBSCRIPTION_TYPE = 'follows';
export const NATIVE_SUBSCRIPTION_REFERENCE_TYPE = 'odysee-follows';
// JSON as text: a stock node answers an `application/json` message with its
// body alone, and the wallet signer writes text bodies as the item's data.
export const NATIVE_SUBSCRIPTION_CONTENT_TYPE = 'text/plain; charset=utf-8';

export type NativeFollow = {
  // A native channel's ID, or a legacy channel's full claim ID.
  channel_id: string;
  uri: string;
  name: string;
  notifications_disabled: boolean;
  // When the bell was last turned on, in milliseconds.
  enabled_at?: number;
};

export function nativeSubscriptionReferenceKeys(profileId: string): Record<string, string> {
  return { 'reference-type': NATIVE_SUBSCRIPTION_REFERENCE_TYPE, 'profile-id': profileId };
}

export function nativeSubscriptionItem(profileId: string, follows: Array<NativeFollow>): Record<string, any> {
  return {
    schema: NATIVE_SUBSCRIPTION_SCHEMA,
    type: NATIVE_SUBSCRIPTION_TYPE,
    'profile-id': profileId,
    'content-type': NATIVE_SUBSCRIPTION_CONTENT_TYPE,
    body: JSON.stringify(
      follows.map((follow) => ({
        'channel-id': follow.channel_id,
        uri: follow.uri,
        name: follow.name,
        'notifications-disabled': follow.notifications_disabled,
        ...(follow.enabled_at !== undefined && { 'enabled-at': follow.enabled_at }),
      }))
    ),
  };
}

// Inputs must already have exact commitment verification. Null when the item
// is not the follow list of that account.
export function normalizeNativeSubscriptions(
  payload: Record<string, any>,
  profileId: string
): Array<NativeFollow> | null {
  const body = payload?.data ?? payload?.body;
  if (
    payload?.schema !== NATIVE_SUBSCRIPTION_SCHEMA ||
    payload.type !== NATIVE_SUBSCRIPTION_TYPE ||
    payload['profile-id'] !== profileId ||
    typeof body !== 'string'
  )
    return null;
  let entries: any;
  try {
    entries = JSON.parse(body);
  } catch {
    return null;
  }
  if (!Array.isArray(entries)) return null;
  const follows = new Map<string, NativeFollow>();
  for (const entry of entries) {
    const follow = normalizeFollow(entry);
    if (!follow) return null;
    if (!follows.has(follow.channel_id)) follows.set(follow.channel_id, follow);
  }
  return Array.from(follows.values()).sort(
    (left, right) => left.name.localeCompare(right.name) || left.channel_id.localeCompare(right.channel_id)
  );
}

// The list after a follow or a bell change. The bell's time is kept while it
// stays on.
export function withNativeFollow(
  follows: Array<NativeFollow>,
  follow: Omit<NativeFollow, 'enabled_at'>,
  now: number
): Array<NativeFollow> {
  const current = follows.find((entry) => entry.channel_id === follow.channel_id);
  const enabledAt = follow.notifications_disabled
    ? undefined
    : current && !current.notifications_disabled
      ? current.enabled_at
      : now;
  const next: NativeFollow = { ...follow, ...(enabledAt !== undefined && { enabled_at: enabledAt }) };
  return [...follows.filter((entry) => entry.channel_id !== follow.channel_id), next];
}

export function withoutNativeFollow(follows: Array<NativeFollow>, channelId: string): Array<NativeFollow> {
  return follows.filter((entry) => entry.channel_id !== channelId);
}

export function sameNativeFollows(left: Array<NativeFollow>, right: Array<NativeFollow>): boolean {
  return followsKey(left) === followsKey(right);
}

function followsKey(follows: Array<NativeFollow>): string {
  return JSON.stringify([...follows].sort((left, right) => left.channel_id.localeCompare(right.channel_id)));
}

// A followed channel's stable ID: a native channel's, or a legacy channel's
// full claim ID in lower case.
export function nativeSubscriptionChannelId(channelId: string): string {
  if (/^[A-Za-z0-9_-]{43}$/.test(channelId)) return channelId;
  if (/^[0-9a-f]{40}$/i.test(channelId)) return channelId.toLowerCase();
  throw new Error('Subscriptions require a stable native profile ID or full legacy channel claim ID');
}

export function nativeSubscriptionNotificationsDisabled(value?: boolean): boolean {
  return value ?? true;
}

function normalizeFollow(entry: any): NativeFollow | null {
  const channelId = entry?.['channel-id'];
  const enabledAt = entry?.['enabled-at'];
  const disabled = entry?.['notifications-disabled'];
  if (
    typeof channelId !== 'string' ||
    !(/^[A-Za-z0-9_-]{43}$/.test(channelId) || /^[0-9a-f]{40}$/.test(channelId)) ||
    typeof entry.uri !== 'string' ||
    !entry.uri.startsWith('lbry://') ||
    entry.uri.length > 4096 ||
    hasControlCharacters(entry.uri) ||
    typeof entry.name !== 'string' ||
    !boundedText(entry.name, 200) ||
    typeof disabled !== 'boolean' ||
    (enabledAt !== undefined && !(Number.isSafeInteger(enabledAt) && enabledAt > 0))
  )
    return null;
  return {
    channel_id: channelId,
    uri: entry.uri,
    name: entry.name,
    notifications_disabled: disabled,
    ...(enabledAt !== undefined && !disabled && { enabled_at: enabledAt }),
  };
}
