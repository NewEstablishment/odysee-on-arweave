import { afterEach, beforeEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { createData } from 'warp-arbundles';
import { channelClaimTransaction, publicKey, randomPrivateKey } from '../../tests/scripts/legacy-wallet-fixture.mjs';
import { fetchLegacyChannel, legacyChannelAddress, legacyProfileReferenceKeys } from './legacyChannels';
import { verifyMessage } from './nativeMessageVerification';
import { nativeChannelItem } from './nativeChannels';
import { nativeCommentItem, normalizeNativeComment } from './nativeComments';
import { referenceInitMessage, referenceSetMessage } from './nativeReferences';
import { hyperbeamReadUrl } from './hyperbeamRead';

// A legacy channel is an account (`decisions/self-custody.md`, decision 4):
// items its claim's key signs (ANS-104 type 3) are the channel's, and items
// any other key signs are not. Its profile edits are a reference that key
// signs, pinned to the claim (`decisions/legacy-migration.md`).

// An Ethereum-style signer of a secp256k1 key, as a wallet signs type 3:
// EIP-191 over the deep hash, `r ‖ s ‖ v`.
function channelSigner(key: Uint8Array) {
  return {
    publicKey: Buffer.from(secp256k1.getPublicKey(key, false)),
    signatureType: 3,
    signatureLength: 65,
    ownerLength: 65,
    sign(message: Uint8Array) {
      const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${message.length}`);
      const digest = keccak_256(new Uint8Array([...prefix, ...message]));
      const signature = secp256k1.sign(digest, key, { prehash: false, format: 'recovered' });
      return Uint8Array.of(...signature.subarray(1), signature[0] + 27);
    },
  };
}

type Served = {
  id: string;
  bytes: Uint8Array;
  owner?: string;
  committer?: string;
  fields?: Record<string, string>;
};

async function signed(fields: Record<string, any>, data: string, key: Uint8Array): Promise<Served> {
  const tags = Object.entries(fields).map(([name, value]) => ({ name, value: String(value) }));
  const signer = channelSigner(key);
  const item = createData(data, signer as any, { tags });
  await item.sign(signer as any);
  const id = await item.id;
  const bytes = new Uint8Array(item.getRaw());
  const { owner, committers } = await verifyMessage(id, { read: async () => new Response(bytes) });
  return {
    id,
    bytes,
    owner,
    committer: committers[0],
    fields: Object.fromEntries(tags.map(({ name, value }) => [name.toLowerCase(), value])),
  };
}

// A profile item as the page writes one for the channel `@legacy`.
function profileItem(title: string, key: Uint8Array, avatar = '') {
  const item = nativeChannelItem('@legacy', { title, description: `${title} bio`, avatar_id: avatar, banner_id: '' });
  return signed(item, '', key);
}

async function commented(target: string, author: string, body: string, key: Uint8Array) {
  const { body: text, ...fields } = nativeCommentItem({ target, author, body } as any);
  const item = await signed({ ...fields, 'ao-data-key': 'body' }, text, key);
  return { item, reference: await signed(referenceInitMessage(item.id, 2000), '', key) };
}

describe('legacy channels as accounts', () => {
  const channelKey = new Uint8Array(randomPrivateKey());
  const otherKey = new Uint8Array(randomPrivateKey());
  const thumbnail = 'https://spee.ch/legacy.png';
  const claim = channelClaimTransaction('@legacy', publicKey(Buffer.from(channelKey)), { title: 'Legacy', thumbnail });
  const claimRead = { id: `~lbry@1.0/claims/${claim.claimId}`, bytes: new Uint8Array(claim.raw) };
  const target = 'L8mX72xQstkZzKo8z_nSB9avvXeBzyPQny1HeQ2nvVI';
  const node = 'http://127.0.0.1:19523';

  // The node: items and the claim by their read paths, and the indexes.
  function serve(items: Array<Served>, owner?: string) {
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      const { pathname, searchParams } = new URL(url, node);
      if (pathname === '/~query@1.0/only') {
        const { only, ...selectors } = JSON.parse(options.body as string);
        const match = (item: Served) => only.every((key: string) => item.fields?.[key] === selectors[key]);
        return Response.json(items.filter((item) => item.fields && match(item)).map((item) => item.id));
      }
      if (pathname === '/~query@1.0/graphql') {
        const { query } = JSON.parse(options.body as string);
        const [, authority, reference] = query.match(/owners: \["([\w-]+)"\].*values: \["([\w-]+)"\]/);
        const edges = items
          .filter((item) => item.committer === authority && item.fields?.['reference-id'] === reference)
          .map((item) => ({ node: { id: item.id, block: null, tags: [] }, cursor: item.id }));
        return Response.json({ data: { transactions: { pageInfo: { hasNextPage: false }, edges } } });
      }
      if (pathname.endsWith('/commit/committers')) return Response.json({ 1: owner });
      const item = [claimRead, ...items].find((entry) => entry.id === searchParams.get('read'));
      return item ? new Response(new Uint8Array(item.bytes)) : new Response(null, { status: 404 });
    });
  }

  beforeEach(() => {
    vi.stubGlobal('window', { location: new URL(node), navigator: { language: 'en' }, history: {} });
  });

  afterEach(() => {
    vi.doUnmock('./hyperbeamAccount');
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("names a type-3 item's owner by the address of the claim's key", async () => {
    serve([]);
    const channel = await fetchLegacyChannel(node, claim.claimId);
    expect(channel).toMatchObject({ id: claim.claimId, name: '@legacy', title: 'Legacy', thumbnail_url: thumbnail });
    const address = await legacyChannelAddress(Buffer.from(publicKey(Buffer.from(channelKey))).toString('hex'));
    expect(channel.owner).toBe(address);
    expect((await signed({ type: 'test' }, 'x', channelKey)).owner).toBe(address);
    expect((await signed({ type: 'test' }, 'x', otherKey)).owner).not.toBe(address);
  });

  it('takes a legacy claim ID as a comment author', () => {
    const comment = nativeCommentItem({ target, author: claim.claimId, body: 'Hi' } as any);
    expect(normalizeNativeComment(comment)?.author).toBe(claim.claimId);
    expect(normalizeNativeComment({ ...comment, author: claim.claimId.toUpperCase() })).toBeNull();
  });

  it("shows a comment as the legacy channel's only when its key signed it", async () => {
    const genuine = await commented(target, claim.claimId, 'From the channel', channelKey);
    const forged = await commented(target, claim.claimId, 'From someone else', otherKey);
    serve([genuine.item, genuine.reference, forged.item, forged.reference]);
    const { fetchHyperbeamCommentList } = await import('./hyperbeam');
    const list = await fetchHyperbeamCommentList({ claim_id: target });
    const byText = Object.fromEntries(list.items.map((item) => [item.comment, item]));
    expect(byText['From the channel']).toMatchObject({
      comment_id: genuine.reference.id,
      channel_id: claim.claimId,
      channel_name: '@legacy',
      channel_url: `lbry://@legacy#${claim.claimId}`,
    });
    expect(byText['From someone else'].channel_id).toBeUndefined();
    expect(byText['From someone else'].channel_name).toBeUndefined();
  });

  it('signs in as the legacy channel only with its key', async () => {
    serve([]);
    const address = await legacyChannelAddress(Buffer.from(publicKey(Buffer.from(channelKey))).toString('hex'));
    const other = await legacyChannelAddress(Buffer.from(publicKey(Buffer.from(otherKey))).toString('hex'));
    const { verifyHyperbeamAccountProfile, fetchHyperbeamProfile } = await import('./hyperbeam');
    const account = { id: claim.claimId, name: '@legacy' };
    expect(await verifyHyperbeamAccountProfile(account, address)).toBe(true);
    expect(await verifyHyperbeamAccountProfile(account, other)).toBe(false);
    expect(await verifyHyperbeamAccountProfile({ ...account, name: '@other' }, address)).toBe(false);
    expect(await verifyHyperbeamAccountProfile({ ...account, id: '0'.repeat(40) }, address)).toBe(false);
    const profile = await fetchHyperbeamProfile(claim.claimId);
    expect(profile).toMatchObject({ claim_id: claim.claimId, name: '@legacy', value_type: 'channel' });
    expect(profile.hyperbeam.owner).toBe(address);
  });
  it("shows the claim's thumbnail wherever the channel shows", async () => {
    serve([]);
    const { fetchHyperbeamProfile, fetchHyperbeamResolve } = await import('./hyperbeam');
    // The account's own channel, as the header and the editor read it.
    const profile = await fetchHyperbeamProfile(claim.claimId);
    expect(profile.value.thumbnail).toEqual({ url: thumbnail });
    const uri = `lbry://@legacy#${claim.claimId}`;
    expect((await fetchHyperbeamResolve({ urls: [uri] }))[uri].value.thumbnail).toEqual({ url: thumbnail });
  });

  it("shows the profile the claim's key last set, and no other key's", async () => {
    const avatar = 'A'.repeat(43);
    const keys = legacyProfileReferenceKeys(claim.claimId);
    const first = await profileItem('First edit', channelKey);
    const init = await signed(referenceInitMessage(first.id, 1000, keys), '', channelKey);
    const second = await profileItem('Second edit', channelKey, avatar);
    const set = await signed(referenceSetMessage(init.id, second.id, 2000), '', channelKey);
    // Another key: a newer reference pinned to the claim, and a set on the
    // channel's own.
    const forged = await profileItem('Takeover', otherKey);
    const forgedInit = await signed(referenceInitMessage(forged.id, 5000, keys), '', otherKey);
    const forgedSet = await signed(referenceSetMessage(init.id, forged.id, 9000), '', otherKey);
    serve([forged, forgedInit, forgedSet, first, init, second, set]);
    const { fetchHyperbeamProfile, fetchHyperbeamResolve, verifyHyperbeamAccountProfile } = await import('./hyperbeam');
    const edited = {
      title: 'Second edit',
      description: 'Second edit bio',
      thumbnail: { url: hyperbeamReadUrl(node, avatar) },
    };
    expect(await fetchHyperbeamProfile(claim.claimId)).toMatchObject({
      claim_id: claim.claimId,
      name: '@legacy',
      value: edited,
      hyperbeam: { item_id: second.id, avatar_id: avatar },
    });
    // The channel page, and a read of the reference or of an edit, show the
    // channel with its edit.
    const uris = [`lbry://@legacy#${claim.claimId}`, `lbry://immutable_${init.id}`, `lbry://immutable_${second.id}`];
    const resolved = await fetchHyperbeamResolve({ urls: uris });
    for (const uri of uris) expect(resolved[uri]).toMatchObject({ claim_id: claim.claimId, value: edited });
    // The reference is not a channel of its own.
    const address = await legacyChannelAddress(Buffer.from(publicKey(Buffer.from(channelKey))).toString('hex'));
    expect(await verifyHyperbeamAccountProfile({ id: init.id, name: '@legacy' }, address)).toBe(false);
  });

  it('saves an edit signed by the channel key: the reference at the first edit, then a set', async () => {
    const items: Array<Served> = [];
    serve(items);
    const address = await legacyChannelAddress(Buffer.from(publicKey(Buffer.from(channelKey))).toString('hex'));
    // The account is the legacy channel; its wallet holds the channel key.
    vi.doMock('./hyperbeamAccount', () => ({
      getHyperbeamAccount: () => ({ id: claim.claimId, name: '@legacy', wallet: { provider: 'permaweb', address } }),
      activeWalletSigner: () => ({
        owner: async () => address,
        write: (action: any) =>
          action(async (message: Record<string, any>) => {
            const item = await signed(message, '', channelKey);
            items.push(item);
            return item.id;
          }),
      }),
    }));
    const { fetchHyperbeamProfile, fetchHyperbeamProfileSave } = await import('./hyperbeam');
    const loaded = await fetchHyperbeamProfile(claim.claimId);
    expect(loaded).toMatchObject({ is_my_output: true, value: { title: 'Legacy', thumbnail: { url: thumbnail } } });

    const metadata = { title: 'Edited', description: 'New bio', avatar_id: '', banner_id: '' };
    const saved = await fetchHyperbeamProfileSave(claim.claimId, loaded.hyperbeam.item_id, metadata);
    expect(saved.value).toMatchObject({ title: 'Edited', description: 'New bio', thumbnail: { url: thumbnail } });
    const [item, init] = items;
    expect(item.fields).toMatchObject({ type: 'channel', name: '@legacy', title: 'Edited' });
    expect(init.fields).toMatchObject({
      device: 'reference@1.0',
      'reference-type': 'odysee-profile',
      'profile-id': claim.claimId,
      'reference-value': item.id,
    });
    expect(items.map((written) => written.owner)).toEqual([address, address]);

    // An editor opened before that edit cannot overwrite it; the next edit
    // is a set on the same reference.
    await expect(fetchHyperbeamProfileSave(claim.claimId, loaded.hyperbeam.item_id, metadata)).rejects.toThrow(
      'This profile changed'
    );
    const avatar = 'B'.repeat(43);
    const again = await fetchHyperbeamProfileSave(claim.claimId, saved.hyperbeam.item_id, {
      ...metadata,
      title: 'Edited again',
      avatar_id: avatar,
    });
    expect(again.value).toMatchObject({ title: 'Edited again', thumbnail: { url: hyperbeamReadUrl(node, avatar) } });
    expect(items).toHaveLength(4);
    expect(items[3].fields).toMatchObject({ 'reference-id': init.id, 'reference-value': items[2].id });
  });
});
