// Private stock node only. The stand-in below replaces the extension, never
// the wallet cryptography, HyperBEAM endpoints or application services.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { ArweaveVerifier } from 'arweave-wallet-connector';
import { createData, ArweaveSigner, DataItem } from 'warp-arbundles';
import { chromium } from '@playwright/test';
import { collectUploads, uploadSearchDocuments } from '../../scripts/native-upload-search.mjs';
import { generateWallet, walletAddress } from '../../build/arweave-manifest.mjs';
import { checkBundler } from './stock-bundler.mjs';
import { GATEWAY_WALLET_PATH, FORWARD_ITEM_PATH, STORE_VIDEO_PATH } from '../../ui/util/nativeWrite.mjs';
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
const checkForward = await checkBundler(node);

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
  assert.equal(String((await read('~cache@1.0/read/verify?read=' + id + '&ids=' + id)).body), 'true');
  if (selectors) {
    const paths = await read('~query@1.0/only', { ...selectors, only: Object.keys(selectors), return: 'paths' });
    assert.ok(Object.values(paths).includes(id), 'Index omitted ' + id);
  }
  return payload;
}

const routes = Object.values(await read('~meta@1.0/info/arweave-routes'));
assert.ok(routes.length);
for (const route of routes) local(route.node.with || route.node.prefix);

