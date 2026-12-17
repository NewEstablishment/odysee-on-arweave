import { VISIBILITY_TAGS } from '../constants/tags.ts';

export const SEARCH_PATH = '/~search-index@1.0/query';
export const SEARCH_HEADERS = {
  accept: 'application/json',
  'accept-bundle': 'true',
  'cache-control': 'no-cache, no-store',
  'content-type': 'application/json',
};

export type HyperbeamSearchRequest = {
  q?: string;
  mode?: 'phrase' | 'any' | 'prefix';
  where?: string;
  sort?: 'newest' | 'oldest' | 'amount-desc' | 'amount-asc';
  limit: number;
  cursor?: string;
};

type SearchPage = { ids: Array<string>; cursor?: string };
export type SearchContinuation = { request: HyperbeamSearchRequest; page: number; cursor?: string };
type Where = Record<string, number | string | Array<string>>;
const MEDIA_TYPES = ['audio', 'video', 'text', 'image', 'application'];
const MAX_WHERE_VALUES = 2048;
const MAX_WHERE_BYTES = 128 * 1024;

export class SearchLimitError extends Error {
  constructor() {
    super(`Search filters are limited to ${MAX_WHERE_VALUES} values and ${MAX_WHERE_BYTES / 1024} KiB.`);
  }
}

// The index counts exact values. Ranges only consume space in the JSON.
// Only add a partial list for channels the caller also hides when rendering.
export function encodeSearchWhere(where: Where, hiddenChannelIds: Array<string> = []) {
  let remaining = MAX_WHERE_VALUES;
  for (const [key, value] of Object.entries(where)) {
    if (['since', 'until', 'min-duration', 'max-duration'].includes(key)) continue;
    remaining -= Array.isArray(value) ? value.length : 1;
  }
  if (remaining < 0) throw new SearchLimitError();

  const encoder = new TextEncoder();
  const excluded = stringList(where['not-channel']);
  const encode = (count: number) => {
    const filters = { ...where };
    if (count) alternatives(filters, 'not-channel', excluded.concat(hiddenChannelIds.slice(0, count)));
    const json = JSON.stringify(filters);
    return encoder.encode(json).length <= MAX_WHERE_BYTES ? json : undefined;
  };

  let low = 0;
  let high = Math.min(remaining, hiddenChannelIds.length);
  const full = encode(high);
  if (full) return full;
  // Find the longest prefix that fits, including JSON escaping and UTF-8.
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (encode(mid)) low = mid;
    else high = mid - 1;
  }
  const json = encode(low);
  if (!json) throw new SearchLimitError();
  return json;
}

