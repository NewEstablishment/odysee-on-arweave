import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';

import {
  SEARCH_HEADERS,
  SEARCH_PATH,
  SearchLimitError,
  earliestReleaseTime,
  fetchSearchPage,
  hyperbeamChannelSearchRequest,
  hyperbeamClaimSearchRequest,
  hyperbeamSearchRequest,
  readSearchPage,
} from '../../ui/util/hyperbeamSearch.ts';

const now = 1_000_000;
const channel = 'a'.repeat(40);
const channels = [channel, 'N'.repeat(43)];
const files = ['stream', 'repost'];
const blocked = ['b'.repeat(40), 'X'.repeat(43)];
const related = { mode: 'any', video: true, free_only: true, nsfw: false, language: 'en', related_to: 'current' };
// Unlisted and private claims stay out of every list that does not ask for their tags.
const visibility = ['c:unlisted', 'c:private'];
const listed = { 'not-tag': visibility };
const video = { media: 'video', nsfw: 0, fee: 0, 'not-claim-id': 'current', language: 'en', ...listed };
const newest = { nsfw: 0, until: now, ...listed };
const stream = { type: 'stream', ...newest };
const text = (query, options) => hyperbeamSearchRequest(query, options, now);
const list = (options) => hyperbeamClaimSearchRequest(options, now);

// Compare the entire POST body, allowing only the order of keys inside the JSON string to vary.
function check(request, expected) {
  const { where, ...body } = request;
  assert.equal(typeof where, 'string');
  assert.deepEqual({ ...body, where: JSON.parse(where) }, expected);
}

function listing(options, limit, where, sort = 'newest') {
  check(list(options), { limit, sort, where });
}

test('T1 results, options, phrases and date order', () => {
  check(text('  green tea  ', { claimType: 'file,channel' }), { q: 'green tea', limit: 20, where: listed });
  check(text('green tea', { exact: true }), { q: 'green tea', mode: 'phrase', limit: 20, where: listed });
  check(text('green "tea"', {}), { q: 'green "tea"', limit: 20, where: listed });
  check(
    text('"green tea"', {
      claimType: 'file',
      video: true,
      audio: true,
      nsfw: false,
      free_only: true,
      language: 'en',
      time_filter: 'thisweek',
      min_duration: 2,
      max_duration: 10,
      sort_by: '^release_time',
      not_channel_ids: blocked,
    }),
    {
      q: 'green tea',
      mode: 'phrase',
      limit: 20,
      sort: 'oldest',
      where: {
        type: files,
        media: ['audio', 'video'],
        nsfw: 0,
        fee: 0,
        'not-channel': blocked,
        language: 'en',
        ...listed,
        since: 395200,
        'min-duration': 120,
        'max-duration': 600,
      },
    }
  );
  check(text('tea', { claimType: 'channel', audio: true, video: true, sort_by: 'release_time' }), {
    q: 'tea',
    limit: 20,
    sort: 'newest',
    where: { type: 'channel', until: now, ...listed },
  });
  assert.equal(earliestReleaseTime('today', 200_000), 113_600);
  assert.equal(earliestReleaseTime('', 200_000), null);
});

test('T2 related excludes the subject at the node', () => {
  check(text('music music video', { ...related, claimType: 'file', size: 20, not_channel_ids: blocked }), {
    q: 'music music video',
    mode: 'any',
    limit: 20,
    where: { ...video, type: files, 'not-channel': blocked },
  });
});

test('T3 shorts', () => {
  check(text('Music Motion', { ...related, claimType: 'stream', size: 50, max_duration: 3 }), {
    q: 'Music Motion',
    mode: 'any',
    limit: 50,
    where: { ...video, type: 'stream', 'max-duration': 180 },
  });
});

