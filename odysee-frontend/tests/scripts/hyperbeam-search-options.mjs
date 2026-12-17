import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';

import {
  SEARCH_FILTERS,
  SEARCH_HEADERS,
  SEARCH_PATH,
  SearchLimitError,
  earliestReleaseTime,
  fetchSearchPage,
  hyperbeamChannelSearchRequest,
  hyperbeamClaimSearchRequest,
  hyperbeamSearchRequest,
  readSearchPage,
  VIEWABLE_TYPES,
} from '../../ui/util/hyperbeamSearch.ts';
import { MATURE_TAGS } from '../../ui/constants/tags.ts';

const now = 1_000_000;
const channel = 'a'.repeat(40);
const profile = 'N'.repeat(43);
const channels = [channel, profile];
const files = ['stream', 'repost'];
// Every listing asks for content: LBRY claims by `claim-type`, the page's
// upload and channel items by their ANS-110 `type`. Without a claim type or a
// channel it also asks for any message whose `content-type` the page shows, of
// the chosen media kinds; text search does so for files too.
const KINDS = {
  stream: { 'claim-type': ['stream'], type: ['video', 'music', 'image', 'blog-post', 'social-post'] },
  repost: { 'claim-type': ['repost'] },
  channel: { 'claim-type': ['channel'], type: ['channel'] },
  collection: { 'claim-type': ['collection'] },
};
const ALL = Object.keys(KINDS);
const viewable = (...majors) => VIEWABLE_TYPES.filter((type) => majors.includes(type.split('/')[0]));
function content(kinds = ALL, shows = false) {
  const merged = shows ? { 'content-type': shows === true ? VIEWABLE_TYPES : shows } : {};
  for (const kind of kinds) {
    for (const [key, values] of Object.entries(KINDS[kind])) merged[key] = [...(merged[key] || []), ...values];
  }
  return Object.fromEntries(
    Object.entries(merged).map(([key, values]) => [key, values.length === 1 ? values[0] : values])
  );
}
// LBRY claims list `tags`; the page's uploads sign one `Topic:<tag>` key per
// tag, which the node reads in lower case.
const topic = (tag) => `topic:${encodeURIComponent(tag).replaceAll('.', '%2E')}`.toLowerCase();
const topics = (tags) => Object.fromEntries(tags.map((tag) => [topic(tag), tag]));
const tagged = (...tags) => ({ tags: tags.length === 1 ? tags[0] : tags, ...topics(tags) });
// LBRY claims list `languages`; the page's uploads sign one `Language:<code>`
// key per language. A language filter is one `any` object naming both.
const spoken = (...codes) => ({
  languages: codes.length === 1 ? codes[0] : codes,
  ...Object.fromEntries(codes.map((code) => [`language:${code}`, code])),
});
const blocked = ['b'.repeat(40), 'X'.repeat(43)];
// Excluding a channel names it under the key its kind of message holds.
const blockedBy = { 'signing-channel-id': blocked[0], 'channel-id': blocked[1] };
// A scope over both kinds is one `any` object, whose pairs are alternatives.
const either = { 'signing-channel-id': channel, 'channel-id': profile };
const related = { mode: 'any', video: true, free_only: true, nsfw: false, language: 'en', related_to: 'current' };
// Unlisted and private claims stay out of every list that does not ask for their tags.
const visibility = ['c:unlisted', 'c:private'];
const listed = { tags: visibility, ...topics(visibility) };
// Hiding mature content excludes LBRY tags and the `nsfw` the page's uploads sign.
const safe = (...tags) => ({
  tags: [...new Set([...tags, ...visibility, ...MATURE_TAGS])],
  ...topics([...new Set([...tags, ...visibility])]),
  nsfw: '1',
});
const hidden = safe();
// Media choices exclude the other kinds by LBRY stream type and upload MIME major type.
const only = {
  video: { stream_type: ['audio', 'image', 'document'], media: ['audio', 'text', 'image', 'application'] },
  audio: { stream_type: ['video', 'image', 'document'], media: ['video', 'text', 'image', 'application'] },
  av: { stream_type: ['image', 'document'], media: ['text', 'image', 'application'] },
};
const paid = ['c:purchase', 'c:rental'];
const newest = { sort: 'newest', until: now };
const text = (query, options) => hyperbeamSearchRequest(query, options, now);
const list = (options) => hyperbeamClaimSearchRequest(options, now);
const BODY = ['q', 'mode', 'where', 'any', 'not', 'signer', 'sort', 'since', 'until', 'limit', 'cursor'];
const KEYS = [
  'content-type',
  'claim-type',
  'type',
  'schema',
  'signing-channel-id',
  'channel-id',
  'claim-name',
  'name',
  'claim-id',
  'stream_type',
  'media',
  'tags',
  'languages',
  'nsfw',
];

