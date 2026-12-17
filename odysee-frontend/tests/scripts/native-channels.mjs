import assert from 'node:assert/strict';
import { nativeChannelItem, normalizeNativeChannel, validProfileMetadata } from '../../ui/util/nativeChannels.ts';
import {
  normalizeReferenceMessage,
  referenceAuthority,
  referenceInitMessage,
  referenceSetMessage,
  referenceTombstone,
} from '../../ui/util/nativeReferences.ts';

const id = (char) => char.repeat(43);
const owner = id('o');

// Signup: the first profile item is the handle alone, and the channel is a
// reference init that names it. The init's signer owns the channel.
const signup = nativeChannelItem(' creator ');
assert.deepEqual(signup, { type: 'channel', name: 'creator' });
assert.deepEqual(normalizeNativeChannel(signup), {
  name: 'creator',
  title: 'creator',
  description: '',
  avatar_id: '',
  banner_id: '',
});
const init = normalizeReferenceMessage(referenceInitMessage(id('p'), 1000), id('c'), owner);
assert.equal(init.is_init, true);
assert.equal(init.reference_value, id('p'));
assert.equal(referenceAuthority(init), owner);

// An edit: a new item with the same handle and the metadata, then a set.
const metadata = { title: ' New title ', description: 'Bio', avatar_id: id('i'), banner_id: '' };
const edit = nativeChannelItem('creator', metadata);
assert.deepEqual(edit, {
  type: 'channel',
  name: 'creator',
  title: 'New title',
  description: 'Bio',
  'avatar-id': id('i'),
});
assert.deepEqual(normalizeNativeChannel(edit), { name: 'creator', ...metadata, title: 'New title' });
const set = normalizeReferenceMessage(referenceSetMessage(id('c'), id('e'), 2000), id('s'), owner);
assert.equal(set.is_init, false);
assert.equal(set.reference_id, id('c'));
assert.equal(set.reference_value, id('e'));

// A cleared bio or image is absent from the next item.
assert.deepEqual(
  normalizeNativeChannel(nativeChannelItem('creator', { ...metadata, description: '', avatar_id: '' })),
  {
    name: 'creator',
    title: 'New title',
    description: '',
    avatar_id: '',
    banner_id: '',
  }
);
// A long bio is the item's data.
const { description, ...fields } = nativeChannelItem('creator', { ...metadata, description: 'x'.repeat(400) });
assert.equal(normalizeNativeChannel({ ...fields, data: description }).description, description);

// Only channel items are channels.
assert.equal(normalizeNativeChannel({ ...signup, schema: 'odysee-comment@1.0' }), null);
assert.equal(normalizeNativeChannel({ type: 'video', name: 'creator' }), null);
assert.equal(normalizeNativeChannel({ type: 'channel', name: ' ' }), null);
assert.equal(normalizeNativeChannel({ ...edit, 'avatar-id': 'javascript:alert(1)' }), null);
assert.equal(normalizeNativeChannel(referenceTombstone(id('c'))), null);

assert.equal(validProfileMetadata({ ...metadata, title: ' ' }), false);
assert.equal(validProfileMetadata({ ...metadata, description: 'x'.repeat(5001) }), false);
assert.equal(validProfileMetadata({ ...metadata, banner_id: 'javascript:alert(1)' }), false);
assert.throws(() => nativeChannelItem('creator', { ...metadata, title: '' }), /display name/);
assert.throws(() => nativeChannelItem(' '), /name is required/);
console.log('native channel reference tests passed');
