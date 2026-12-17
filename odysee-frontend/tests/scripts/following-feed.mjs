import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { fetchSearchPage, hyperbeamClaimSearchRequest } from '../../ui/util/hyperbeamSearch.ts';
import { MATURE_TAGS } from '../../ui/constants/tags.ts';
import { searchPageHasMore, searchPageNeedsFetch } from '../../ui/util/searchPagination.ts';
import { committerUri } from '../../ui/util/nativeMessageVerification.ts';

// Exercise the actual integration function with controlled discovery and exact
// hydration. Fixtures are not evidence of a live legacy-source migration.
const source = fs.readFileSync(new URL('../../ui/util/hyperbeam.ts', import.meta.url), 'utf8');
const start = source.indexOf('export async function fetchHyperbeamSearch(');
const end = source.indexOf('\nasync function fetchNativeChannelClaimSearch', start);
const helper = (name) => {
  const from = source.indexOf(`\nfunction ${name}(`);
  return source.slice(from, source.indexOf('\n}\n', from) + 2);
};
const native = 'N'.repeat(43);
const owner = 'O'.repeat(43);
const legacy = 'a'.repeat(40);
const other = 'c'.repeat(40);
// Each item holds the channel key of its kind: LBRY claims name the signing
// channel and their claim type, the page's uploads their channel and ANS-110
// type and have a committer. A resolved hit has a claim ID and the channel
// that signed it; search shows each claim once.
const corpus = [
  ...Array.from({ length: 9 }, (_, i) => ({
    id: `exact-${i}`,
    claim_id: `exact-${i}`,
    signing_channel: { claim_id: i % 2 ? legacy : other },
    keys: { 'signing-channel-id': i % 2 ? legacy : other, 'claim-type': i === 4 ? 'channel' : 'stream' },
    release_time: 100 - i,
    value_type: i === 4 ? 'channel' : 'stream',
  })),
  ...Array.from({ length: 3 }, (_, i) => ({
    id: `upload-${i}`,
    claim_id: `upload-${i}`,
    signing_channel: { claim_id: native },
    keys: { 'channel-id': native, type: 'video' },
    signer: committerUri(owner),
    release_time: 50 - i,
    value_type: 'stream',
  })),
  // Another wallet names the channel.
  ...Array.from({ length: 3 }, (_, i) => ({
    id: `forged-${i}`,
    claim_id: `forged-${i}`,
    keys: { 'channel-id': native, type: 'video' },
    signer: committerUri('F'.repeat(43)),
    release_time: 60 - i,
    value_type: 'stream',
  })),
];
const requests = [];
let now = 1234000;
let unavailable = new Set();
const context = {
  exports: {},
  toNumber: (value, fallback) => Number(value ?? fallback),
  hyperbeamClaimSearchRequest,
  fetchSearchPage,
  Date: { now: () => now },
  resolveStoreClaimForUri: async (uri) =>
    uri === 'lbry://@channel' ? { claim_id: legacy, value_type: 'channel' } : null,
  // The native channel's reference@1.0 init.
  fetchReferenceMessage: async (id) => (id === native ? { id, is_init: true, owner } : null),
  referenceAuthority: (init) => init.owner,
  committerUri,
  fetchSearchLocators: async (request) => {
    requests.push(request);
    const where = Object.entries(JSON.parse(request.where || '{}'));
    const any = JSON.parse(request.any || '[]').map(Object.entries);
    const holds =
      (item) =>
      ([key, value]) =>
        [].concat(value).includes(item.keys[key]);
    const ranked = corpus.filter(
      (item) =>
        (!request.signer || item.signer === request.signer) &&
        where.every(holds(item)) &&
        any.every((pairs) => pairs.some(holds(item)))
    );
    if (request.sort === 'oldest') ranked.reverse();
    const start = request.cursor ? ranked.findIndex((item) => item.id === request.cursor) + 1 : 0;
    const ids = ranked.slice(start, start + request.limit).map((item) => item.id);
    return { ids, cursor: ids.length === request.limit ? ids.at(-1) : undefined };
  },
  resolveImmutableClaimById: async (id) => {
    // Resolve out of order to catch accidental completion-order merging.
    await new Promise((resolve) => setTimeout(resolve, id.endsWith('0') ? 10 : 0));
    return unavailable.has(id) ? null : corpus.find((item) => item.id === id);
  },
};
const integration = [helper('value'), helper('paramValues'), helper('isClaimId'), source.slice(start, end)].join('\n');
vm.runInNewContext(ts.transpile(integration, { module: ts.ModuleKind.CommonJS }), context);
const search = context.exports.fetchHyperbeamSearch;
const options = { channel_ids: [other, legacy], page_size: 4, order_by: ['release_time'] };
const first = await search({ ...options, page: 1 });
assert.deepEqual(JSON.parse(requests[0].where), { 'signing-channel-id': [other, legacy] });
assert.deepEqual(
  Array.from(first.items, (item) => item.id),
  ['exact-0', 'exact-1', 'exact-2', 'exact-3']
);
assert.equal(first.has_more, true);
unavailable = new Set(['exact-4', 'exact-5']);
now += 90000;
const second = await search({ ...options, page: 2, continuation: first.continuation });
assert.equal(requests.length, 2);
assert.deepEqual(requests[1], { ...requests[0], cursor: 'exact-3' });
assert.equal(requests[1].until, 1234);
assert.deepEqual(
  Array.from(second.items, (item) => item.id),
  ['exact-6', 'exact-7']
);
assert.equal(second.has_more, true, 'missing hydration must not truncate discovery');
assert.equal(searchPageHasMore(second.has_more, second.items.length, 4), true);
assert.equal(searchPageNeedsFetch(3, second.page), true, 'short hydrated pages can advance');
const third = await search({ ...options, page: 3, continuation: second.continuation });
assert.equal(requests[2].cursor, 'exact-7');
assert.equal(third.has_more, false);
assert.deepEqual(
  Array.from(third.items, (item) => item.id),
  ['exact-8']
);
assert.equal(searchPageNeedsFetch(3, third.page), false, 'completed pages are not requested repeatedly');
unavailable = new Set(corpus.slice(0, 4).map((item) => item.id));
const emptyHydration = await search({ ...options, page: 1 });
assert.equal(emptyHydration.items.length, 0);
assert.equal(emptyHydration.has_more, true, 'an entirely unavailable page is not discovery exhaustion');
assert.equal(searchPageNeedsFetch(2, emptyHydration.page), true);
unavailable.clear();
const oldest = await search({ ...options, page: 1, order_by: ['^release_time'] });
assert.deepEqual(
  Array.from(oldest.items, (item) => item.id),
  ['exact-8', 'exact-7', 'exact-6', 'exact-5']
);
const unfollowed = await search({ ...options, channel_ids: [other], page: 1, continuation: second.continuation });
assert.ok(unfollowed.items.length && unfollowed.items.every((item) => item.signing_channel.claim_id === other));
assert.equal(requests.at(-1).cursor, undefined, 'changed following starts with page one');
const refreshed = await search({ ...options, channel_ids: [other], page: 1 });
assert.deepEqual(
  Array.from(refreshed.items, (item) => item.id),
  Array.from(unfollowed.items, (item) => item.id)
);
assert.equal(searchPageHasMore(undefined, 4, 4), true, 'legacy callers retain count fallback');
assert.equal(searchPageHasMore(false, 4, 4), false, 'explicit exhaustion wins');
// A page channel's listing selects its uploads by their own key and by the
// channel's owner, so items another wallet signed do not take its places.
const profiles = await search({ ...options, channel_ids: [native], page: 1 });
assert.deepEqual(JSON.parse(requests.at(-1).where), { 'channel-id': native });
assert.equal(requests.at(-1).signer, committerUri(owner));
assert.deepEqual(
  Array.from(profiles.items, (item) => item.id),
  ['upload-0', 'upload-1', 'upload-2']
);
const mixed = await search({ ...options, channel_ids: [native, legacy], page: 1 });
assert.equal(requests.at(-1).signer, undefined, 'one signer cannot scope several channels');
assert.ok(mixed.items.every((item) => !item.id.startsWith('forged-')));
const unknown = requests.length;
await assert.rejects(search({ channel_ids: ['M'.repeat(43)] }), /Search channel unavailable/);
assert.equal(requests.length, unknown, 'a channel without an owner cannot broaden a search');
// A list asks the search for the kinds it shows.
const streams = await search({ ...options, page: 1, page_size: 10, claim_type: ['stream', 'repost'] });
assert.deepEqual(JSON.parse(requests.at(-1).where), { 'signing-channel-id': [other, legacy] });
assert.deepEqual(JSON.parse(requests.at(-1).any)[0]['claim-type'], ['stream', 'repost']);
assert.deepEqual(
  Array.from(streams.items, (item) => item.id),
  ['exact-0', 'exact-1', 'exact-2', 'exact-3', 'exact-5', 'exact-6', 'exact-7', 'exact-8']
);
assert.equal(streams.has_more, false);