// Compare the entire POST body, allowing only the order of keys inside the JSON strings to vary.
// The first `any` object is the content the request asks for: every kind
// asks for viewable messages too, unless a channel scopes the request.
function check(request, { kinds = ALL, shows = kinds === ALL, ...expected }) {
  const { where, any, not, ...body } = request;
  assert.deepEqual(
    Object.keys(request).filter((key) => !BODY.includes(key)),
    []
  );
  for (const filter of [where, any, not]) {
    if (filter === undefined) continue;
    assert.equal(typeof filter, 'string');
    for (const object of [JSON.parse(filter)].flat()) {
      assert.deepEqual(
        Object.keys(object).filter((key) => !KEYS.includes(key) && !/^(topic|language):/.test(key)),
        []
      );
    }
  }
  assert.deepEqual(
    {
      ...body,
      ...(where && { where: JSON.parse(where) }),
      ...(any && { any: JSON.parse(any) }),
      ...(not && { not: JSON.parse(not) }),
    },
    { ...expected, any: [content(kinds, shows), ...(expected.any || [])] }
  );
}

function listing(options, limit, filters, order = newest) {
  check(list(options), { limit, ...order, ...filters });
}

test('controls without a key stay hidden', () => {
  assert.deepEqual(SEARCH_FILTERS, { claimType: true, duration: false, lbcFee: false, amountOrder: false });
});

test('a listing asks for what the page can show, or narrows to Odysee kinds', () => {
  const [unscoped] = JSON.parse(text('tea', {}).any);
  assert.deepEqual(unscoped['content-type'], VIEWABLE_TYPES);
  for (const type of ['video/mp4', 'audio/mpeg', 'image/png', 'text/markdown', 'application/pdf', 'application/json'])
    assert.ok(VIEWABLE_TYPES.includes(type), type);
  for (const type of ['application/javascript', 'text/css', 'font/woff2', 'application/xml', 'application/x-mpegurl'])
    assert.ok(!VIEWABLE_TYPES.includes(type), type);
  assert.deepEqual(JSON.parse(text('tea', { claimType: 'file' }).any)[0]['content-type'], VIEWABLE_TYPES);
  assert.equal(JSON.parse(text('tea', { claimType: 'channel' }).any)[0]['content-type'], undefined);
  // Text is a document: the search page's Text choice finds JSON and PDF.
  const documents = JSON.parse(text('tea', { claimType: 'file', text: true }).any)[0]['content-type'];
  assert.deepEqual(documents, viewable('text', 'application'));
  assert.ok(documents.includes('application/json') && !documents.includes('video/mp4'));
  assert.equal(JSON.parse(list({ claim_type: ['stream'] }).any)[0]['content-type'], undefined);
  assert.equal(JSON.parse(list({ channel_ids: [profile] }).any)[0]['content-type'], undefined);
  assert.equal(
    JSON.parse(hyperbeamChannelSearchRequest('tea', { channelId: profile, limit: 5 }).any)[0]['content-type'],
    undefined
  );
});

