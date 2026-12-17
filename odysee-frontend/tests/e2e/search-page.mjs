// SEARCH_BENCH must contain the candidate image's real/ snapshot.
// node tests/e2e/search-page.mjs <local manifest URL> [following5 following12 following30 tag channel text prefix related latest errors limits]
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { chromium } from 'playwright';
import { lbryOutpointCommitmentId, verifyLbryOutpoint } from '../../ui/util/lbryCommitment.ts';

const [manifest, ...only] = process.argv.slice(2);
const { origin, pathname } = new URL(manifest);
assert.match(origin, /^http:\/\/127\.0\.0\.1:194[45]\d$/);
const home = origin + pathname.replace(/\/*$/, '/') + '#/';
const endpoint = origin + '/~search-index@1.0/query';
const out = path.join(process.env.SEARCH_BENCH, 'search-page');
mkdirSync(out, { recursive: true });
const card = '.claim-preview__wrapper[data-hyperbeam-claim-txid]:visible';
const tag = 'linux';
const text = 'bitcoin price';
const legacy = '6b63ac30e740324581a588142e32029a2f269cb8e54adf54b26f992a9ff864a7:0';
const channelId = 'fb364ef587872515f545a5b4b3182b58073f230f';
const timeout = 60000;
const values = (field) => [].concat(field || []);
const where = (body) => JSON.parse(body.where || '{}');
const not = (body) => JSON.parse(body.not || '{}');

// Choose active channels from the same immutable export used to build the image.
// Check ownership independently of both the search predicate and the rendered links.
const owners = new Map();
const channels = new Map();
const real = path.join(process.env.SEARCH_BENCH, 'real');
const now = Math.floor(Date.now() / 1000);
let subject;
for (const file of readdirSync(real).filter((f) => /^odysee_claims-\d+\.json$/.test(f))) {
  for (const row of JSON.parse(readFileSync(path.join(real, file))).results) {
    if (row.source_system !== 'legacy-chainquery') continue;
    if (row.immutable_id === legacy) subject = row.claim_id;
    const id = row.channel_claim_id;
    if (!id) continue;
    owners.set(row.immutable_id, id);
    if (!/^@[\w-]+$/.test(row.channel_name) || row.nsfw || row.media_type !== 'video' || row.fee) continue;
    if (!row.release_time || row.release_time > now || row.tags.some((t) => t.startsWith('c:'))) continue;
    const channel = channels.get(id) || { id, name: row.channel_name, count: 0 };
    channel.count++;
    channels.set(id, channel);
  }
}
const active = [...channels.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));

async function tiles(page, scope = 'main') {
  return page.locator(scope + ' ' + card).evaluateAll((elements) =>
    elements.map(({ dataset: d }) => ({
      id: d.hyperbeamClaimTxid + ':' + d.hyperbeamClaimNout,
      channel: d.hyperbeamSigningChannelId,
    }))
  );
}

async function search(page, action, matches) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url() === endpoint && matches(r.request().postDataJSON())),
    action(),
  ]);
  const request = response.request();
  assert.equal(request.method(), 'POST');
  const body = request.postDataJSON();
  assert(!('filter' in body || 'offset' in body));
  assert.equal(response.status(), 200, JSON.stringify(body));
  const reply = await response.json();
  const { ids, cursor } = reply.body ?? reply;
  assert(Array.isArray(ids) && ids.length, 'No hits for ' + JSON.stringify(body));
  return { body, ids, cursor };
}

// The homepage can warm valid outpoints newer than the frozen export.
// Verify each such outpoint against the node before counting its owner.
async function liveOwner(page, locator) {
  const [txid, nout] = locator.split(':');
  const id = await lbryOutpointCommitmentId(txid, Number(nout));
  assert(id);
  const headers = { accept: 'application/json', 'accept-bundle': 'true' };
  const response = await page.request.get(origin + '/~odysee-store@1.0/outpoint?outpoint-id=' + id, { headers });
  assert.equal(response.status(), 200);
  const { output, proof } = await response.json();
  const claim = await verifyLbryOutpoint({ ...output, commitments: { [id]: proof } }, id, async (data) => {
    const replay = await page.request.post(origin + '/~lbry@1.0/verify-outpoint', { data, headers });
    return replay.ok() && String((await replay.json()).body) === 'true';
  });
  assert(claim?.['signing-channel-id'], locator);
  return claim['signing-channel-id'];
}

async function following(page, count) {
  const list = active.slice(0, count);
  const followed = new Set(list.map((c) => c.id));
  await page.goto(home + '$/following/manage', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.store?.getState().subscriptions);
  // As in the Following probe, seed the browser's existing subscription reducer.
  const stored = await page.evaluate((channels) => {
    for (const { id, name } of channels) {
      const data = { uri: 'lbry://' + name + '#' + id, channelName: name, notificationsDisabled: true };
      window.store.dispatch({ type: 'CHANNEL_SUBSCRIBE', data });
    }
    return window.store.getState().subscriptions.subscriptions.length;
  }, list);
  assert.equal(stored, count);
  const { body, ids } = await search(
    page,
    () => page.evaluate(() => (location.hash = '#/$/following')),
    (body) => body.limit === 24 && !body.q && !where(body).tags
  );
  assert.deepEqual(new Set(values(where(body)['signing-channel-id'])), followed);
  const live = new Map();
  for (const id of ids) {
    if (!owners.has(id)) live.set(id, await liveOwner(page, id));
  }
  const owner = (id) => owners.get(id) || live.get(id);
  const outside = ids.filter((id) => !followed.has(owner(id))).length;
  assert.equal(outside, 0);
  const feed = '.main__channelsFollowing';
  await expect.poll(async () => (await tiles(page, feed)).length, { timeout }).toBeGreaterThanOrEqual(ids.length);
  const shown = await tiles(page, feed);
  const wrong = shown.filter(({ id, channel }) => !followed.has(channel) || owner(id) !== channel).length;
  assert.equal(wrong, 0);
  assert(ids.every((id) => shown.some((tile) => tile.id === id)));
  return {
    stored,
    live: live.size,
    filterBytes: Buffer.byteLength(body.where),
    hits: ids.length,
    outside,
    tiles: shown.length,
    wrong,
  };
}

async function walk(page, route, pages, matches) {
  const ids = [];
  const sizes = [];
  let first, cursor;
  for (let i = 0; i < pages; i++) {
    const load = () => page.goto(home + route, { waitUntil: 'domcontentloaded' });
    const scroll = () => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const result = await search(page, i === 0 ? load : scroll, matches);
    if (!i) {
      first = result.body;
      assert(!first.cursor);
      if (!first.q) assert(first.until <= Math.floor(Date.now() / 1000));
    } else {
      assert(cursor);
      assert.deepEqual(result.body, { ...first, cursor });
    }
    cursor = result.cursor;
    assert.equal(result.ids.length, first.limit);
    sizes.push(result.ids.length);
    ids.push(...result.ids);
    await expect.poll(async () => (await tiles(page)).length, { timeout }).toBe(ids.length);
    assert.deepEqual(
      (await tiles(page)).map((tile) => tile.id),
      ids
    );
  }
  // Check the whole prefix in a single independent request with no continuation.
  const response = await page.request.post(endpoint, {
    headers: { accept: 'application/json', 'accept-bundle': 'true', 'cache-control': 'no-cache, no-store' },
    data: { ...first, limit: ids.length },
    maxRedirects: 0,
  });
  assert.equal(response.status(), 200);
  const reply = await response.json();
  assert.deepEqual(ids, (reply.body ?? reply).ids);
  const unique = new Set(ids).size;
  assert.equal(unique, ids.length);
  return { route, sizes, tiles: ids.length, unique, cursors: pages - 1, gaps: 0 };
}

async function textResults(page) {
  const evidence = await walk(page, '$/search?q=' + encodeURIComponent(text), 2, (b) => b.q === text && !b.mode);
  await page.locator('.search__filters-toggle').click();
  const { body, ids } = await search(
    page,
    () => page.locator('label[for="exact-match"]').click(),
    (b) => b.mode === 'phrase'
  );
  assert.equal(body.q, text);
  assert.equal(body.cursor, undefined);
  assert.equal(body.limit, 20);
  await expect.poll(async () => (await tiles(page)).map((t) => t.id), { timeout }).toEqual(ids);
  return { ...evidence, phraseHits: ids.length, reset: true };
}

async function prefix(page) {
  await page.goto(home + '$/following/manage', { waitUntil: 'domcontentloaded' });
  const term = 'motio';
  const { ids } = await search(
    page,
    () => page.locator('.wunderbar__input').first().fill(term),
    (body) => body.mode === 'prefix' && body.q === term && body.limit === 5
  );
  const results = page.locator('.wunderbar__label ~ * .wunderbar__suggestion-title:visible');
  await results.first().waitFor();
  const titles = await results.allTextContents();
  assert(titles.some(Boolean));
  return { term, hits: ids.length, visible: titles.length, first: titles[0] };
}

async function related(page) {
  assert(subject);
  const { body, ids } = await search(
    page,
    () => page.goto(home + '$/id/' + legacy, { waitUntil: 'domcontentloaded' }),
    (body) => body.mode === 'any' && body.limit === 20
  );
  assert.deepEqual(values(not(body)['claim-id']), [subject]);
  assert(!ids.includes(legacy));
  const player = page
    .locator('video[src*="' + legacy + '"]:visible, video[src*="' + encodeURIComponent(legacy) + '"]:visible')
    .first();
  await player.waitFor();
  if (await player.evaluate((v) => v.paused)) {
    const play = page.locator('.media-button--play:visible').first();
    await ((await play.isVisible()) ? play : player).click();
  }
  const scope = '.file-page__recommended';
  await page
    .locator(scope + ' ' + card)
    .first()
    .waitFor();
  const start = await player.evaluate((v) => v.currentTime);
  await expect.poll(() => player.evaluate((v) => v.currentTime), { timeout }).toBeGreaterThan(start + 1);
  const shown = await tiles(page, scope);
  assert(shown.length && shown.every(({ id }) => ids.includes(id)));
  return {
    hits: ids.length,
    tiles: shown.length,
    excluded: subject,
    seconds: await player.evaluate((v) => v.currentTime),
  };
}

async function latest(page) {
  const { body, ids } = await search(
    page,
    () => page.goto(home + '$/latest/' + channels.get(channelId).name, { waitUntil: 'domcontentloaded' }),
    (b) => !b.q && b.limit === 20 && where(b)['signing-channel-id'] === channelId
  );
  assert.equal(body.sort, 'newest');
  assert(body.until <= Math.floor(Date.now() / 1000));
  assert.equal(owners.get(ids[0]) || (await liveOwner(page, ids[0])), channelId);
  const [txid, nout] = ids[0].split(':');
  const commitment = await lbryOutpointCommitmentId(txid, Number(nout));
  await page.waitForURL((url) => url.hash.startsWith('#/$/id/' + commitment));
  return { channel: channelId, hits: ids.length, first: ids[0] };
}

async function errors(page) {
  const evidence = [];
  for (const status of [400, 422, 503]) {
    for (const route of ['$/search?q=' + encodeURIComponent(text), '$/discover?t=' + tag]) {
      await page.goto('about:blank');
      const requests = [];
      const body = { 400: 'invalid-query', 422: 'query-budget-exceeded', 503: 'index-unavailable' }[status];
      await page.route(endpoint, (route) => {
        requests.push(route.request().postDataJSON());
        return route.fulfill({ status, json: { status, body } });
      });
      await page.goto(home + route, { waitUntil: 'domcontentloaded' });
      const alert = page
        .getByRole('alert')
        .filter({ hasText: 'Search failed (' + status + ')' })
        .first();
      await alert.waitFor();
      const message = await alert.innerText();
      await page.screenshot({ path: path.join(out, 'error-' + status + '-' + evidence.length + '.png') });
      await page.unroute(endpoint);
      const loads = requests.filter((r) => r.mode !== 'prefix');
      assert.equal(loads.length, 1, JSON.stringify(requests));
      if (route.includes('search')) assert.equal(loads[0].q, text);
      else assert.deepEqual(values(where(loads[0]).tags), [tag]);
      assert.doesNotMatch(await page.locator('main').innerText(), /no results/i);
      evidence.push({ status, route, loads: loads.length, message });
    }
  }
  return evidence;
}

async function limits(page) {
  const evidence = [];
  let requests = 0;
  page.on('request', (request) => {
    if (request.url() === endpoint) requests++;
  });
  for (const [count, length] of [
    [2049, 6],
    [1150, 120],
  ]) {
    const tags = Array.from({ length: count }, (_, i) => ('t' + i).padEnd(length, 'a'));
    await page.goto('about:blank');
    await page.goto(home + '$/discover?t=' + tags.join(','), { waitUntil: 'domcontentloaded' });
    const message = 'Search filters are limited to 2048 values and 128 KiB.';
    await page.getByRole('alert').filter({ hasText: message }).first().waitFor();
    assert.equal(requests, 0);
    evidence.push({ count, length, requests, message });
  }
  return evidence;
}

const checks = {
  following5: (page) => following(page, 5),
  following12: (page) => following(page, 12),
  following30: (page) => following(page, 30),
  tag: (page) => walk(page, '$/discover?t=' + tag, 3, (b) => b.limit === 24 && values(where(b).tags).includes(tag)),
  channel: (page) =>
    walk(
      page,
      channels.get(channelId).name + ':' + channelId + '?view=content',
      3,
      (b) => b.limit === 24 && values(where(b)['signing-channel-id']).includes(channelId)
    ),
  text: textResults,
  prefix,
  related,
  latest,
  errors,
  limits,
};

for (const name of only.length ? only : Object.keys(checks)) {
  assert(Object.hasOwn(checks, name), 'Unknown check ' + name);
  const browser = await chromium.launch({
    args: process.platform === 'darwin' ? ['--single-process', '--no-zygote', '--disable-gpu'] : [],
  });
  const requests = [];
  const result = { name, requests };
  const pending = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 990 }, locale: 'en-US' });
    page.setDefaultTimeout(timeout);
    await page.context().route('**/*', (route) => {
      const r = route.request();
      const local = new URL(r.url()).origin === origin;
      return local || (r.resourceType() === 'image' && r.method() === 'GET') ? route.continue() : route.abort();
    });
    page.on('response', (response) => {
      if (!response.url().endsWith('/query')) return;
      const request = response.request();
      const record = { url: request.url(), status: response.status(), body: request.postDataJSON() };
      requests.push(record);
      pending.push(
        response
          .json()
          .then((reply) => {
            const { ids, cursor } = reply.body ?? reply;
            Object.assign(record, { ids, cursor });
          })
          .catch((error) => {
            record.error = error.message;
          })
      );
    });
    try {
      result.evidence = await checks[name](page);
      if (name === 'limits') assert.equal(requests.length, 0);
      else assert(requests.length && requests.every((r) => r.url === endpoint));
      if (name !== 'errors')
        assert(
          requests.every((r) => r.status === 200),
          'Failed search request'
        );
      console.log('PASS', name, result.evidence);
    } finally {
      result.tiles = await tiles(page);
      await page.screenshot({ path: path.join(out, name + '.png'), timeout: 10000 });
    }
  } catch (error) {
    result.error = error.message;
    console.error('FAIL', name, error.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
    await Promise.allSettled(pending);
    writeFileSync(path.join(out, name + '.json'), JSON.stringify(result, null, 2) + '\n');
  }
}
