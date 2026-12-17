// Private stock node only. The stand-in below replaces the extension, never
// the wallet cryptography, HyperBEAM endpoints or application services.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { ArweaveVerifier } from 'arweave-wallet-connector';
import { createData, ArweaveSigner, DataItem } from 'warp-arbundles';
import { chromium } from '@playwright/test';
import { nativeUploadDescription, normalizeNativeUpload } from '../../ui/util/nativeUploads.ts';
import { generateWallet, walletAddress } from '../../build/arweave-manifest.mjs';
import { injectWallet } from './injected-wallet.mjs';
import { checkBundler } from './stock-bundler.mjs';
import { verified } from './stock-writes.mjs';
import { GATEWAY_WALLET_PATH, STORE_ITEM_PATH, STORE_VIDEO_PATH } from '../../ui/util/nativeWrite.mjs';
import { nativePreferencePlaintext, nativePreferenceSnapshotMessage } from '../../ui/util/nativePreferences.ts';
import { committerAddress } from '../../ui/util/nativeMessageVerification.ts';

const home = new URL(process.env.HYPERBEAM_MANIFEST_URL);
const node = home.origin;
const vite = new URL(process.env.WALLET_VITE_URL).origin;
const video = await readFile(process.env.WALLET_TEST_WEBM);
const mp4 = await readFile(process.env.WALLET_TEST_MP4);
const thumbnail = await readFile('ui/component/channelThumbnail/gerbil.png');
const digest = (bytes) => createHash('sha256').update(bytes).digest('base64url');
const local = (url) => assert.equal(new URL(url).hostname, '127.0.0.1', 'Expected a private loopback test service');
if (!/(^|\.)localhost$/.test(home.hostname)) local(node);
local(vite);
const bundler = await checkBundler(node);

async function read(path, body) {
  const r = await fetch(node + '/' + path, {
    headers: {
      accept: 'application/json',
      'accept-bundle': 'true',
      ...(body && { 'content-type': 'application/json' }),
    },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    redirect: 'error',
  });
  assert.ok(r.ok, path + ' returned ' + r.status);
  return r.json();
}

async function check(id, owner, selectors) {
  const payload = await read('~cache@1.0/read?read=' + id);
  const commitment = payload.commitments[id];
  assert.ok(commitment);
  assert.equal(committerAddress(commitment.committer), owner);
  if (payload.device === 'reference@1.0') assert.ok(await verified(node, id));
  else assert.equal(String((await read('~cache@1.0/read/verify?read=' + id + '&ids=' + id)).body), 'true');
  if (selectors) {
    const paths = await read('~query@1.0/only', { ...selectors, only: Object.keys(selectors), return: 'paths' });
    assert.ok(Object.values(paths).includes(id), 'Index omitted ' + id);
  }
  return payload;
}

// Private settings use the Gateway cookie. Exercise browser wallet transport
// with a real encrypted test snapshot without granting the signer a cookie.
function preferenceFixture(owner) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', randomBytes(32), iv);
  const plaintext = nativePreferencePlaintext({ 'enable-sync': true });
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return nativePreferenceSnapshotMessage(
    {
      owner,
      algorithm: 'aes-256-gcm',
      key_version: 1,
      iv: iv.toString('base64url'),
      ciphertext: ciphertext.toString('base64url'),
      tag: cipher.getAuthTag().toString('base64url'),
    },
    Date.now()
  );
}