const latest = await search({ channel: 'lbry://@channel', page: 1, stream_types: ['audio', 'video'] });
const sent = requests.at(-1);
assert.deepEqual(
  { ...sent, where: JSON.parse(sent.where), any: JSON.parse(sent.any), not: JSON.parse(sent.not) },
  {
    where: { 'signing-channel-id': legacy },
    any: [
      {
        'claim-type': ['stream', 'repost', 'channel', 'collection'],
        type: ['video', 'music', 'image', 'blog-post', 'social-post', 'channel'],
      },
    ],
    not: {
      stream_type: ['image', 'document'],
      media: ['text', 'image', 'application'],
      tags: ['c:unlisted', 'c:private', ...MATURE_TAGS],
      'topic:c%3aunlisted': 'c:unlisted',
      'topic:c%3aprivate': 'c:private',
      nsfw: '1',
    },
    sort: 'newest',
    until: 1324,
    limit: 20,
  }
);
assert.ok(latest.items.length && latest.items.every((item) => item.signing_channel.claim_id === legacy));
const before = requests.length;
await assert.rejects(search({ channel: 'lbry://@missing' }), /Search channel unavailable/);
assert.equal(requests.length, before, 'a failed channel resolution cannot broaden a search');
const followed = Array.from({ length: 2048 }, (_, i) => String(i).padStart(40, '0'));
await assert.rejects(search({ channel_ids: followed }), /2048 values, 64 keys each and 128 KiB/);
assert.equal(requests.length, before, 'a feed over budget with nsfw must not send a partial subscription list');