test('T1 results, options, phrases and date order', () => {
  check(text('  green tea  ', { claimType: 'file,channel' }), {
    q: 'green tea',
    limit: 20,
    kinds: [...files, 'channel'],
    shows: true,
    not: listed,
  });
  check(text('green tea', { exact: true }), { q: 'green tea', mode: 'phrase', limit: 20, not: listed });
  check(text('green "tea"', {}), { q: 'green "tea"', limit: 20, not: listed });
  check(text('tea', { claimType: 'file,channel', video: true, audio: true, nsfw: false }), {
    q: 'tea',
    limit: 20,
    kinds: [...files, 'channel'],
    shows: viewable('audio', 'video'),
    not: { ...only.av, ...hidden },
  });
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
      kinds: files,
      shows: viewable('audio', 'video'),
      sort: 'oldest',
      since: 395200,
      any: [spoken('en')],
      not: { ...only.av, ...blockedBy, ...safe(...paid) },
    }
  );
  check(text('tea', { claimType: 'channel', audio: true, video: true, sort_by: 'release_time' }), {
    q: 'tea',
    limit: 20,
    kinds: ['channel'],
    ...newest,
    not: listed,
  });
  assert.equal(earliestReleaseTime('today', 200_000), 113_600);
  assert.equal(earliestReleaseTime('', 200_000), null);
});

test('T2 related excludes the subject at the node', () => {
  check(text('music music video', { ...related, claimType: 'file', size: 20, not_channel_ids: blocked }), {
    q: 'music music video',
    mode: 'any',
    limit: 20,
    kinds: files,
    shows: viewable('video'),
    any: [spoken('en')],
    not: { ...only.video, 'claim-id': 'current', ...blockedBy, ...safe(...paid) },
  });
});

test('T3 shorts', () => {
  check(text('Music Motion', { ...related, claimType: 'stream', size: 50, max_duration: 3 }), {
    q: 'Music Motion',
    mode: 'any',
    limit: 50,
    kinds: ['stream'],
    shows: viewable('video'),
    any: [spoken('en')],
    not: { ...only.video, 'claim-id': 'current', ...safe(...paid) },
  });
});

test('T4 channel results keep release order and relevance', () => {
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
      kinds: files,
      since: 100,
      where: { 'signing-channel-id': channel },
      not: { ...only.audio, ...hidden },
    });
  }
  check(hyperbeamChannelSearchRequest('music', { channelId: channel, limit: 24, sortField: 'release_time' }, now), {
    q: 'music',
    limit: 24,
    kinds: files,
    ...newest,
    where: { 'signing-channel-id': channel },
    not: hidden,
  });
  check(
    hyperbeamChannelSearchRequest(
      'music',
      { channelId: profile, limit: 24, showMature: true, sortField: 'release_time', sortAscending: true },
      now
    ),
    { q: 'music', limit: 24, kinds: files, sort: 'oldest', where: { 'channel-id': profile }, not: listed }
  );
});

test('T5 desktop and mobile completions', () => {
  for (const size of [5, 20]) {
    check(text('motio', { size, mode: 'prefix', nsfw: false }), {
      q: 'motio',
      mode: 'prefix',
      limit: size,
      not: hidden,
    });
  }
  check(text('motio', { size: 5, mode: 'prefix', nsfw: true, language: 'en' }), {
    q: 'motio',
    mode: 'prefix',
    limit: 5,
    any: [spoken('en')],
    not: listed,
  });
});

// The suggestion hook skips channel-only searches while no key marks a channel.
test('T6 mentions', () => {
  check(text('infinity', { size: 10, mode: 'prefix', claimType: 'channel', nsfw: false }), {
    q: 'infinity',
    mode: 'prefix',
    limit: 10,
    kinds: ['channel'],
    not: hidden,
  });
});

test('T7 channel finder', () => {
  check(text('philadelp', { size: 15, mode: 'prefix', claimType: 'channel', nsfw: false }), {
    q: 'philadelp',
    mode: 'prefix',
    limit: 15,
    kinds: ['channel'],
    not: hidden,
  });
});