// Local RPC peer for the real connector. Exercise its published input verifier,
// random anchor and signed-byte result without connecting to a public wallet.
const walletUrl = `https://${new URL(vite).host}/wallet/`;
async function webStandIn(context) {
  const key = generateWallet();
  const address = walletAddress(key);
  const signer = new ArweaveSigner(key);
  const verifier = new ArweaveVerifier();
  // Exercise the iframe transport. Do not also spawn the optional popup
  // for the same test wallet in single-process Chromium.
  await context.addInitScript((walletUrl) => {
    const open = window.open;
    window.open = (url, ...args) => (String(url).startsWith(walletUrl) ? null : open.call(window, url, ...args));
  }, walletUrl);
  await context.exposeBinding('signTestItem', async ({ frame }, tx) => {
    assert.ok(frame.url().startsWith(walletUrl));
    assert.ok(verifier.signDataItem(tx));
    const item = createData(tx.data, signer, { tags: tx.tags, anchor: crypto.randomUUID().replaceAll('-', '') });
    await item.sign(signer);
    return Array.from(item.getRaw());
  });
  await context.route(walletUrl + '**', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: `<script>
    if(window !== parent){
      const send=obj=>parent.postMessage(obj,'${node}');
      window.onmessage=async e=>{
        if(e.origin!=='${node}')return;
        const {method,params,id}=e.data;
        if(method==='connect'){
          clearInterval(handshake);
          send({method,params:'${address}'});
        }
        if(method==='signDataItem')send({id,result:new Uint8Array(await window.signTestItem(params[0])),jsonrpc:'2.0'});
      };
      const handshake=setInterval(()=>{
        send({method:'usePopup',params:false});
        send({method:'ready'});
      },100);
    }
    </script>`,
    })
  );
  return address;
}