test('T4 channel results use seconds and numeric ordering', () => {
  const options = {
    channelId: channel,
    mediaType: 'audio',
    earliestReleaseTime: 100,
    minDuration: 30,
    maxDuration: 300,
    sortField: 'effective_amount',
    limit: 24,
  };
  for (const sortAscending of [false, true]) {
    check(hyperbeamChannelSearchRequest('music', { ...options, sortAscending }, now), {
      q: 'music',
      limit: 24,
      sort: sortAscending ? 'amount-asc' : 'amount-desc',
      where: { channel, nsfw: 0, media: 'audio', ...listed, since: 100, 'min-duration': 30, 'max-duration': 300 },
    });
  }
  check(hyperbeamChannelSearchRequest('music', { channelId: channel, limit: 24, sortField: 'release_time' }, now), {
    q: 'music',
    limit: 24,
    where: { channel, ...newest },
    sort: 'newest',
  });
});

test('T5 desktop and mobile completions', () => {
  for (const size of [5, 20]) {
    check(text('motio', { size, mode: 'prefix', nsfw: false }), {
      q: 'motio',
      mode: 'prefix',
      limit: size,
      where: { nsfw: 0, ...listed },
    });
  }
});

test('T6 mentions', () => {
  check(text('infinity', { size: 10, mode: 'prefix', claimType: 'channel', nsfw: false }), {
    q: 'infinity',
    mode: 'prefix',
    limit: 10,
    where: { type: 'channel', nsfw: 0, ...listed },
  });
});

test('T7 channel finder', () => {
  check(text('philadelp', { size: 15, mode: 'prefix', claimType: 'channel', nsfw: false }), {
    q: 'philadelp',
    mode: 'prefix',
    limit: 15,
    where: { type: 'channel', nsfw: 0, ...listed },
  });
});

test('T8 home section picker scopes before selection', () => {
  check(text('music', { channel_ids: [channel], size: 20 }), { q: 'music', limit: 20, where: { channel, ...listed } });
});

test('L1 Discover intersects groups and both bounds', () => {
  listing(
    {
      page_size: 24,
      claim_type: files,
      any_languages: ['en', 'es'],
      any_tags: ['science', 'tea'],
      all_tags: ['c:purchase', 'tutorial'],
      not_tags: ['mature', 'hidden'],
      stream_types: ['audio', 'video'],
      channel_ids: channels,
      release_time: '>500',
      timestamp: '<900',
    },
    24,
    {
      type: files,
      channel: channels,
      media: ['audio', 'video'],
      language: ['en', 'es'],
      tag: ['science', 'tea'],
      'all-tag': ['c:purchase', 'tutorial'],
      'not-tag': ['mature', 'hidden', ...visibility],
      nsfw: 0,
      since: 501,
      until: 899,
    }
  );
});

test('L2 Following includes full channel sets and exclusions', () => {
  const followed = Array.from({ length: 30 }, (_, i) => String(i).padStart(40, '0'));
  listing(
    { page_size: 36, claim_type: files, channel_ids: followed, not_channel_ids: blocked, release_time: '>700' },
    36,
    { ...newest, type: files, channel: followed, 'not-channel': blocked, since: 701 }
  );
});

test('L3 followed tags', () => {
  listing({ page_size: 24, any_tags: ['tea', 'coffee'], not_tags: ['mature'], any_languages: ['en'] }, 24, {
    ...newest,
    tag: ['tea', 'coffee'],
    'not-tag': ['mature', ...visibility],
    language: 'en',
  });
});

test('L4 channel suggestions exclude subscriptions', () => {
  listing({ page_size: 24, claim_type: 'channel', not_channel_ids: channels, not_tags: ['hidden'] }, 24, {
    ...newest,
    type: 'channel',
    'not-channel': channels,
    'not-tag': ['hidden', ...visibility],
  });
});

test('L5 channel content, duration intersection and oldest order', () => {
  listing(
    {
      page_size: 24,
      channel_ids: [channel],
      claim_type: files,
      stream_types: ['video'],
      any_tags: ['music'],
      order_by: ['^release_time'],
      timestamp: '>=400',
      release_time: '>300',
      duration: ['>=5', '>20', '<180'],
    },
    24,
    {
      nsfw: 0,
      ...listed,
      type: files,
      channel,
      tag: 'music',
      media: 'video',
      since: 400,
      'min-duration': 21,
      'max-duration': 179,
    },
    'oldest'
  );
});