async function inject(page, provider) {
  const key = generateWallet();
  const address = walletAddress(key);
  await page.addInitScript(
    ({ key, address, provider }) => {
      if (window.top !== window) return;
      const api = {
        walletName: provider === 'wander' ? 'ArConnect' : 'PermawebOS',
        async connect(permissions) {
          if (permissions.join(',') !== 'ACCESS_ADDRESS,SIGN_TRANSACTION') throw new Error('Unexpected permissions');
        },
        getActiveAddress: async () => address,
        async signDataItem({ data, tags }) {
          const { ArweaveSigner, createData } = await import('/test-wallet.mjs');
          const signer = new ArweaveSigner(key);
          const item = createData(data, signer, { tags });
          await item.sign(signer);
          return new Uint8Array(item.getRaw()).buffer;
        },
      };
      window.arweaveWallet = api;
      if (provider === 'permaweb') window.permawebConnect = api;
    },
    { key, address, provider }
  );
  return address;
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
    const external = mode !== 'gateway';
    const web = mode === 'web';
    const address = web ? await webStandIn(page.context()) : external ? await inject(page, mode) : null;
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (web && url.href.startsWith(walletUrl)) return route.fallback();
      if (url.origin !== node) return route.abort();
      if (url.pathname === '/test-services')
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Wallet services</title>' });
      if (url.pathname === '/test-wallet.mjs') {
        return route.fulfill({
          path: 'node_modules/warp-arbundles/build/web/esm/bundle.js',
          contentType: 'application/javascript',
        });
      }
      // Load the actual product service entry points into the signed-in page.
      if (url.pathname.startsWith('/public/')) {
        const response = await route.fetch({ url: vite + url.pathname + url.search, maxRedirects: 0 });
        return route.fulfill({ response });
      }
      if (req.method() === 'POST' && [FORWARD_ITEM_PATH, STORE_VIDEO_PATH].includes(url.pathname + url.search)) {
        const raw = req.postDataBuffer();
        const id = digest(raw.subarray(2, 514));
        assert(!sent.has(id), 'Repeated item POST ' + id);
        assert.equal((await req.allHeaders()).cookie, undefined);
        sent.set(id, { path: url.pathname + url.search, raw });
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
    await check(account.id, owner, { type: 'channel', name });
    const cookie = (await page.context().cookies()).some((c) => c.name.startsWith('secret-'));
    assert.equal(cookie, !external);

    // Use one connector instance per document. Keep the same origin, profile
    // and cookie jar while running the development entry points.
    await page.goto(node + '/test-services');
    const result = await page.evaluate(
      async ({ name, video, mp4, thumbnail, id }) => {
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
        const comment = await hb.fetchHyperbeamCommentCreate({ claim_id: target, comment: 'Wallet comment ✨' });
        if (comment.comment !== 'Wallet comment ✨' || !comment.is_my_comment)
          throw new Error('Comment projection failed');
        const reaction = await hb.fetchHyperbeamFileReactionReact({ target, reaction: 'like' });
        const following = await hb.fetchHyperbeamSubscriptionUpdate({
          channelName: '@sample',
          uri: 'lbry://@sample#' + 'a'.repeat(40),
        });
        const profile = await hb.fetchHyperbeamProfileSave(id, id, {
          title: 'New title',
          description: 'bio✨'.repeat(1150),
          avatar_id: '',
          banner_id: '',
        });
        return {
          hls: hls.claim_id,
          thumbnail: new URL(image.message).searchParams.get('read'),
          upload: target,
          channel: claim.signing_channel?.claim_id,
          comment: comment.hyperbeam_message_id,
          reaction: reaction.message_id,
          likes: reaction.my_reactions[target].like,
          following: following.length,
          edit: profile.hyperbeam.profile_version,
        };
      },
      {
        name,
        video: video.toString('base64'),
        mp4: mp4.toString('base64'),
        thumbnail: thumbnail.toString('base64'),
        id: account.id,
      }
    );

    assert.equal(result.channel, account.id);
    assert.equal(result.likes, 1);
    assert.equal(result.following, 1);
    const upload = await check(result.upload, owner, { schema: 'odysee-upload@1.0', name });
    await check(result.upload, owner, { schema: 'odysee-upload@1.0', 'channel-id': account.id });
    assert.equal(upload.title, 'Wallet video');
    const media = upload['data-id'];
    const bytes = await fetch(node + '/~cache@1.0/read?read=' + media);
    assert.ok(bytes.ok);
    assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), video);
    assert.equal(String((await read('~cache@1.0/read/verify?read=' + media + '&ids=' + media)).body), 'true');
    const mediaOwner = committerAddress(
      (await read('~cache@1.0/read?read=' + media + '/commitments/' + media + '/committer')).body
    );
    if (web) assert.notEqual(mediaOwner, owner);
    else assert.equal(mediaOwner, owner);
    const comment = await check(result.comment, owner, { schema: 'odysee-comment@1.0', target: result.upload });
    assert.equal(comment.body, 'Wallet comment ✨');
    await check(result.reaction, owner, { schema: 'odysee-reaction@1.0', target: result.upload });
    const followSelector = { schema: 'odysee-subscription@1.0', 'profile-id': account.id };
    const follows = await read('~query@1.0/only', { ...followSelector, only: Object.keys(followSelector) });
    const follow = Object.values(follows)[0];
    await check(follow, owner, followSelector);
    const profile = await check(result.edit, owner, {
      schema: 'odysee-profile-revision@1.0',
      'profile-id': account.id,
    });
    assert.equal(profile.title, 'New title');
    assert.equal(external ? profile.data : profile.description, 'bio✨'.repeat(1150));
    if (external) {
      const tags = Object.values(upload.commitments[result.upload]['original-tags']);
      assert.ok(tags.some((t) => t.name === 'Type' && t.value === 'video'));
      assert.ok(tags.some((t) => t.name === 'Title' && t.value === 'Wallet video'));
    }
    const hls = await check(result.hls, owner, { schema: 'odysee-upload@1.0', 'channel-id': account.id });
    assert.equal(new URL(hls['thumbnail-url'], node).searchParams.get('read'), result.thumbnail);
    const playlist = hls['data-id'];
    const list = await check(playlist, owner, { title: 'Wallet playlist', type: 'video' });
    const text = list.data ?? list.body;
    assert.equal(list['content-type'], 'application/vnd.apple.mpegurl');
    assert.equal(hls['streaming-url'], '/' + playlist + '#sha256=' + digest(text));
    const pieces = [...text.matchAll(/^(?:#EXT-X-MAP:URI=")?\/([\w-]{43})"?$/gm)].map((m) => m[1]);
    const hashes = [...text.matchAll(/^#SHA256:([\w-]{43})$/gm)].map((m) => m[1]);
    assert(pieces.length >= 3, 'Expected init and multiple media segments');
    assert.equal(hashes.length, pieces.length);
    const forwarded = [
      account.id,
      result.comment,
      result.upload,
      result.reaction,
      follow,
      result.edit,
      playlist,
      result.hls,
    ];
    const local = [media, result.thumbnail, ...pieces];
    const partOwners = new Set();
    for (const id of [...forwarded, ...local]) {
      const video = local.includes(id);
      await checkForward(id, video, sent.get(id)?.raw);
      if (external || id !== media) {
        assert.equal(sent.get(id)?.path, video ? STORE_VIDEO_PATH : FORWARD_ITEM_PATH);
      }
      const raw = await fetch(node + '/~cache@1.0/read?read=' + id, { headers: { accept: 'application/ans104' } });
      assert.equal(raw.status, 200);
      const bytes = Buffer.from(await raw.arrayBuffer());
      if (sent.has(id)) assert.ok(bytes.equals(sent.get(id).raw), 'Data item changed on readback');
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
    assert.equal(sent.size, forwarded.length + local.length - (external ? 0 : 1));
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
        const url = new URL(response.url());
        return (
          url.pathname === '/~cache@1.0/read' &&
          url.searchParams.get('read') === account.id &&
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
    const row = { mode, owner, ...result, media, mediaOwner, follow, playlist, pieces, forwarded, local };
    console.log(JSON.stringify(row));
    return row;
  } finally {
    await browser.close();
  }
}

const records = [];
for (const mode of ['gateway', 'wander', 'permaweb', 'web']) records.push(await run(mode));

const documents = uploadSearchDocuments(await collectUploads(node));
for (const row of records) {
  const doc = documents.find((entry) => entry.id === row.upload);
  assert.ok(doc);
  assert.equal(doc.data_id, row.media);
  assert.equal(doc.channel_claim_id, row.channel);
  assert.equal(doc.title, 'Wallet video');
  assert.equal(doc.description, 'Signed upload'.repeat(220));
  assert.deepEqual(doc.tags, ['one', 'two']);
  assert.deepEqual(doc.language, ['en']);
}