// Exercise the production reducer, not just the standalone pagination helper.
const reducer = fs.readFileSync(new URL('../../ui/redux/reducers/claims.ts', import.meta.url), 'utf8');
const reducerStart = reducer.indexOf('reducers[ACTIONS.CLAIM_SEARCH_COMPLETED]');
const reducerEnd = reducer.indexOf('reducers[ACTIONS.CLAIM_SEARCH_FAILED]', reducerStart);
const reducerContext = {
  reducers: {},
  ACTIONS: { CLAIM_SEARCH_COMPLETED: 'completed' },
  searchPageHasMore,
  handleClaimAction: () => ({}),
};
vm.runInNewContext(ts.transpile(reducer.slice(reducerStart, reducerEnd)), reducerContext);
const state = reducerContext.reducers.completed(
  { resolvingIds: [], failedToResolveIds: [] },
  {
    data: {
      query: '{}',
      urls: ['exact-6', 'exact-7'],
      page: 2,
      pageSize: 4,
      hasMore: true,
      continuation: second.continuation,
    },
  }
);
assert.equal(state.claimSearchByQueryLastPageReached['{}'], false);
assert.equal(state.claimSearchByQueryMiscInfo['{}'].page, 2);
assert.equal(state.claimSearchByQueryMiscInfo['{}'].continuation.cursor, 'exact-7');
assert.equal(state.claimSearchByQueryMiscInfo['{}'].hasMore, true);
// Actual component page selection: hash/filter navigation can be POP, not PUSH.
const component = fs.readFileSync(new URL('../../ui/component/claimListDiscover/view.tsx', import.meta.url), 'utf8');
const pageStart = component.indexOf('let effectivePage = page;');
const pageEnd = component.indexOf('options.page = effectivePage;', pageStart);
const pageContext = {
  page: 2,
  didSearchCriteriaChange: true,
  didNavigateForward: false,
  claimSearchResult: undefined,
  searchPageInfo: undefined,
  dynamicPageSize: 24,
};
vm.runInNewContext(ts.transpile(`${component.slice(pageStart, pageEnd)}\nresult = effectivePage;`), pageContext);
assert.equal(pageContext.result, 1, 'new sort/channel criteria start at page one even after POP navigation');
// Category continuation waits for visible tiles; ordinary ranked feeds must
// release that wait once the discovery page completes, even with missing tiles.
const pendingStart = component.indexOf('// Ranked discovery completes a page');
const pendingEnd = component.indexOf('}, [uris, loading, page, searchPageInfo]);', pendingStart);
assert.ok(pendingStart >= 0 && pendingEnd > pendingStart);
for (const snapshotUris of [undefined, ['snapshot-tile']]) {
  const pendingContext = {
    uris: snapshotUris,
    loading: false,
    page: 2,
    searchPageInfo: { page: 2, hasMore: true },
    paginationUriCountRef: { current: 23 },
    paginationTargetCountRef: { current: 47 },
    paginationAdvancedPageRef: { current: 2 },
    released: false,
  };
  pendingContext.setPaginationPending = (pending) => {
    pendingContext.released = !pending;
  };
  vm.runInNewContext(`(() => { ${component.slice(pendingStart, pendingEnd)} })()`, pendingContext);
  assert.equal(pendingContext.released, !snapshotUris, 'only ranked feeds release the visible-tile wait');
}
console.log('Following feed controlled ordering/pagination/unfollow/refresh/claim-type tests passed');
