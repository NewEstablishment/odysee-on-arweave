import assert from 'node:assert/strict';

import {
  NATIVE_SUBSCRIPTION_REFERENCE_TYPE,
  nativeSubscriptionChannelId,
  nativeSubscriptionItem,
  nativeSubscriptionNotificationsDisabled,
  nativeSubscriptionReferenceKeys,
  normalizeNativeSubscriptions,
  sameNativeFollows,
  withNativeFollow,
  withoutNativeFollow,
} from '../../ui/util/nativeSubscriptions.ts';
import { normalizeReferenceMessage, referenceInitMessage } from '../../ui/util/nativeReferences.ts';

const id = (letter) => letter.repeat(43);
const profile = id('p');
const owner = id('o');
const native = id('n');
const legacy = 'ABCDEF0123456789abcdef0123456789abcdef01';

// One reference per account; its init carries the account so that
// `~query@1.0` finds it.
const keys = nativeSubscriptionReferenceKeys(profile);
assert.deepEqual(keys, { 'reference-type': NATIVE_SUBSCRIPTION_REFERENCE_TYPE, 'profile-id': profile });
const init = normalizeReferenceMessage(referenceInitMessage(id('i'), 100, keys), id('r'), owner);
assert.equal(init.payload['profile-id'], profile);

// Follow with the bell, unfollow, re-follow without it.
const channel = {
  channel_id: nativeSubscriptionChannelId(native),
  uri: `lbry://@creator#${native}`,
  name: '@creator',
  notifications_disabled: false,
};
const followed = withNativeFollow([], channel, 1000);
assert.deepEqual(followed, [{ ...channel, enabled_at: 1000 }]);
assert.deepEqual(withNativeFollow(followed, channel, 2000), followed, 'the bell keeps its time while it stays on');
assert.ok(sameNativeFollows(withNativeFollow(followed, channel, 2000), followed));
const muted = withNativeFollow(followed, { ...channel, notifications_disabled: true }, 3000);
assert.deepEqual(muted, [{ ...channel, notifications_disabled: true }]);
assert.equal(withNativeFollow(muted, channel, 4000)[0].enabled_at, 4000, 'turning the bell back on restarts it');
const unfollowed = withoutNativeFollow(followed, native);
assert.deepEqual(unfollowed, []);
const refollowed = withNativeFollow(unfollowed, { ...channel, notifications_disabled: true }, 5000);
assert.deepEqual(refollowed, [{ ...channel, notifications_disabled: true }]);

// The list round-trips through its signed item as the verifier reads it.
const legacyFollow = {
  channel_id: nativeSubscriptionChannelId(legacy),
  uri: `lbry://@legacy#${legacy}`,
  name: '@legacy',
  notifications_disabled: true,
};
assert.equal(legacyFollow.channel_id, legacy.toLowerCase());
const list = [...followed, legacyFollow];
const item = nativeSubscriptionItem(profile, list);
assert.equal(item['content-type'], 'text/plain; charset=utf-8');
const verified = { ...item, data: item.body, body: undefined };
assert.deepEqual(normalizeNativeSubscriptions(verified, profile), [followed[0], legacyFollow]);
assert.equal(normalizeNativeSubscriptions(verified, id('q')), null, 'another account’s list is not this one');
const withEntry = (entry) => ({ ...item, body: JSON.stringify([entry]) });
const entry = JSON.parse(item.body)[0];
assert.equal(normalizeNativeSubscriptions(withEntry({ ...entry, 'channel-id': 'short' }), profile), null);
assert.equal(normalizeNativeSubscriptions(withEntry({ ...entry, uri: 'https://x.example' }), profile), null);
assert.equal(normalizeNativeSubscriptions(withEntry({ ...entry, 'notifications-disabled': 'no' }), profile), null);
assert.equal(normalizeNativeSubscriptions(withEntry({ ...entry, 'enabled-at': -1 }), profile), null);
assert.equal(normalizeNativeSubscriptions({ ...item, body: '{' }, profile), null);
assert.deepEqual(
  normalizeNativeSubscriptions(withEntry({ ...entry, 'notifications-disabled': true }), profile)[0].enabled_at,
  undefined,
  'a muted follow has no bell time'
);
assert.deepEqual(
  normalizeNativeSubscriptions({ ...item, body: JSON.stringify([entry, { ...entry, name: '@dupe' }]) }, profile),
  [followed[0]],
  'one entry per channel'
);

assert.throws(() => nativeSubscriptionChannelId('creator'), /stable native profile ID or full legacy channel/);
assert.equal(nativeSubscriptionNotificationsDisabled(undefined), true);
assert.equal(nativeSubscriptionNotificationsDisabled(false), false);

console.log('native subscription tests passed');