async function run(mode) {
  const browser = await chromium.launch({
    headless: true,
    args: process.env.WALLET_SINGLE_PROCESS
      ? ['--single-process', '--no-zygote', '--disable-gpu', '--in-process-gpu']
      : [],
  });
  try {
    const page = await browser.newPage();
    const sent = new Map();
    const submitted = new Map();
    const external = mode !== 'gateway';
    const web = mode === 'web';
    const address = web ? await webStandIn(page.context()) : external ? await injectWallet(page, mode) : null;
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (web && url.href.startsWith(walletUrl)) return route.fallback();
      const bundle = url.href === bundler.url;
      assert.notEqual(url.pathname, '/~arweave@2.9/tx');
      if (url.origin !== node) return route.abort();
      // Load the actual product service entry points into the signed-in page.
      if (url.pathname.startsWith('/public/')) {
        const response = await route.fetch({ url: vite + url.pathname + url.search, maxRedirects: 0 });
        return route.fulfill({ response });
      }
      if (
        req.method() === 'POST' &&
        (bundle || [STORE_ITEM_PATH, STORE_VIDEO_PATH].includes(url.pathname + url.search))
      ) {
        const raw = req.postDataBuffer();
        const id = digest(raw.subarray(2, 514));
        if (!bundle) assert.equal(url.pathname, submitted.has(id) ? STORE_ITEM_PATH : STORE_VIDEO_PATH);
        const target = bundle ? submitted : sent;
        assert(!target.has(id), 'Repeated item POST ' + id);
        assert.equal((await req.allHeaders()).cookie, undefined);
        if (bundle) await bundler.credit(raw);
        target.set(id, raw);
      }
      if (external) assert.ok(!url.pathname.startsWith('/~message@1.0/commit') && !url.pathname.startsWith('/~secret'));
      return route.continue();
    });

    const name = mode + Date.now();
    await page.goto(home.href + '#/$/signup');
    const picker = page.locator('#signing_wallet');
    assert.equal(await picker.inputValue(), 'gateway');
    if (external) await picker.selectOption(mode);
    if (web) await page.locator('input[name=wallet_url]').fill(walletUrl);
    await page.locator('input[name=hyperbeam_name]').fill(name);
    const [owner] = await Promise.all([
      external
        ? address
        : page.waitForResponse(node + GATEWAY_WALLET_PATH).then(async (res) => (await res.json())['wallet-address']),
      page.waitForEvent('domcontentloaded'),
      page.getByRole('button', { name: 'Create account' }).click(),
    ]);
    await page.waitForFunction(() => Boolean(window.Buffer));
    await page.waitForURL((url) => !url.hash.includes('/signup'), { waitUntil: 'domcontentloaded' });
    const account = await page.evaluate(() => JSON.parse(localStorage.getItem('hyperbeam-account')));
    assert.equal(account.name, name);
    assert.match(owner, /^[\w-]{43}$/);
    // The channel is a reference@1.0 init naming its first profile item.
    const channel = await check(account.id, owner);
    assert.equal(channel.device, 'reference@1.0');
    await check(channel['reference-value'], owner, { type: 'channel', name });
    await check(account.id, owner, { 'reference-value': channel['reference-value'] });
    const cookie = (await page.context().cookies()).some((c) => c.name.startsWith('secret-'));
    assert.equal(cookie, !external);

    // Load the product services in a fresh document served by the node.
    await page.goto(node + '/~meta@1.0/info/address');
    const result = await page.evaluate(
      async ({ name, video, mp4, thumbnail, id, preference }) => {
        window.process = { env: { NODE_ENV: 'development', HYPERBEAM_STATIC_MANIFEST: 'true', URL: location.origin } };
        window.Buffer = (await import('/public/node_modules/.vite/deps/buffer.js')).Buffer;
        const hb = await import('/public/ui/util/hyperbeam.ts');
        const accounts = await import('/public/ui/util/hyperbeamAccount.ts');
        const uploads = await import('/public/ui/services/hyperbeamUpload.ts');
        if ((await accounts.recoverHyperbeamAccount()).id !== id) throw new Error('Account changed after reload');
        const fileFrom = (bytes, name, type) =>
          new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], name, { type });
        const file = fileFrom(video, 'test.webm', 'video/webm');
        const picker = new FormData();
        picker.append('file-input', fileFrom(thumbnail, 'thumbnail.png', 'image/png'));
        const { default: uploadThumbnail } = await import('/public/ui/services/thumbnailUpload.ts');
        const image = await uploadThumbnail(picker, true);
        const [hls] = (
          await uploads.publishThroughHyperbeam(fileFrom(mp4, 'test.mp4', 'video/mp4'), {
            name: name + '-hls',
            title: 'Wallet playlist',
            thumbnail_url: image.message,
          })
        ).outputs;
        const [claim] = (
          await uploads.publishThroughHyperbeam(file, {
            name,
            title: 'Wallet video',
            description: 'Signed upload'.repeat(220),
            tags: ['one', 'two'],
            languages: ['en'],
          })
        ).outputs;
        if (claim.value.description !== 'Signed upload'.repeat(220)) throw new Error('Lost the video description.');
        const target = claim.claim_id;
        const list = await hb.fetchHyperbeamPlaylistSave({ title: name, items: [target], visibility: 'public' });
        const [saved] = await hb.fetchHyperbeamClaimsByIds([list.claim_id]);
        if (saved?.hyperbeam.message_id !== list.hyperbeam.message_id) throw new Error('Playlist readback failed');
        if (preference) {
          const { nativePreferenceReferenceInitMessage } = await import('/public/ui/util/nativePreferences.ts');
          const signer = accounts.activeWalletSigner();
          const snapshot = await signer.write(preference, 'preference snapshot');
          const reference = nativePreferenceReferenceInitMessage(
            snapshot,
            preference['updated-at'],
            await signer.owner()
          );
          const ref = await signer.write(reference, 'preference reference');
          const response = await fetch('/~cache@1.0/read?read=' + ref + '&accept-bundle=true', {
            headers: { accept: 'application/json' },
          });
          const record = await response.json();
          const saved = await hb.fetchVerifiedNativeMessage(snapshot);
          if (
            !record.commitments[ref] ||
            record['reference-value'] !== snapshot ||
            saved?.payload.ciphertext !== preference.ciphertext
          )
            throw new Error('Browser wallet preference readback failed');
        } else {
          await hb.fetchHyperbeamPreferenceSet({ key: 'enable-sync', value: true });
          if (!(await hb.fetchHyperbeamPreferenceGet())['enable-sync']) throw new Error('Preference readback failed');
        }
        const comment = await hb.fetchHyperbeamCommentCreate({ claim_id: target, comment: 'Wallet comment ✨' });
        if (comment.comment !== 'Wallet comment ✨' || !comment.is_my_comment)
          throw new Error('Comment projection failed');
        const reaction = await hb.fetchHyperbeamFileReactionReact({ target, reaction: 'like' });
        const following = await hb.fetchHyperbeamSubscriptionUpdate({
          channelName: '@sample',
          uri: 'lbry://@sample#' + 'a'.repeat(40),
        });
        const current = await hb.fetchHyperbeamProfile(id);
        const profile = await hb.fetchHyperbeamProfileSave(id, current.hyperbeam.item_id, {
          title: 'New title',
          description: 'bio✨'.repeat(1150),
          avatar_id: '',
          banner_id: '',
        });
        return {
          hls: hls.claim_id,
          hlsItem: hls.hyperbeam.item_id,
          hlsUrl: hls.streaming_url,
          thumbnail: new URL(image.message).searchParams.get('read'),
          upload: target,
          item: claim.hyperbeam.item_id,
          channel: claim.signing_channel?.claim_id,
          comment: comment.comment_id,
          commentItem: comment.hyperbeam_item_id,
          reaction: reaction.message_id,
          reactionReference: reaction.reference_id,
          likes: reaction.my_reactions[target].like,
          following: following.length,
          edit: profile.hyperbeam.item_id,
          list: list.claim_id,
          snapshot: list.hyperbeam.message_id,
        };
      },
      {
        name,
        video: video.toString('base64'),
        mp4: mp4.toString('base64'),
        thumbnail: thumbnail.toString('base64'),
        id: account.id,
        preference: external ? preferenceFixture(owner) : null,
      }
    );

    assert.equal(result.channel, account.id);
    assert.equal(result.likes, 1);
    assert.equal(result.following, 1);
    const reference = await check(result.list, owner, {
      'reference-type': 'odysee-playlist',
      'profile-id': account.id,
    });
    assert.equal(reference['reference-value'], result.snapshot);
    assert.equal((await check(result.snapshot, owner)).title, name);
    const selector = { 'reference-type': 'odysee-preferences', 'preference-owner': owner };
    const refs = await read('~query@1.0/only', { ...selector, only: Object.keys(selector), return: 'paths' });
    const [preference] = Object.values(refs);
    const settings = (await check(preference, owner, selector))['reference-value'];
    assert.equal((await check(settings, owner)).schema, 'odysee-preferences@1.0');
    // An upload is a reference@1.0 init naming its ANS-110 item.
    const init = await check(result.upload, owner, { 'reference-value': result.item });
    assert.equal(init.device, 'reference@1.0');
    const upload = await check(result.item, owner, { type: 'video', name });
    await check(result.item, owner, { type: 'video', 'channel-id': account.id });
    const root = normalizeNativeUpload(upload);
    assert.ok(root);
    assert.equal(root.source.channel_id, result.channel);
    const description = root.description_id;
    assert.equal(nativeUploadDescription(await check(description, owner)), 'Signed upload'.repeat(220));
    assert.deepEqual(root.metadata.tags, ['one', 'two']);
    assert.deepEqual(root.metadata.languages, ['en']);
    assert.equal(upload.title, 'Wallet video');
    assert.equal(upload.media, 'video');
    assert.equal(String(upload.nsfw), '0');
    const media = upload['data-id'];
    assert.equal(root.content.data_id, media);
    const bytes = await fetch(node + '/~cache@1.0/read?read=' + media);
    assert.ok(bytes.ok);
    assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), video);
    assert.equal(String((await read('~cache@1.0/read/verify?read=' + media + '&ids=' + media)).body), 'true');
    const mediaOwner = committerAddress(
      (await read('~cache@1.0/read?read=' + media + '/commitments/' + media + '/committer')).body
    );
    if (web) assert.notEqual(mediaOwner, owner);
    else assert.equal(mediaOwner, owner);
    // A comment is a reference@1.0 init naming its item.
    await check(result.comment, owner, { 'reference-value': result.commentItem });
    const comment = await check(result.commentItem, owner, {
      schema: 'odysee-comment@1.0',
      'claim-id': result.upload,
      author: account.id,
    });
    assert.equal(comment.body, 'Wallet comment ✨');
    // A reaction and the follow list are reference@1.0 inits naming their items.
    await check(result.reaction, owner, { schema: 'odysee-reaction@1.0', target: result.upload });
    const reactionKeys = { 'reference-type': 'odysee-reaction', target: result.upload, subject: 'content' };
    const reactionReference = await check(result.reactionReference, owner, reactionKeys);
    assert.equal(reactionReference['reference-value'], result.reaction);
    const followKeys = { 'reference-type': 'odysee-follows', 'profile-id': account.id };
    const followReferences = await read('~query@1.0/only', { ...followKeys, only: Object.keys(followKeys) });
    const followReference = Object.values(followReferences)[0];
    const follow = (await check(followReference, owner, followKeys))['reference-value'];
    await check(follow, owner, { schema: 'odysee-subscription@1.0', 'profile-id': account.id });
    // A profile edit is a new channel item and a set on the channel.
    const profile = await check(result.edit, owner, { type: 'channel', name });
    const sets = await read('~query@1.0/only', {
      'reference-value': result.edit,
      only: ['reference-value'],
      return: 'paths',
    });
    const [profileSet] = Object.values(sets);
    assert.equal((await check(profileSet, owner))['reference-id'], account.id);
    assert.equal(profile.title, 'New title');
    assert.equal(external ? profile.data : profile.description, 'bio✨'.repeat(1150));
    if (external) {
      const tags = Object.values(upload.commitments[result.item]['original-tags']);
      assert.ok(tags.some((t) => t.name === 'Type' && t.value === 'video'));
      assert.ok(tags.some((t) => t.name === 'Title' && t.value === 'Wallet video'));
    }
    assert.equal((await check(result.hls, owner, { 'reference-value': result.hlsItem })).device, 'reference@1.0');
    // The HLS upload item is the playlist itself.
    const playlist = result.hlsItem;
    const hls = await check(playlist, owner, { title: 'Wallet playlist', type: 'video', 'channel-id': account.id });
    assert.equal(hls.media, 'video');
    assert.equal(String(hls.nsfw), '0');
    assert.equal(new URL(hls['thumbnail-url'], node).searchParams.get('read'), result.thumbnail);
    const text = hls.data ?? hls.body;
    assert.equal(hls['content-type'], 'application/vnd.apple.mpegurl');
    assert.equal(result.hlsUrl, node + '/' + playlist + '#sha256=' + digest(text));
    const pieces = [...text.matchAll(/^(?:#EXT-X-MAP:URI=")?\/([\w-]{43})"?$/gm)].map((m) => m[1]);
    const hashes = [...text.matchAll(/^#SHA256:([\w-]{43})$/gm)].map((m) => m[1]);
    assert(pieces.length >= 3, 'Expected init and multiple media segments');
    assert.equal(hashes.length, pieces.length);
    const bundled = [
      channel['reference-value'],
      account.id,
      result.commentItem,
      result.comment,
      result.upload,
      result.item,
      description,
      result.reaction,
      result.reactionReference,
      follow,
      followReference,
      result.edit,
      profileSet,
      playlist,
      result.hls,
      result.list,
      result.snapshot,
      preference,
      settings,
    ];
    const local = [media, result.thumbnail, ...pieces];
    const partOwners = new Set();
    for (const id of [...bundled, ...local]) {
      const video = local.includes(id);
      await bundler.checkItem(id, video, sent.get(id));
      if (video) assert(!submitted.has(id));
      else assert.ok(submitted.get(id)?.equals(sent.get(id)));
      if (external || id !== media) {
        assert(sent.has(id));
      }
      const raw = await fetch(node + '/~cache@1.0/read?read=' + id, { headers: { accept: 'application/ans104' } });
      assert.equal(raw.status, 200);
      const bytes = Buffer.from(await raw.arrayBuffer());
      if (sent.has(id)) assert.ok(bytes.equals(sent.get(id)), 'Data item changed on readback');
      const item = new DataItem(bytes);
      assert.equal(await item.id, id);
      assert.ok(await ArweaveSigner.verify(item.owner, await item.getSignatureData(), item.rawSignature));
      const signer = digest(item.rawOwner);
      if (pieces.includes(id) || id === result.thumbnail) {
        assert.notEqual(signer, owner);
        assert.equal(String((await read('~cache@1.0/read/verify?read=' + id + '&ids=' + id)).body), 'true');
        if (id === result.thumbnail) assert.deepEqual(item.rawData, thumbnail);
        else {
          partOwners.add(signer);
          assert.equal(digest(item.rawData), hashes[pieces.indexOf(id)]);
        }
      } else assert.equal(signer, id === media ? mediaOwner : owner);
    }
    assert.equal(partOwners.size, 1);
    assert.equal(submitted.size, bundled.length);
    assert.equal(sent.size, bundled.length + local.length - (external ? 0 : 1));
    if (external && !web) {
      const count = sent.size;
      const rejected = await page.evaluate(async (target) => {
        const hb = await import('/public/ui/util/hyperbeam.ts');
        const sign = window.arweaveWallet.signDataItem;
        window.arweaveWallet.signDataItem = async () => {
          throw new Error('Declined');
        };
        const attempt = () =>
          hb.fetchHyperbeamCommentCreate({ claim_id: target, comment: 'Should not write' }).then(
            () => false,
            () => true
          );
        const denied = await attempt();
        window.arweaveWallet.signDataItem = async (item) => {
          item.data[0] ^= 1;
          return sign(item);
        };
        const altered = await attempt();
        window.arweaveWallet.signDataItem = sign;
        window.arweaveWallet.getActiveAddress = async () => 'x'.repeat(43);
        return [denied, altered, await attempt()];
      }, result.upload);
      assert.deepEqual(rejected, [true, true, true]);
      assert.equal(sent.size, count);
    }

    await page.evaluate(async () => (await import('/public/ui/util/hyperbeamAccount.ts')).signOutHyperbeam());
    // A full navigation restores the stand-in's original address and consent.
    await page.goto('about:blank');
    await page.goto(home.href + '#/$/signin');
    if (external) await picker.selectOption(mode);
    if (web) await page.locator('input[name=wallet_url]').fill(walletUrl);
    const restored = page.waitForEvent('domcontentloaded').then(() =>
      page.waitForResponse((response) => {
        // The page reads by ID: `GET /<ID>` from its own node, else the cache form.
        const url = new URL(response.url());
        return (
          (url.pathname === '/' + account.id ||
            (url.pathname === '/~cache@1.0/read' && url.searchParams.get('read') === account.id)) &&
          response.request().headers().accept === 'application/ans104' &&
          response.ok()
        );
      })
    );
    await Promise.all([restored, page.getByRole('button', { name: 'Log In', exact: true }).last().click()]);
    await page.waitForFunction(() => Boolean(window.Buffer));
    await page.waitForURL((url) => !url.hash.includes('/signin'), { waitUntil: 'domcontentloaded' });
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('hyperbeam-account'))?.id), account.id);
    await page.goto('about:blank');
    await page.unrouteAll({ behavior: 'wait' });
    await page.context().unrouteAll({ behavior: 'wait' });
    console.log(
      JSON.stringify({
        mode,
        owner,
        ...result,
        preference,
        settings,
        media,
        mediaOwner,
        follow,
        playlist,
        pieces,
        bundled,
        local,
      })
    );
  } finally {
    await browser.close();
  }
}

for (const mode of ['gateway', 'wander', 'permaweb', 'web']) await run(mode);
console.log(await bundler.balances());