test('L6 active subscriptions before the minute', () => {
  listing(
    { page_size: 10, claim_type: files, channel_ids: channels, release_time: '<999960', limit_claims_per_channel: 1 },
    10,
    { type: files, channel: channels, nsfw: 0, ...listed, until: 999959 }
  );
});

test('L7 upcoming live and scheduled rows', () => {
  for (const tag of ['c:scheduled-livestream', 'c:scheduled:show']) {
    listing(
      {
        page_size: 50,
        claim_type: ['stream'],
        any_tags: [tag],
        not_tags: ['mature'],
        channel_ids: channels,
        order_by: ['^release_time'],
        release_time: '>999900',
      },
      50,
      { type: 'stream', nsfw: 0, channel: channels, tag, 'not-tag': ['mature', ...visibility], since: 999901 },
      'oldest'
    );
  }
});

test('L8 home content and collection fallback', () => {
  listing(
    { page_size: 12, claim_type: 'stream', channel_ids: [channel], stream_types: ['audio'], not_tags: ['nsfw'] },
    12,
    { ...stream, channel, media: 'audio', 'not-tag': ['nsfw', ...visibility] }
  );
  listing({ page_size: 1, channel_ids: [channel], claim_type: 'collection' }, 1, { ...newest, channel });
});

test('L9 Shorts detection', () => {
  listing(
    { page_size: 1, channel_ids: [channel], stream_types: ['video'], duration: '<=180', content_aspect_ratio: '<=1' },
    1,
    { ...newest, channel, media: 'video', 'max-duration': 180 }
  );
});

test('L10 channel Shorts', () => {
  listing({ page_size: 50, channel_ids: [channel], claim_type: ['stream'], duration: '<=180' }, 50, {
    ...stream,
    channel,
    'max-duration': 180,
  });
});

test('L11 library', () => {
  const own = { claim_type: ['stream'], channel_ids: channels, order_by: ['height'], page_size: 20 };
  listing({ ...own, any_tags: ['c:purchase', 'c:rental'] }, 20, {
    ...stream,
    channel: channels,
    tag: ['c:purchase', 'c:rental'],
  });
  listing({ ...own, fee_amount: '>0' }, 20, { ...stream, channel: channels });
  listing(
    { ...own, any_tags: ['c:scheduled:show'], order_by: ['^release_time'], release_time: '>1000000' },
    20,
    { nsfw: 0, ...listed, type: 'stream', channel: channels, tag: 'c:scheduled:show', since: 1000001 },
    'oldest'
  );
});

test('L12 hidden and scheduled', () => {
  const tags = ['c:scheduled:show', 'c:scheduled:hide'];
  listing(
    { claim_type: 'stream', any_tags: tags, release_time: '>997200', order_by: ['^release_time'] },
    20,
    { nsfw: 0, ...listed, type: 'stream', tag: tags, since: 997201 },
    'oldest'
  );
});

test('L13 recent publish filters', () => {
  listing({ page_size: 100, claim_type: 'stream', channel_ids: channels, any_tags: ['c:unlisted'] }, 100, {
    ...stream,
    channel: channels,
    tag: 'c:unlisted',
    'not-tag': 'c:private',
  });
});

test('L14 name check enumerates own channels', () => {
  listing({ name: 'candidate', channel_ids: channels, page_size: 50 }, 50, { ...newest, channel: channels });
});

test('L15 latest link with resolved channel', () => {
  listing({ channel_ids: [channel], stream_types: ['audio', 'video'] }, 20, {
    ...newest,
    channel,
    media: ['audio', 'video'],
  });
});

test('L16 no-source setup', () => {
  listing({ channel_ids: [channel], claim_type: ['stream'], has_no_source: true }, 20, { ...stream, channel });
});

test('L17 dynamic tiles', () => {
  listing(
    {
      page_size: 8,
      nsfw: true,
      claim_type: files,
      any_languages: ['en'],
      channel_ids: channels,
      any_tags: ['music'],
      not_tags: ['hidden'],
      stream_types: ['video'],
    },
    8,
    {
      type: files,
      until: now,
      language: 'en',
      channel: channels,
      tag: 'music',
      'not-tag': ['hidden', ...visibility],
      media: 'video',
    }
  );
});

