import { afterEach, beforeEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { createData } from 'warp-arbundles';
import { channelClaimTransaction, publicKey, randomPrivateKey } from '../../tests/scripts/legacy-wallet-fixture.mjs';
import { fetchLegacyChannel, legacyChannelAddress } from './legacyChannels';
import { verifyMessage } from './nativeMessageVerification';
import { nativeCommentItem, normalizeNativeComment } from './nativeComments';
import { referenceInitMessage } from './nativeReferences';

// A legacy channel is an account (`decisions/self-custody.md`, decision 4):
// items its claim's key signs (ANS-104 type 3) are the channel's, and items
// any other key signs are not.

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

type Served = { id: string; bytes: Uint8Array; owner?: string; fields?: Record<string, string> };

async function signed(fields: Record<string, any>, data: string, key: Uint8Array): Promise<Served> {
  const tags = Object.entries(fields).map(([name, value]) => ({ name, value: String(value) }));
  const signer = channelSigner(key);
  const item = createData(data, signer as any, { tags });
  await item.sign(signer as any);
  const id = await item.id;
  const bytes = new Uint8Array(item.getRaw());
  const { owner } = await verifyMessage(id, { read: async () => new Response(bytes) });
  return { id, bytes, owner, fields: Object.fromEntries(tags.map(({ name, value }) => [name.toLowerCase(), value])) };
}

async function commented(target: string, author: string, body: string, key: Uint8Array) {
  const { body: text, ...fields } = nativeCommentItem({ target, author, body } as any);
  const item = await signed({ ...fields, 'ao-data-key': 'body' }, text, key);
  return { item, reference: await signed(referenceInitMessage(item.id, 2000), '', key) };
}

describe('legacy channels as accounts', () => {
  const channelKey = new Uint8Array(randomPrivateKey());
  const otherKey = new Uint8Array(randomPrivateKey());
  const claim = channelClaimTransaction('@legacy', publicKey(Buffer.from(channelKey)), { title: 'Legacy' });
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
          .filter((item) => item.owner === authority && item.fields?.['reference-id'] === reference)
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
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("names a type-3 item's owner by the address of the claim's key", async () => {
    serve([]);
    const channel = await fetchLegacyChannel(node, claim.claimId);
    expect(channel).toMatchObject({ id: claim.claimId, name: '@legacy', title: 'Legacy' });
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
});
