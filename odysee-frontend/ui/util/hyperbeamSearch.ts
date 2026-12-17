import { MATURE_TAGS, PURCHASE_TAG, RENTAL_TAG, VISIBILITY_TAGS } from '../constants/tags.ts';

export const SEARCH_PATH = '/~search-index@1.0/query';
export const SEARCH_HEADERS = {
  accept: 'application/json',
  'accept-bundle': 'true',
  'cache-control': 'no-cache, no-store',
  'content-type': 'application/json',
};

// The query matches exact values of keys that messages hold. It has no
// numeric ranges or amount order, and no key holds an LBC fee or marks a
// legacy channel, repost or playlist. The page hides these controls.
export const SEARCH_FILTERS = { claimType: false, duration: false, lbcFee: false, amountOrder: false };

export type HyperbeamSearchRequest = {
  q?: string;
  mode?: 'phrase' | 'any' | 'prefix';
  where?: string;
  any?: string;
  not?: string;
  // The committer URI of each hit's commitment.
  signer?: string;
  sort?: 'newest' | 'oldest';
  since?: number;
  until?: number;
  limit: number;
  cursor?: string;
};

type SearchPage = { ids: Array<string>; cursor?: string };
export type SearchContinuation = { request: HyperbeamSearchRequest; page: number; cursor?: string };
type Filter = Record<string, string | Array<string>>;
type Bounds = { since?: number; until?: number };
const MEDIA_TYPES = ['audio', 'video', 'text', 'image', 'application'];
const STREAM_TYPES = ['audio', 'video', 'image', 'document'];
const MAX_FILTER_VALUES = 2048;
const MAX_FILTER_BYTES = 128 * 1024;
const LBRY_CLAIM_ID = /^[0-9a-f]{40}$/i;
// Decoded LBRY claims and the page's uploads name channels and names under
// different keys. `where` needs every key, so a scope over both kinds puts
// each pair of keys in one `any` object. `not` names both kinds.
const LBRY_KEYS = { channel: 'signing-channel-id', name: 'claim-name' };
const UPLOAD_KEYS = { channel: 'channel-id', name: 'name' };
// LBRY streams name their kind, the page's uploads their MIME major type.
const STREAM_TYPE: Record<string, string> = {
  text: 'document',
  application: 'document',
  binary: 'document',
  model: 'document',
};
const MIME_TYPES: Record<string, Array<string>> = { document: ['text', 'application'], binary: ['application'] };

export class SearchLimitError extends Error {
  constructor() {
    super(`Search filters are limited to ${MAX_FILTER_VALUES} values and ${MAX_FILTER_BYTES / 1024} KiB.`);
  }
}

// Each of `where`, `any` and `not` is one JSON string. Only add a partial
// list for channels the caller also hides when rendering.
export function encodeSearchFilters(
  where: Filter,
  not: Filter = {},
  hiddenChannelIds: Array<string> = [],
  any: Array<Filter> = []
) {
  const remaining = [where, not, ...any].reduce((count, filter) => count - valueCount(filter), MAX_FILTER_VALUES);
  if (remaining < 0) throw new SearchLimitError();

  const encoder = new TextEncoder();
  const fits = (filter: Filter | Array<Filter>) => {
    const json = JSON.stringify(filter);
    return encoder.encode(json).length <= MAX_FILTER_BYTES ? json : undefined;
  };
  const encode = (count: number) => {
    const filter = { ...not };
    excludeChannels(filter, hiddenChannelIds.slice(0, count));
    return fits(filter);
  };

  let low = 0;
  let high = Math.min(remaining, hiddenChannelIds.length);
  if (encode(high)) low = high;
  // Find the longest prefix that fits, including JSON escaping and UTF-8.
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (encode(mid)) low = mid;
    else high = mid - 1;
  }
  const excluded = encode(low);
  const required = fits(where);
  const either = fits(any);
  if (!required || !either || !excluded) throw new SearchLimitError();
  return {
    ...(Object.keys(where).length && { where: required }),
    ...(any.length && { any: either }),
    ...(excluded !== '{}' && { not: excluded }),
  };
}