test('T8 home section picker scopes before selection', () => {
  check(text('music', { channel_ids: [channel], size: 20 }), {
    q: 'music',
    limit: 20,
    shows: false,
    where: { 'signing-channel-id': channel },
    not: listed,
  });
  check(text('music', { channel_ids: [profile], size: 20 }), {
    q: 'music',
    limit: 20,
    shows: false,
    where: { 'channel-id': profile },
    not: listed,
  });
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
      kinds: files,
      any: [spoken('en', 'es'), either, tagged('science', 'tea'), tagged('c:purchase'), tagged('tutorial')],
      not: { ...only.av, ...safe('mature', 'hidden') },
    },
    { sort: 'newest', since: 501, until: 899 }
  );
  listing({ page_size: 24, any_tags: ['science', 'tea'] }, 24, {
    any: [tagged('science', 'tea')],
    not: hidden,
  });
});

test('L2 Following includes full channel sets and exclusions', () => {
  const followed = Array.from({ length: 30 }, (_, i) => String(i).padStart(40, '0'));
  listing(
    { page_size: 36, claim_type: files, channel_ids: followed, not_channel_ids: blocked, release_time: '>700' },
    36,
    { kinds: files, where: { 'signing-channel-id': followed }, not: { ...blockedBy, ...hidden } },
    { ...newest, since: 701 }
  );
  const profiles = [profile, 'M'.repeat(43)];
  listing({ page_size: 36, claim_type: files, channel_ids: profiles }, 36, {
    kinds: files,
    where: { 'channel-id': profiles },
    not: hidden,
  });
});

test('L3 followed tags', () => {
  listing({ page_size: 24, any_tags: ['tea', 'coffee'], not_tags: ['mature'], any_languages: ['en'] }, 24, {
    any: [spoken('en'), tagged('tea', 'coffee')],
    not: safe('mature'),
  });
});

test('L4 channel suggestions exclude subscriptions', () => {
  listing({ page_size: 24, claim_type: 'channel', not_channel_ids: channels, not_tags: ['hidden'] }, 24, {
    kinds: ['channel'],
    not: { 'signing-channel-id': channel, 'channel-id': profile, ...safe('hidden') },
  });
});

test('L5 channel content and oldest order', () => {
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
      kinds: files,
      where: { 'signing-channel-id': channel },
      any: [tagged('music')],
      not: { ...only.video, ...hidden },
    },
    { sort: 'oldest', since: 400 }
  );
});

test('L6 active subscriptions before the minute', () => {
  listing(
    { page_size: 10, claim_type: files, channel_ids: channels, release_time: '<999960', limit_claims_per_channel: 1 },
    10,
    { kinds: files, any: [either], not: hidden },
    { sort: 'newest', until: 999959 }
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
      { kinds: ['stream'], any: [either, tagged(tag)], not: safe('mature') },
      { sort: 'oldest', since: 999901 }
    );
  }
});

test('L8 home content and collection fallback', () => {
  listing(
    { page_size: 12, claim_type: 'stream', channel_ids: [channel], stream_types: ['audio'], not_tags: ['nsfw'] },
    12,
    { kinds: ['stream'], where: { 'signing-channel-id': channel }, not: { ...only.audio, ...safe('nsfw') } }
  );
  listing({ page_size: 1, channel_ids: [channel], claim_type: 'collection' }, 1, {
    kinds: ['collection'],
    where: { 'signing-channel-id': channel },
    not: hidden,
  });
});

test('L9 Shorts detection', () => {
  listing(
    { page_size: 1, channel_ids: [channel], stream_types: ['video'], duration: '<=180', content_aspect_ratio: '<=1' },
    1,
    { shows: false, where: { 'signing-channel-id': channel }, not: { ...only.video, ...hidden } }
  );
});

