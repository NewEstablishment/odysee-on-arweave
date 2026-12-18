import assert from 'node:assert/strict';
import { walletSigner } from '../../ui/util/walletSigner.ts';
import { verifyNativeMessage } from '../../ui/util/nativeMessageVerification.ts';
import { nativeChannelItem } from '../../ui/util/nativeChannels.ts';
import {
  newerReference,
  normalizeReferenceMessage,
  referenceAuthority,
  referenceInitMessage,
  referenceQueryPage,
  referenceSetsQuery,
  referenceSigner,
  selectReferenceSet,
} from '../../ui/util/nativeReferences.ts';
import { browserWallet, testWallet } from './test-wallet.mjs';

let actions = Promise.resolve();

// The account type of a smoke's wallets: `rsa` (ANS-104 type 1) or `secp256k1`
// (type 3).
const account = () => testWallet(process.env.TEST_WALLET_KIND || 'rsa');

// The page's signer for this wallet. Uses run one at a time: the page finds
// its wallet on `window`. A failed dispatch fails the use.
function withSigner(node, wallet, use) {
  const run = actions.then(() => {
    const wander = wallet.flavor === 'wander';
    globalThis.window = Object.assign(globalThis.window || {}, {
      permawebConnect: wander ? undefined : wallet.provider,
      arweaveWallet: wander ? wallet.provider : undefined,
    });
    return use(
      walletSigner(node, browserWallet(wallet), (_ids, error) => {
        throw error;
      })
    );
  });
  actions = run.catch(() => {});
  return run;
}

// One user action, written as the page writes it: the wallet signs each item,
// the node stores it, and the wallet dispatches the action's items together.
export const act = (node, wallet, action) => withSigner(node, wallet, (signer) => signer.write(action));

// Video pieces: signed in one wallet request, stored, never dispatched.
export const storePieces = (node, wallet, pieces) =>
  withSigner(node, wallet, (signer) => signer.store(pieces, 'video piece'));

// Private data, which needs no node: the account's key to seal to, and its
// wallet's decrypt.
export const recipient = (wallet) => withSigner('', wallet, (signer) => signer.recipient());
export const unwrapper = (wallet) => (wrapped, wrap) =>
  withSigner('', wallet, (signer) => signer.unwrap(wrapped, wrap));

export async function writeMessage(node, message, wallet = account()) {
  const id = await act(node, wallet, (write) => write(message, 'message'));
  assert.match(id, /^[\w-]{43}$/);
  return { id, wallet };
}

// The page's verification of a message the node serves.
export function verifiedMessage(node, id) {
  return verifyNativeMessage(id, {
    read: (messageId, accept) => fetch(node + '/' + messageId, { headers: { accept } }),
  });
}

async function exact(node, id) {
  const response = await fetch(node + '/~cache@1.0/read?read=' + id + '&accept-bundle=true', {
    headers: { accept: 'application/json' },
  });
  assert.ok(response.ok, 'read failed for ' + id);
  const record = await response.json();
  assert.ok(record.commitments[id]?.committer);
  record.commitments = { [id]: record.commitments[id] };
  return record;
}

// The node's own verification of the stored record.
export async function verifiedRecord(node, id) {
  const record = await exact(node, id);
  const response = await fetch(node + '/~message@1.0/verify', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ 'message-subject': 'record', record, ids: id }),
  });
  return response.ok && String((await response.json()).body) === 'true' ? record : null;
}

export async function verified(node, id) {
  return Boolean(await verifiedRecord(node, id)) && Boolean(await verifiedMessage(node, id));
}

// The signer's account address.
export async function owner(node, id) {
  return (await verifiedMessage(node, id))?.owner;
}

// A channel: its first profile item, then a reference init that names it.
// The init's ID is the channel's.
export async function writeChannel(node, name, wallet = account()) {
  const [item, id] = await act(node, wallet, async (write) => {
    const item = await write(nativeChannelItem(name), 'signup');
    return [item, await write(referenceInitMessage(item, Date.now()), 'channel')];
  });
  return { id, item, wallet };
}

export async function referenceMessage(node, id) {
  const message = (await verifiedRecord(node, id)) && (await verifiedMessage(node, id));
  return message && normalizeReferenceMessage(message.payload, id, message.owner, message.committers[0]);
}

// The device's discovery query on the node's stock GraphQL, then its ranking.
export async function referenceHead(node, init) {
  const response = await fetch(node + '/~query@1.0/graphql', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ query: referenceSetsQuery(referenceSigner(init), init.id), variables: {} }),
  });
  assert.equal(response.ok, true);
  const page = referenceQueryPage(await response.json());
  return (await selectReferenceSet(init, page.candidates, (id) => referenceMessage(node, id))) || init;
}

// The page's read of a keyed reference (`fetchReferenceStates`): the inits the
// stock query finds by their keys, each signed by its own authority, then
// each one's head and the item it names, signed by that authority. One state
// per signer, the newest head of several.
export async function referenceStates(node, keys) {
  const states = new Map();
  for (const id of await queryPaths(node, keys)) {
    const init = await referenceMessage(node, id);
    if (!init?.is_init || referenceAuthority(init) !== init.owner) continue;
    if (Object.entries(keys).some(([name, value]) => init.payload[name] !== value)) continue;
    const head = await referenceHead(node, init);
    const item = head.reference_value && (await verifiedRecord(node, head.reference_value));
    if (!item || (await owner(node, head.reference_value)) !== init.owner) continue;
    const state = { init, head, item };
    const best = states.get(init.owner);
    if (!best || newerReference(state, best)) states.set(init.owner, state);
  }
  return states;
}

// `~query@1.0/only` with exactly these keys, as message IDs. No match is a 404.
export async function queryPaths(node, selectors) {
  const response = await fetch(node + '/~query@1.0/only', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ ...selectors, only: Object.keys(selectors), return: 'paths' }),
  });
  if (response.status === 404) return [];
  const text = await response.text();
  assert.equal(response.ok, true, `query failed: ${response.status} ${text.slice(0, 500)}`);
  let answer = JSON.parse(text);
  while (answer && typeof answer === 'object' && answer['ao-result'] === 'body') answer = answer.body;
  if (typeof answer === 'string') answer = JSON.parse(answer);
  if (Array.isArray(answer)) return answer.map((path) => String(path).replace(/^\/+/, ''));
  return Object.keys(answer || {})
    .filter((key) => /^\d+$/.test(key))
    .sort((left, right) => Number(left) - Number(right))
    .map((key) => String(answer[key]).replace(/^\/+/, ''));
}