export function hyperbeamSearchRequest(
  query: string,
  options: Record<string, any>,
  nowSeconds = Math.floor(Date.now() / 1000)
): HyperbeamSearchRequest {
  const where: Where = {};
  const types = normalizedClaimTypes(options.claimType);
  if (types.length < 3) alternatives(where, 'type', types);
  const media = MEDIA_TYPES.filter((type) => options[type]);
  if (where.type !== 'channel' && media.length < MEDIA_TYPES.length) alternatives(where, 'media', media);
  if (options.nsfw === false) where.nsfw = 0;
  if (options.free_only) where.fee = 0;
  if (options.related_to) where['not-claim-id'] = options.related_to;
  alternatives(where, 'claim-id', options.claim_ids);
  alternatives(where, 'channel', options.channel_ids);
  alternatives(where, 'not-channel', options.not_channel_ids);
  alternatives(where, 'language', options.language);
  alternatives(where, 'not-tag', excludedTags());

  const since = earliestReleaseTime(options.time_filter, nowSeconds);
  if (since !== null) where.since = since;
  if (options.min_duration > 0) where['min-duration'] = Math.floor(options.min_duration * 60);
  if (options.max_duration > 0) where['max-duration'] = Math.floor(options.max_duration * 60);

  const sort =
    options.sort_by === '^release_time' ? 'oldest' : options.sort_by === 'release_time' ? 'newest' : undefined;
  if (sort === 'newest') where.until = nowSeconds;
  return {
    ...searchText(query, options.mode, options.exact),
    ...((Object.keys(where).length || options.hidden_channel_ids?.length) && {
      where: encodeSearchWhere(where, options.hidden_channel_ids),
    }),
    ...(sort && { sort }),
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
  const where: Where = { channel: params.channelId };
  if (!params.showMature) where.nsfw = 0;
  if (params.mediaType) where.media = params.mediaType;
  alternatives(where, 'not-tag', excludedTags());
  if (params.earliestReleaseTime) where.since = Math.floor(params.earliestReleaseTime);
  if (params.minDuration) where['min-duration'] = Math.floor(params.minDuration);
  if (params.maxDuration) where['max-duration'] = Math.floor(params.maxDuration);
  if (params.sortField === 'effective_amount') request.sort = params.sortAscending ? 'amount-asc' : 'amount-desc';
  if (params.sortField === 'release_time') {
    request.sort = params.sortAscending ? 'oldest' : 'newest';
    if (!params.sortAscending) where.until = nowSeconds;
  }
  return { ...request, where: encodeSearchWhere(where) };
}

export function hyperbeamClaimSearchRequest(
  options: Record<string, any>,
  nowSeconds = Math.floor(Date.now() / 1000)
): HyperbeamSearchRequest {
  const where: Where = {};
  alternatives(where, 'type', normalizedClaimTypes(options.claim_type || options.claimType));
  if (options.nsfw !== true) where.nsfw = 0;
  if (options.fee_amount === '<=0') where.fee = 0;
  alternatives(where, 'language', options.any_languages || options.language);
  alternatives(
    where,
    'channel',
    options.channel_ids || options.channelIds || options.channel_id || options['channel-id']
  );
  alternatives(where, 'not-channel', options.not_channel_ids);
  alternatives(where, 'claim-id', options.claim_ids);
  alternatives(where, 'tag', options.any_tags);
  alternatives(where, 'all-tag', options.all_tags);
  alternatives(where, 'not-tag', excludedTags(options));
  alternatives(where, 'media', options.stream_types || options.media_type);

  const sort = stringList(options.order_by)[0] === '^release_time' ? 'oldest' : 'newest';
  if (sort === 'newest') where.until = nowSeconds;
  applyRange(where, 'since', 'until', options.release_time);
  applyRange(where, 'since', 'until', options.timestamp);
  applyRange(where, 'min-duration', 'max-duration', options.duration);
  return { where: encodeSearchWhere(where, options.hidden_channel_ids), sort, limit: searchLimit(options.page_size) };
}

export function excludedTags(options: Record<string, any> = {}): Array<string> {
  const requested = [...stringList(options.any_tags), ...stringList(options.all_tags)];
  const hidden = Object.values(VISIBILITY_TAGS).filter((tag) => !requested.includes(tag));
  return [...new Set([...stringList(options.not_tags), ...hidden])];
}

function applyRange(where: Where, lower: string, upper: string, comparisons: string | Array<string>) {
  for (const value of stringList(comparisons)) {
    const match = value.match(/^(<=|>=|<|>|=)?\s*(\d+)$/);
    if (!match) throw new Error('Invalid search range');
    const [, op = '=', raw] = match;
    const seconds = Number(raw);
    if (!op.startsWith('<')) where[lower] = Math.max(Number(where[lower] ?? 0), seconds + (op === '>' ? 1 : 0));
    if (!op.startsWith('>')) where[upper] = Math.min(Number(where[upper] ?? Infinity), seconds - (op === '<' ? 1 : 0));
  }
}

function searchLimit(value: number) {
  return Math.max(1, Math.min(100, Math.floor(Number(value) || 20)));
}

function alternatives(where: Where, field: string, value: any) {
  const values = stringList(value);
  if (values.length) where[field] = values.length === 1 ? values[0] : values;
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
