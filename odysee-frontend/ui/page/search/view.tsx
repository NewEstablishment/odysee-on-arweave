import React, { useEffect } from 'react';
import Lbry from 'lbry';
import { parseURI } from 'util/lbryURI';
import ClaimList from 'component/claimList';
import Page from 'component/page';
import SearchOptions from 'component/searchOptions';
import { formatLbryUrlForWeb } from 'util/url';
import { useLocation, useNavigate } from 'react-router-dom';
import { SEARCH_OPTIONS, SEARCH_PAGE_SIZE } from 'constants/search';
import * as SETTINGS from 'constants/settings';
import { useAppSelector, useAppDispatch } from 'redux/hooks';
import { doSearch } from 'redux/actions/search';
import { selectSearchOptions } from 'redux/selectors/search';
import { selectMutedAndBlockedChannelIds } from 'redux/selectors/blocked';
import { selectClientSetting, selectLanguage, selectShowMatureContent } from 'redux/selectors/settings';
import { createNormalizedSearchKey } from 'util/search';

export default function SearchPage() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();

  const showMature = useAppSelector(selectShowMatureContent);
  const { search: routerSearch } = useLocation();
  const languageSetting = useAppSelector(selectLanguage);
  const searchInLanguage = useAppSelector((state) => selectClientSetting(state, SETTINGS.SEARCH_IN_LANGUAGE));
  const hideShorts = useAppSelector((state) => selectClientSetting(state, SETTINGS.HIDE_SHORTS));
  const baseSearchOptions = useAppSelector(selectSearchOptions);
  const blockedChannels = useAppSelector(selectMutedAndBlockedChannelIds);

  const urlParams = new URLSearchParams(routerSearch);
  let urlQuery = urlParams.get('q') || null;

  if (urlQuery) {
    urlQuery = urlQuery.replace(/^lbry:\/\//i, '').replace(/\//, ' ');
  }

  const searchOptions = {
    ...baseSearchOptions,
    isBackgroundSearch: false,
    nsfw: showMature,
    hidden_channel_ids: blockedChannels,
    [SEARCH_OPTIONS.EXCLUDE_SHORTS]: hideShorts,
    [SEARCH_OPTIONS.EXCLUDE_SHORTS_ASPECT_RATIO_LTE]: SETTINGS.SHORTS_ASPECT_RATIO_LTE,
    [SEARCH_OPTIONS.EXCLUDE_SHORTS_DURATION_LTE]: SETTINGS.SHORTS_DURATION_LTE,
    ...(searchInLanguage
      ? {
          language: languageSetting,
        }
      : {}),
  };

  const query = createNormalizedSearchKey(urlQuery, searchOptions);
  const result = useAppSelector((state) => state.search.resultsByQuery[query]);
  const isSearching = useAppSelector((state) => Boolean(state.search.loadingByQuery[query]));
  let claimId;

  // Navigate directly to a claim if a claim_id is pasted into the search bar
  if (!/\s/.test(urlQuery) && urlQuery?.length === 40) {
    try {
      const dummyUrlForClaimId = `x#${urlQuery}`;
      ({ claimId } = parseURI(dummyUrlForClaimId));
      Lbry.claim_search({
        claim_id: claimId,
      }).then((res) => {
        if (res.items && res.items.length) {
          const claim = res.items[0];
          const url = formatLbryUrlForWeb(claim.canonical_url);
          navigate(url);
        }
      });
    } catch (e) {}
  }

  const stringifiedSearchOptions = JSON.stringify(searchOptions);
  useEffect(() => {
    if (urlQuery && !claimId) dispatch(doSearch(urlQuery, JSON.parse(stringifiedSearchOptions)));
  }, [dispatch, urlQuery, claimId, stringifiedSearchOptions]);

  function loadMore() {
    if (!isSearching && !result?.error && result?.cursor) {
      dispatch(doSearch(urlQuery, searchOptions, result.cursor));
    }
  }

  return (
    <Page className="searchPage-wrapper">
      <section className="search">
        <ClaimList
          uris={result?.uris}
          noEmpty={Boolean(result?.error)}
          loading={isSearching}
          useLoadingSpinner
          onScrollBottom={loadMore}
          hasMore={Boolean(result?.cursor && !result.error)}
          page={result?.page}
          pageSize={SEARCH_PAGE_SIZE}
          header={<SearchOptions simple />}
        />
        {result?.error && (
          <div className="main--empty" role="alert">
            {result.error}
          </div>
        )}
        <div className="main--empty help">{__('These search results are provided by Odysee.')}</div>
      </section>
    </Page>
  );
}