test('L10 channel Shorts', () => {
  listing({ page_size: 50, channel_ids: [channel], claim_type: ['stream'], duration: '<=180' }, 50, {
    kinds: ['stream'],
    where: { 'signing-channel-id': channel },
    not: hidden,
  });
});

test('L11 library', () => {
  const own = { claim_type: ['stream'], channel_ids: channels, order_by: ['height'], page_size: 20 };
  listing({ ...own, any_tags: paid }, 20, { kinds: ['stream'], any: [either, tagged(...paid)], not: hidden });
  listing({ ...own, fee_amount: '>0' }, 20, { kinds: ['stream'], any: [either], not: hidden });
  listing(
    { ...own, any_tags: ['c:scheduled:show'], order_by: ['^release_time'], release_time: '>1000000' },
    20,
    { kinds: ['stream'], any: [either, tagged('c:scheduled:show')], not: hidden },
    { sort: 'oldest', since: 1000001 }
  );
});

test('L12 hidden and scheduled', () => {
  const tags = ['c:scheduled:show', 'c:scheduled:hide'];
  listing(
    { claim_type: 'stream', any_tags: tags, release_time: '>997200', order_by: ['^release_time'] },
    20,
    { kinds: ['stream'], any: [tagged(...tags)], not: hidden },
    { sort: 'oldest', since: 997201 }
  );
});

test('L13 recent publish filters', () => {
  listing({ page_size: 100, claim_type: 'stream', channel_ids: channels, any_tags: ['c:unlisted'] }, 100, {
    kinds: ['stream'],
    any: [either, tagged('c:unlisted')],
    not: { tags: ['c:private', ...MATURE_TAGS], ...topics(['c:private']), nsfw: '1' },
  });
});

test('L14 name check looks the name up in own channels', () => {
  listing({ name: 'candidate', channel_ids: channels, page_size: 50 }, 50, {
    shows: false,
    any: [either, { 'claim-name': 'candidate', name: 'candidate' }],
    not: hidden,
  });
  listing({ name: 'candidate', channel_ids: [profile], page_size: 50 }, 50, {
    shows: false,
    where: { 'channel-id': profile, name: 'candidate' },
    not: hidden,
  });
});

test('L15 latest link with resolved channel', () => {
  listing({ channel_ids: [channel], stream_types: ['audio', 'video'] }, 20, {
    shows: false,
    where: { 'signing-channel-id': channel },
    not: { ...only.av, ...hidden },
  });
  listing({ channel_ids: [profile], stream_types: ['audio', 'video'] }, 20, {
    shows: false,
    where: { 'channel-id': profile },
    not: { ...only.av, ...hidden },
  });
});

