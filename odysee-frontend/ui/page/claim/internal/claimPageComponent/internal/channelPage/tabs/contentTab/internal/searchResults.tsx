import React from 'react';
import ClaimList from 'component/claimList';
import { DEBOUNCE_WAIT_DURATION_MS, SEARCH_OPTIONS } from 'constants/search';
import * as CS from 'constants/claim_search';
import { fetchSearchIds } from 'util/hyperbeam';
import { hyperbeamImmutableUri } from 'util/hyperbeam-route';
import { earliestReleaseTime, hyperbeamChannelSearchRequest, type HyperbeamSearchRequest } from 'util/hyperbeamSearch';
import { searchErrorMessage } from 'util/search';
import { normalizeURI } from 'util/lbryURI';
type Props = {
  searchQuery: string;
  claimId: string | null | undefined;
  showMature: boolean | null | undefined;
  tileLayout: boolean;
  orderBy?: string | null | undefined;
  sortByParam?: string | null | undefined;
  hideShorts?: boolean;
  minDuration?: number | null | undefined;
  maxDuration?: number | null | undefined;
  maxAspectRatio?: number;
  contentType?: string | null | undefined;
  freshness?: string | null | undefined;
  durationParam?: string | null | undefined;
  customMinMinutes?: number | null | undefined;
  customMaxMinutes?: number | null | undefined;
  onResults?: (results: Array<string> | null | undefined) => void;
  doResolveUris: (arg0: Array<string>, arg1?: boolean) => any;
};
export function SearchResults(props: Props) {
  const {
    searchQuery,
    claimId,
    showMature,
    tileLayout,
    orderBy,
    hideShorts,
    minDuration,
    onResults,
    doResolveUris,
    maxDuration,
    maxAspectRatio,
    contentType,
    freshness,
    sortByParam,
    durationParam,
    customMinMinutes,
    customMaxMinutes,
  } = props;
  const SEARCH_PAGE_SIZE = 24;
  const [continuation, setContinuation] = React.useState<{
    request: HyperbeamSearchRequest;
    page: number;
    cursor: string;
  }>();
  const [nextCursor, setNextCursor] = React.useState<string>();
  const [error, setError] = React.useState<string>();
  const [searchResults, setSearchResults] = React.useState(undefined);
  const [isSearchingState, setIsSearchingState] = React.useState(false);
  const mediaType = React.useMemo(() => {
    if (!contentType || contentType === CS.CONTENT_ALL) return null;
    const typeMap = {
      [CS.FILE_VIDEO]: SEARCH_OPTIONS.MEDIA_VIDEO,
      [CS.FILE_AUDIO]: SEARCH_OPTIONS.MEDIA_AUDIO,
      [CS.FILE_IMAGE]: SEARCH_OPTIONS.MEDIA_IMAGE,
      [CS.FILE_DOCUMENT]: SEARCH_OPTIONS.MEDIA_TEXT,
      [CS.FILE_BINARY]: SEARCH_OPTIONS.MEDIA_APPLICATION,
      [CS.FILE_MODEL]: SEARCH_OPTIONS.MEDIA_APPLICATION,
    };
    return typeMap[contentType] || null;
  }, [contentType]);
  const timeFilter = React.useMemo(() => {
    if (!freshness || freshness === CS.FRESH_ALL) return null;
    const freshnessMap = {
      [CS.FRESH_DAY]: SEARCH_OPTIONS.TIME_FILTER_TODAY,
      [CS.FRESH_WEEK]: SEARCH_OPTIONS.TIME_FILTER_THIS_WEEK,
      [CS.FRESH_MONTH]: SEARCH_OPTIONS.TIME_FILTER_THIS_MONTH,
      [CS.FRESH_YEAR]: SEARCH_OPTIONS.TIME_FILTER_THIS_YEAR,
    };
    return freshnessMap[freshness];
  }, [freshness]);
  // Map duration filter to the search service min_duration/max_duration (in seconds)
  const SHORT_DURATION_SECONDS = 240; // 4 minutes

  const LONG_DURATION_SECONDS = 1200; // 20 minutes

  const durationMinParam = React.useMemo(() => {
    if (!durationParam || durationParam === CS.DURATION.ALL) return null;
    if (durationParam === CS.DURATION.SHORT) return null;
    if (durationParam === CS.DURATION.LONG) return LONG_DURATION_SECONDS;
    if (durationParam === CS.DURATION.CUSTOM && customMinMinutes) return customMinMinutes * 60;
    return null;
  }, [durationParam, customMinMinutes]);
  const durationMaxParam = React.useMemo(() => {
    if (!durationParam || durationParam === CS.DURATION.ALL) return null;
    if (durationParam === CS.DURATION.SHORT) return SHORT_DURATION_SECONDS;
    if (durationParam === CS.DURATION.LONG) return null;
    if (durationParam === CS.DURATION.CUSTOM && customMaxMinutes) return customMaxMinutes * 60;
    return null;
  }, [durationParam, customMaxMinutes]);
  const isOldestFirst = sortByParam === CS.SORT_BY.OLDEST.key;
  const sortField =
    !orderBy || orderBy === CS.ORDER_BY_NEW ? 'release_time' : orderBy === CS.ORDER_BY_TOP ? 'effective_amount' : null;
  // Combine prop-based duration (e.g. shorts) with filter-based duration using intersection
  const effectiveMinDuration =
    durationMinParam != null && minDuration != null
      ? Math.max(durationMinParam, minDuration)
      : durationMinParam != null
        ? durationMinParam
        : minDuration != null
          ? minDuration
          : null;
  const effectiveMaxDuration =
    durationMaxParam != null && maxDuration != null
      ? Math.min(durationMaxParam, maxDuration)
      : durationMaxParam != null
        ? durationMaxParam
        : maxDuration != null
          ? maxDuration
          : null;
  const request = React.useMemo(() => {
    if (searchQuery.trim().length < 3 || !claimId) return null;
    const now = Math.floor(Date.now() / 1000);
    return hyperbeamChannelSearchRequest(
      searchQuery,
      {
        channelId: claimId,
        showMature,
        mediaType,
        earliestReleaseTime: earliestReleaseTime(timeFilter, now),
        minDuration: effectiveMinDuration,
        maxDuration: effectiveMaxDuration,
        sortField,
        sortAscending: isOldestFirst,
        limit: SEARCH_PAGE_SIZE,
      },
      now
    );
  }, [
    searchQuery,
    claimId,
    showMature,
    mediaType,
    timeFilter,
    effectiveMinDuration,
    effectiveMaxDuration,
    sortField,
    isOldestFirst,
    maxAspectRatio,
    hideShorts,
  ]);
  const previous = continuation?.request === request ? continuation : null;
  const page = previous?.page ?? 1;

  React.useEffect(() => {
    if (onResults) onResults(searchResults);
  }, [searchResults, onResults]);
  React.useEffect(() => {
    setError(undefined);
    setNextCursor(undefined);
    if (!previous) setSearchResults(null);
    setIsSearchingState(Boolean(request));
    if (!request) return;

    let canceled = false;
    const timer = setTimeout(() => {
      fetchSearchIds(previous ? { ...request, cursor: previous.cursor } : request)
        .then(({ ids, cursor }) => {
          if (canceled) return;

          const urls = ids.map((id) => hyperbeamImmutableUri(id)).filter(Boolean);
          // Batch-resolve the urls before calling 'setSearchResults', as the
          // latter will immediately cause the tiles to resolve, ending up
          // calling doResolveUri one by one before the batched one.
          return Promise.resolve(doResolveUris(urls, true)).then((resolveResponse) => {
            if (canceled) return;

            const resolvedUrls = resolveResponse
              ? urls.filter((url) => {
                  let normalizedUrl = url;

                  try {
                    normalizedUrl = normalizeURI(url);
                  } catch {}

                  const resolveResult = resolveResponse[normalizedUrl] || resolveResponse[url];

                  if (!resolveResult) return true;
                  if ('error' in resolveResult) return false;
                  const stream = resolveResult.stream;
                  return !stream || stream.signing_channel?.claim_id === claimId;
                })
              : urls;

            setSearchResults((prev) =>
              page === 1 ? resolvedUrls : Array.from(new Set((prev || []).concat(resolvedUrls)))
            );
            setNextCursor(cursor);
          });
        })
        .catch((error) => {
          if (!canceled) setError(searchErrorMessage(error));
        })
        .finally(() => {
          if (!canceled) setIsSearchingState(false);
        });
    }, DEBOUNCE_WAIT_DURATION_MS);
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
  }, [request, previous, page, doResolveUris]);

  if (!searchResults && !error) return null;

  return (
    <>
      <ClaimList
        uris={searchResults}
        loading={isSearchingState}
        noEmpty={Boolean(error)}
        hasMore={Boolean(nextCursor)}
        onScrollBottom={() => {
          if (nextCursor && !isSearchingState) setContinuation({ request, cursor: nextCursor, page: page + 1 });
        }}
        page={page}
        pageSize={SEARCH_PAGE_SIZE}
        tileLayout={tileLayout}
        useLoadingSpinner={isSearchingState}
      />
      {error && (
        <div className="main--empty" role="alert">
          {error}
        </div>
      )}
    </>
  );
}