export function hyperbeamSearchRequest(
  query: string,
  options: Record<string, any>,
  nowSeconds = Math.floor(Date.now() / 1000)
): HyperbeamSearchRequest {
  const where: Filter = {};
  const any: Array<Filter> = [];
  const not: Filter = {};
  const media = MEDIA_TYPES.filter((type) => options[type]);
  if (normalizedClaimTypes(options.claimType).join() !== 'channel') excludeMedia(not, media);
  if (options.related_to) not['claim-id'] = options.related_to;
  alternatives(where, 'claim-id', options.claim_ids);
  scope(where, any, options.channel_ids);
  excludeChannels(not, stringList(options.not_channel_ids));
  alternatives(where, 'languages', options.language);
  excludeTags(not, options.free_only ? { not_tags: [PURCHASE_TAG, RENTAL_TAG] } : {}, options.nsfw === false);

  const since = earliestReleaseTime(options.time_filter, nowSeconds);
  const sort =
    options.sort_by === '^release_time' ? 'oldest' : options.sort_by === 'release_time' ? 'newest' : undefined;
  return {
    ...searchText(query, options.mode, options.exact),
    ...encodeSearchFilters(where, not, options.hidden_channel_ids, any),
    ...(sort && { sort }),
    ...(since !== null && { since }),
    ...(sort === 'newest' && { until: nowSeconds }),
    limit: searchLimit(options.size),
  };
}

function searchText(query: string, mode?: HyperbeamSearchRequest['mode'], exact?: boolean) {
  const text = query.trim();
  if (mode) return { q: text, mode };
  const quoted = /^".+"$/s.test(text);
  if (quoted || exact) return { q: quoted ? text.slice(1, -1).trim() : text, mode: 'phrase' as const };
  return { q: text };
}

export function hyperbeamChannelSearchRequest(
  query: string,
  params: {
    channelId: string;
    showMature?: boolean | null;
    mediaType?: string | null;
    earliestReleaseTime?: number | null;
    minDuration?: number | null;
    maxDuration?: number | null;
    sortField?: string | null;
    sortAscending?: boolean;
    limit: number;
  },
  nowSeconds = Math.floor(Date.now() / 1000)
): HyperbeamSearchRequest {
  const request: HyperbeamSearchRequest = { ...searchText(query), limit: searchLimit(params.limit) };
  const where: Filter = {};
  scope(where, [], params.channelId);
  const not: Filter = {};
  if (params.mediaType) excludeMedia(not, [params.mediaType]);
  excludeTags(not, {}, !params.showMature);
  if (params.earliestReleaseTime) request.since = Math.floor(params.earliestReleaseTime);
  if (params.sortField === 'release_time') {
    request.sort = params.sortAscending ? 'oldest' : 'newest';
    if (!params.sortAscending) request.until = nowSeconds;
  }
  return { ...request, ...encodeSearchFilters(where, not) };
}

export function hyperbeamClaimSearchRequest(
  options: Record<string, any>,
  nowSeconds = Math.floor(Date.now() / 1000)
): HyperbeamSearchRequest {
  const where: Filter = {};
  const any: Array<Filter> = [];
  const not: Filter = {};
  const channels = options.channel_ids || options.channelIds || options.channel_id || options['channel-id'];
  excludeMedia(not, stringList(options.stream_types || options.media_type));
  excludeTags(not, options, options.nsfw !== true);
  alternatives(where, 'languages', options.any_languages || options.language);
  scope(where, any, channels, options.name);
  excludeChannels(not, stringList(options.not_channel_ids));
  alternatives(where, 'claim-id', options.claim_ids);
  alternatives(where, 'tags', options.any_tags);
  for (const tag of stringList(options.all_tags)) any.push({ tags: tag });

  const sort = stringList(options.order_by)[0] === '^release_time' ? 'oldest' : 'newest';
  const bounds: Bounds = sort === 'newest' ? { until: nowSeconds } : {};
  applyRange(bounds, options.release_time);
  applyRange(bounds, options.timestamp);
  return {
    ...encodeSearchFilters(where, not, options.hidden_channel_ids, any),
    sort,
    ...bounds,
    limit: searchLimit(options.page_size),
  };
}

export function excludedTags(options: Record<string, any> = {}): Array<string> {
  const requested = [...stringList(options.any_tags), ...stringList(options.all_tags)];
  const hidden = Object.values(VISIBILITY_TAGS).filter((tag) => !requested.includes(tag));
  return [...new Set([...stringList(options.not_tags), ...hidden])];
}

// The page's uploads sign `nsfw` from their tags.
function excludeTags(not: Filter, options: Record<string, any>, hideMature: boolean) {
  const tags = excludedTags(options);
  alternatives(not, 'tags', hideMature ? [...new Set([...tags, ...MATURE_TAGS])] : tags);
  if (hideMature) not.nsfw = '1';
}

// Without a page profile in scope, names are those of LBRY claims.
function scope(where: Filter, any: Array<Filter>, channelIds: any, names?: any) {
  const ids = stringList(channelIds);
  const kinds = [LBRY_KEYS, UPLOAD_KEYS]
    .map((keys) => ({ keys, channels: ids.filter((id) => LBRY_CLAIM_ID.test(id) === (keys === LBRY_KEYS)) }))
    .filter(({ keys, channels }) => channels.length || (keys === LBRY_KEYS && ids.length === 0));
  for (const field of ['channel', 'name'] as const) {
    const either: Filter = {};
    for (const { keys, channels } of kinds) alternatives(either, keys[field], field === 'channel' ? channels : names);
    if (kinds.length > 1 && Object.keys(either).length) any.push(either);
    else Object.assign(where, either);
  }
}

