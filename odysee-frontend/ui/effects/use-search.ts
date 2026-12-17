import React from 'react';
import { fetchSearchIds } from 'util/hyperbeam';
import { SEARCH_FILTERS, hyperbeamSearchRequest } from 'util/hyperbeamSearch';
import { SEARCH_OPTIONS } from 'constants/search';
import { searchErrorMessage } from 'util/search';
import { hyperbeamImmutableUri } from 'util/hyperbeam-route';
import { isURIValid } from 'util/lbryURI';
import useThrottle from './use-throttle';
export default function useSearch(
  query: string,
  showMature: boolean,
  size: number = 5,
  additionalOptions: any = {},
  throttleMs: number = 500
) {
  const [results, setResults] = React.useState<Array<string> | null>();
  const [loading, setLoading] = React.useState<boolean>();
  const [error, setError] = React.useState<string>();
  const { claimType, language } = additionalOptions;
  const throttledQuery = useThrottle(query ? query.trim() : '', throttleMs);
  React.useEffect(() => {
    // Search cannot select channels, so channel pickers keep their other sources.
    const channelsOnly = claimType === SEARCH_OPTIONS.INCLUDE_CHANNELS && !SEARCH_FILTERS.claimType;
    setError(undefined);
    setResults(null);
    setLoading(Boolean(throttledQuery) && !channelsOnly);
    if (!throttledQuery || channelsOnly) return;

    let isSubscribed = true;
    fetchSearchIds(
      hyperbeamSearchRequest(throttledQuery, { size, mode: 'prefix', claimType, language, nsfw: showMature })
    )
      .then(({ ids }) => {
        if (isSubscribed) {
          setResults(
            ids
              .map((id) => hyperbeamImmutableUri(id))
              .filter(Boolean)
              .filter((uri) => isURIValid(uri))
          );
        }
      })
      .catch((error) => {
        if (isSubscribed) setError(searchErrorMessage(error));
      })
      .finally(() => {
        if (isSubscribed) setLoading(false);
      });
    return () => {
      isSubscribed = false;
    };
  }, [throttledQuery, size, claimType, language, showMature]);
  return { results, loading, error };
}