test('L18 homepage lists through the generic search and reads by ID only', () => {
  const plan = JSON.parse(gunzipSync(readFileSync(new URL('../../homepage/homepage-plan.json.gz', import.meta.url))));
  assert.doesNotMatch(JSON.stringify(plan), /"source":"search"/);
  const script = readFileSync(new URL('../../homepage/homepage.lua', import.meta.url), 'utf8');
  assert.deepEqual([...new Set(script.match(/\/~[\w.@-]+\/[\w-]+/g))].sort(), [
    '/~cache@1.0/read',
    '/~search-index@1.0/query',
  ]);
  assert.doesNotMatch(script, /odysee-store|source-claims|local_search/);
});

test('unlisted and private claims are excluded unless a list requests their tags', () => {
  listing({ any_tags: ['c:unlisted'] }, 20, { ...newest, tag: 'c:unlisted', 'not-tag': 'c:private' });
  listing({ all_tags: ['c:private'] }, 20, { ...newest, 'all-tag': 'c:private', 'not-tag': 'c:unlisted' });
  listing({ not_tags: ['mature'] }, 20, { ...newest, 'not-tag': ['mature', ...visibility] });
});

const ids = Array.from({ length: 2048 }, (_, i) => String(i).padStart(40, '0'));
const over = ids.concat(channel);
const limitError = { message: 'Search filters are limited to 2048 values and 128 KiB.' };

for (const [option, field] of [
  ['channel_ids', 'channel'],
  ['any_tags', 'tag'],
  ['claim_ids', 'claim-id'],
  ['not_channel_ids', 'not-channel'],
  ['not_tags', 'not-tag'],
]) {
  test(field + ' is kept in full at 2048 values and refused one over', () => {
    const kept = ids.slice(visibility.length);
    const values = field === 'not-tag' ? kept.concat(visibility) : kept;
    listing({ nsfw: true, [option]: kept }, 20, { ...listed, [field]: values, until: now });
    assert.throws(() => list({ nsfw: true, [option]: kept.concat(channel) }), limitError);
  });
}

test('not-claim-id stays mandatory even when other exclusions consume the budget', () => {
  const excluded = ids.slice(1 + visibility.length);
  check(text('clip', { related_to: channel, not_channel_ids: excluded }), {
    q: 'clip',
    limit: 20,
    where: { 'not-claim-id': channel, 'not-channel': excluded, ...listed },
  });
  assert.throws(
    () => text('clip', { related_to: channel, not_channel_ids: ids.slice(visibility.length) }),
    SearchLimitError
  );
});

test('only render-hidden channels can be cut, after all required filters', () => {
  const room = ids.length - visibility.length;
  for (const channels of [ids, over]) {
    listing({ nsfw: true, hidden_channel_ids: channels }, 20, {
      'not-channel': ids.slice(0, room),
      ...listed,
      until: now,
    });
  }
  const required = ids.slice(2 + visibility.length);
  listing({ channel_ids: required, hidden_channel_ids: blocked }, 20, {
    ...newest,
    channel: required,
    'not-channel': blocked[0],
  });
  const full = ids.slice(1 + visibility.length);
  listing({ channel_ids: full, hidden_channel_ids: blocked }, 20, { ...newest, channel: full });
  assert.throws(
    () => list({ channel_ids: ids.slice(visibility.length), hidden_channel_ids: blocked }),
    SearchLimitError
  );
  check(text('words', { hidden_channel_ids: ids, not_channel_ids: blocked, nsfw: false }), {
    q: 'words',
    limit: 20,
    where: { nsfw: 0, 'not-channel': [...blocked, ...ids.slice(0, room - 3)], ...listed },
  });
});