function excludeChannels(not: Filter, ids: Array<string>) {
  for (const keys of [LBRY_KEYS, UPLOAD_KEYS]) {
    const own = ids.filter((id) => LBRY_CLAIM_ID.test(id) === (keys === LBRY_KEYS));
    alternatives(not, keys.channel, [...stringList(not[keys.channel]), ...own]);
  }
}

// Messages without either key, such as channels and reposts, still match.
function excludeMedia(not: Filter, kinds: Array<string>) {
  if (!kinds.length) return;
  const streams = kinds.map((kind) => STREAM_TYPE[kind] || kind);
  const mimes = kinds.flatMap((kind) => MIME_TYPES[kind] || [kind]);
  const otherStreams = STREAM_TYPES.filter((type) => !streams.includes(type));
  const otherMimes = MEDIA_TYPES.filter((type) => !mimes.includes(type));
  alternatives(not, 'stream_type', otherStreams);
  alternatives(not, 'media', otherMimes);
}

function applyRange(bounds: Bounds, comparisons: string | Array<string>) {
  for (const value of stringList(comparisons)) {
    const match = value.match(/^(<=|>=|<|>|=)?\s*(\d+)$/);
    if (!match) throw new Error('Invalid search range');
    const [, op = '=', raw] = match;
    const seconds = Number(raw);
    if (!op.startsWith('<')) bounds.since = Math.max(bounds.since ?? 0, seconds + (op === '>' ? 1 : 0));
    if (!op.startsWith('>')) bounds.until = Math.min(bounds.until ?? Infinity, seconds - (op === '<' ? 1 : 0));
  }
}

function searchLimit(value: number) {
  return Math.max(1, Math.min(100, Math.floor(Number(value) || 20)));
}

function valueCount(filter: Filter) {
  return Object.values(filter).reduce<number>((count, value) => count + (Array.isArray(value) ? value.length : 1), 0);
}

function alternatives(filter: Filter, key: string, value: any) {
  const values = stringList(value);
  if (values.length) filter[key] = values.length === 1 ? values[0] : values;
}

function stringList(value: any): Array<string> {
  const source = Array.isArray(value) ? value : String(value ?? '').split(',');
  return source.map((item) => String(item ?? '').trim()).filter(Boolean);
}

function normalizedClaimTypes(value: any): Array<string> {
  const requested = stringList(value);
  const mapped = requested.flatMap((item) => (item === 'file' ? ['stream', 'repost'] : [item]));
  return Array.from(new Set(mapped.filter((item) => ['stream', 'repost', 'channel'].includes(item))));
}

export function earliestReleaseTime(timeFilter: any, nowSeconds: number): number | null {
  const seconds = {
    lasthour: 60 * 60,
    today: 24 * 60 * 60,
    thisweek: 7 * 24 * 60 * 60,
    thismonth: 30 * 24 * 60 * 60,
    thisyear: 365 * 24 * 60 * 60,
  }[String(timeFilter || '')];
  return seconds ? Math.max(0, Math.floor(nowSeconds - seconds)) : null;
}

export async function readSearchPage(response: Response): Promise<SearchPage> {
  if (!response.ok) {
    throw Object.assign(new Error(`Search failed (${response.status})`), { status: response.status });
  }
  const { ids, cursor } = await response.json();
  if (
    !Array.isArray(ids) ||
    ids.some((id) => typeof id !== 'string' || !id) ||
    (cursor !== undefined && typeof cursor !== 'string')
  ) {
    throw new Error('Invalid search response');
  }
  return { ids, cursor };
}

// Redux keeps the last completed page. Direct SDK callers can request a
// later page without that state, but must walk every preceding cursor.
export async function fetchSearchPage(
  request: HyperbeamSearchRequest,
  page: number,
  previous: SearchContinuation | undefined,
  fetchPage: (request: HyperbeamSearchRequest) => Promise<SearchPage>
) {
  const resume = previous && previous.page < page && JSON.stringify(previous.request) === JSON.stringify(request);
  let current = resume ? previous.page : 0;
  let cursor = resume ? previous.cursor : undefined;
  while (current < page) {
    if (current && !cursor) throw new Error('Search page is past the end of the results');
    const result = await fetchPage(cursor ? { ...request, cursor } : request);
    cursor = result.cursor;
    if (++current === page) return { ...result, continuation: { request, page, cursor } };
  }
  throw new Error('Invalid search page');
}