test('L16 no-source setup', () => {
  listing({ channel_ids: [channel], claim_type: ['stream'], has_no_source: true }, 20, {
    kinds: ['stream'],
    where: { 'signing-channel-id': channel },
    not: hidden,
  });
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
      kinds: files,
      any: [spoken('en'), either, tagged('music')],
      not: { ...only.video, tags: ['hidden', ...visibility], ...topics(['hidden', ...visibility]) },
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

test('media kinds map to LBRY stream types and upload MIME types', () => {
  listing({ stream_types: ['document'] }, 20, {
    shows: viewable('text', 'application'),
    not: { stream_type: ['audio', 'video', 'image'], media: ['audio', 'video', 'image'], ...hidden },
  });
  listing({ stream_types: ['binary'] }, 20, {
    shows: viewable('text', 'application'),
    not: { stream_type: ['audio', 'video', 'image'], media: ['audio', 'video', 'text', 'image'], ...hidden },
  });
  listing({ stream_types: ['audio', 'video', 'image', 'document'] }, 20, { not: hidden });
  check(text('notes', { claimType: 'file', text: true, application: true, nsfw: true }), {
    q: 'notes',
    limit: 20,
    kinds: files,
    shows: viewable('text', 'application'),
    not: { stream_type: ['audio', 'video', 'image'], media: ['audio', 'video', 'image'], ...listed },
  });
});

test('unlisted and private claims are excluded unless a list requests their tags', () => {
  listing({ any_tags: ['c:unlisted'] }, 20, {
    any: [tagged('c:unlisted')],
    not: { tags: ['c:private', ...MATURE_TAGS], ...topics(['c:private']), nsfw: '1' },
  });
  listing({ all_tags: ['c:private'] }, 20, {
    any: [tagged('c:private')],
    not: { tags: ['c:unlisted', ...MATURE_TAGS], ...topics(['c:unlisted']), nsfw: '1' },
  });
  listing({ not_tags: ['mature'] }, 20, { not: safe('mature') });
});

const ids = Array.from({ length: 2048 }, (_, i) => String(i).padStart(40, '0'));
const over = ids.concat(channel);
const limitError = { message: 'Search filters are limited to 2048 values, 64 keys each and 128 KiB.' };
// Values every listing spends: the content it asks for and the excluded
// visibility tags, under `tags` and their topic keys. A channel's listing
// asks for its kinds only.
const spent = Object.values(content(ALL, true)).flat().length + 2 * visibility.length;
const scoped = Object.values(content()).flat().length + 2 * visibility.length;
// Values the default exclusions take from the budget: tags, topics and `nsfw`.
const defaults = spent + MATURE_TAGS.length + 1;
const scopedDefaults = scoped + MATURE_TAGS.length + 1;

for (const [option, filter, key] of [
  ['channel_ids', 'where', 'signing-channel-id'],
  ['claim_ids', 'where', 'claim-id'],
  ['not_channel_ids', 'not', 'signing-channel-id'],
]) {
  test(`${filter} ${key} is kept in full at 2048 values and refused one over`, () => {
    const shows = option !== 'channel_ids';
    const kept = ids.slice(shows ? spent : scoped);
    const not = { ...listed, ...(filter === 'not' && { [key]: kept }) };
    const where = filter === 'where' && { where: { [key]: kept } };
    listing({ nsfw: true, [option]: kept }, 20, { shows, ...where, not });
    assert.throws(() => list({ nsfw: true, [option]: kept.concat(channel) }), limitError);
  });
}

// A filter has at most 64 keys. Excluded tags need every topic key; a list
// of alternatives finds uploads by its first tags only.
test('excluded tags are kept in full at 64 keys and refused one over', () => {
  const excluded = Array.from({ length: 64 - 1 - visibility.length }, (_, i) => `tag ${i}.`);
  listing({ nsfw: true, not_tags: excluded }, 20, {
    not: { tags: [...excluded, ...visibility], ...topics([...excluded, ...visibility]) },
  });
  assert.equal(topic('tag 0.'), 'topic:tag%200%2e');
  assert.throws(() => list({ nsfw: true, not_tags: [...excluded, 'one more'] }), limitError);
});

test('tag alternatives match LBRY tags in full and uploads by the first 63', () => {
  const many = Array.from({ length: 100 }, (_, i) => `tag${i}`);
  listing({ nsfw: true, any_tags: many }, 20, {
    any: [{ tags: many, ...topics(many.slice(0, 63)) }],
    not: listed,
  });
  listing({ nsfw: true, any_tags: ['News', 'news', 'Été'] }, 20, {
    any: [
      {
        tags: ['News', 'news', 'Été'],
        'topic:news': ['News', 'news'],
        'topic:%c3%89t%c3%a9': 'Été',
        'topic:%c3%a9t%c3%a9': 'Été',
      },
    ],
    not: listed,
  });
});

test('language alternatives match LBRY languages in full and uploads by the first 63', () => {
  const many = Array.from({ length: 100 }, (_, i) => `l${i}`);
  listing({ nsfw: true, any_languages: many }, 20, {
    any: [{ ...spoken(...many.slice(0, 63)), languages: many }],
    not: listed,
  });
  listing({ nsfw: true, any_languages: ['zh-Hans', 'en'] }, 20, {
    any: [{ languages: ['zh-Hans', 'en'], 'language:zh-hans': 'zh-Hans', 'language:en': 'en' }],
    not: listed,
  });
});

test('the related claim exclusion stays mandatory even when other exclusions consume the budget', () => {
  const excluded = ids.slice(1 + spent);
  check(text('clip', { related_to: channel, not_channel_ids: excluded }), {
    q: 'clip',
    limit: 20,
    not: { 'claim-id': channel, 'signing-channel-id': excluded, ...listed },
  });
  assert.throws(() => text('clip', { related_to: channel, not_channel_ids: ids.slice(spent) }), SearchLimitError);
});

test('only render-hidden channels can be cut, after all required filters', () => {
  const room = ids.length - spent;
  for (const channels of [ids, over]) {
    listing({ nsfw: true, hidden_channel_ids: channels }, 20, {
      not: { 'signing-channel-id': ids.slice(0, room), ...listed },
    });
  }
  const required = ids.slice(1 + scopedDefaults);
  listing({ channel_ids: required, hidden_channel_ids: blocked }, 20, {
    shows: false,
    where: { 'signing-channel-id': required },
    not: { 'signing-channel-id': blocked[0], ...hidden },
  });
  const full = ids.slice(scopedDefaults);
  listing({ channel_ids: full, hidden_channel_ids: blocked }, 20, {
    shows: false,
    where: { 'signing-channel-id': full },
    not: hidden,
  });
  assert.throws(
    () => list({ channel_ids: ids.slice(scopedDefaults - 1), hidden_channel_ids: blocked }),
    SearchLimitError
  );
  check(text('words', { hidden_channel_ids: ids, not_channel_ids: blocked, nsfw: false }), {
    q: 'words',
    limit: 20,
    not: {
      'signing-channel-id': [blocked[0], ...ids.slice(0, ids.length - defaults - blocked.length)],
      'channel-id': blocked[1],
      ...hidden,
    },
  });
});

test('128 KiB and one byte over count escaped UTF-8 in each filter', () => {
  const values = Array.from({ length: 1000 }, (_, i) => String(i).padEnd(124, 'x'));
  function fill(filter, key) {
    const filled = [...values, 'é"\\'];
    const bytes = Buffer.byteLength(JSON.stringify({ ...filter, [key]: filled }));
    filled[filled.length - 1] += 'x'.repeat(128 * 1024 - bytes);
    return filled;
  }
  const required = fill({}, 'claim-id');
  assert.equal(Buffer.byteLength(list({ claim_ids: required }).where), 128 * 1024);
  required[0] += 'x';
  assert.throws(() => list({ claim_ids: required }), SearchLimitError);

  const excluded = fill(hidden, 'channel-id');
  assert.equal(Buffer.byteLength(list({ not_channel_ids: excluded }).not), 128 * 1024);
  excluded[0] += 'x';
  assert.throws(() => list({ not_channel_ids: excluded }), SearchLimitError);

  const named = fill({ ...hidden, 'signing-channel-id': channel }, 'channel-id');
  const options = { not_channel_ids: named, hidden_channel_ids: [channel, ...blocked] };
  listing(options, 20, { not: { ...hidden, 'channel-id': named, 'signing-channel-id': channel } });
  assert.equal(Buffer.byteLength(list(options).not), 128 * 1024);
  named[0] += 'x';
  listing(options, 20, { not: { ...hidden, 'channel-id': named } });
  assert.throws(() => list({ not_channel_ids: [...named, channel] }), SearchLimitError);
});

test('inclusive equality, tighter ceilings and malformed ranges', () => {
  listing(
    { release_time: '=123', timestamp: '<=124', duration: '60' },
    20,
    { not: hidden },
    {
      sort: 'newest',
      since: 123,
      until: 123,
    }
  );
  listing({ release_time: '<2000000', timestamp: '<=1900000', fee_amount: '<=0' }, 20, { not: hidden });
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