test('128 KiB and one byte over count escaped UTF-8, including ranges', () => {
  const tags = Array.from({ length: 1030 }, (_, i) => String(i).padEnd(124, 'x'));
  function fill(where, field = 'tag', extra = []) {
    const values = [...tags, 'é"\\'];
    const bytes = Buffer.byteLength(JSON.stringify({ ...where, [field]: [...values, ...extra] }));
    values[values.length - 1] += 'x'.repeat(128 * 1024 - bytes);
    return values;
  }
  const tag = fill({ ...newest, 'not-channel': channel });
  const options = { any_tags: tag, hidden_channel_ids: [channel, ...blocked] };
  listing(options, 20, { ...newest, tag, 'not-channel': channel });
  assert.equal(Buffer.byteLength(list(options).where), 128 * 1024);
  tag[0] += 'x';
  listing(options, 20, { ...newest, tag });
  assert.throws(() => list({ any_tags: tag, not_channel_ids: [channel] }), SearchLimitError);

  const required = fill(newest);
  assert.equal(Buffer.byteLength(list({ any_tags: required }).where), 128 * 1024);
  required[0] += 'x';
  assert.throws(() => list({ any_tags: required }), SearchLimitError);
  const excluded = fill(newest, 'not-tag', visibility);
  assert.equal(Buffer.byteLength(list({ not_tags: excluded }).where), 128 * 1024);
  excluded[0] += 'x';
  assert.throws(() => list({ not_tags: excluded }), SearchLimitError);
});

test('inclusive equality, tighter ceilings and malformed ranges', () => {
  listing({ release_time: '=123', timestamp: '<=124', duration: '60' }, 20, {
    nsfw: 0,
    ...listed,
    since: 123,
    until: 123,
    'min-duration': 60,
    'max-duration': 60,
  });
  listing({ release_time: '<2000000', timestamp: '<=1900000', fee_amount: '<=0' }, 20, { ...newest, fee: 0 });
  assert.throws(() => list({ release_time: 'tomorrow' }), /Invalid search range/);
});

test('continuation belongs to one request, jumps walk missing pages', async () => {
  const sent = [];
  const send = async (body) => {
    sent.push(body);
    return { ids: ['one'], cursor: body.cursor === 'next' ? 'last' : 'next' };
  };
  const request = list({ channel_ids: channels });
  const first = await fetchSearchPage(request, 1, undefined, send);
  const second = await fetchSearchPage(request, 2, first.continuation, send);
  assert.deepEqual(sent, [request, { ...request, cursor: 'next' }]);
  const changed = list({ channel_ids: blocked });
  await fetchSearchPage(changed, 1, second.continuation, send);
  assert.deepEqual(sent.pop(), changed);
  await fetchSearchPage(changed, 3, first.continuation, send);
  assert.deepEqual(sent.slice(-3), [changed, { ...changed, cursor: 'next' }, { ...changed, cursor: 'last' }]);
  await assert.rejects(
    fetchSearchPage(request, 2, undefined, async () => ({ ids: [] })),
    /past the end/
  );
});

test('bundled ids ignore transport commitments and failures cannot retry or return empty pages', async () => {
  assert.equal(SEARCH_PATH, '/~search-index@1.0/query');
  assert.deepEqual(SEARCH_HEADERS, {
    accept: 'application/json',
    'accept-bundle': 'true',
    'cache-control': 'no-cache, no-store',
    'content-type': 'application/json',
  });
  assert.deepEqual(
    await readSearchPage(Response.json({ ids: ['b', 'a'], scores: [3, 2], cursor: 'x', commitments: {} })),
    { ids: ['b', 'a'], cursor: 'x' }
  );
  assert.deepEqual((await readSearchPage(Response.json({ ids: [] }))).ids, []);
  await assert.rejects(readSearchPage(Response.json({ 'ids+link': 'broken' })), /Invalid search response/);
  for (const status of [400, 422, 503]) {
    let attempts = 0;
    const request = list({ channel_ids: channels });
    await assert.rejects(
      fetchSearchPage(request, 1, undefined, (body) => {
        assert.deepEqual(body, request);
        attempts++;
        return readSearchPage(new Response(null, { status }));
      }),
      { status }
    );
    assert.equal(attempts, 1);
  }
});
