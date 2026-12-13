import { isNameValid, isURIValid, normalizeURI, parseURI } from 'util/lbryURI';
import { URL as SITE_URL, URL_LOCAL, URL_DEV } from 'config';
import * as CS from 'constants/claim_search';
import { SEARCH_OPTIONS } from 'constants/search';
import * as SETTINGS from 'constants/settings';
import { getRecommendationSearchQuery } from 'util/relatedSearch';
import { SearchLimitError } from 'util/hyperbeamSearch';

const addLbryIfNot = (term: string) => {
  return term.startsWith('lbry://') ? term : `lbry://${term}`;
};

// Exclude recommendation telemetry from the key. Every search option
// participates so a cursor cannot carry over to another selection.
export function createNormalizedSearchKey(query: string, options: SearchOptions) {
  const { gid, uuid, ...selection } = options;
  return JSON.stringify([query, selection]);
}

export function searchErrorMessage(error: { status?: number }) {
  if (error instanceof SearchLimitError) return error.message;
  return error?.status ? __('Search failed (%status%)', { status: error.status }) : __('Search failed');
}

/**
 * getUriForSearchTerm
 * @param term
 * @returns {string[]|*[]|(string|string)[]}
 */
export function getUriForSearchTerm(term: string) {
  const WEB_DEV_PREFIX = `${URL_DEV}/`;
  const WEB_LOCAL_PREFIX = `${URL_LOCAL}/`;
  const WEB_PROD_PREFIX = `${SITE_URL}/`;
  const ODYSEE_PREFIX = `https://odysee.com/`;
  const includesLbryTvProd = term.includes(WEB_PROD_PREFIX);
  const includesOdysee = term.includes(ODYSEE_PREFIX);
  const includesLbryTvLocal = term.includes(WEB_LOCAL_PREFIX);
  const includesLbryTvDev = term.includes(WEB_DEV_PREFIX);
  const wasCopiedFromWeb = includesLbryTvDev || includesLbryTvLocal || includesLbryTvProd || includesOdysee;
  const isLbryUrl = term.startsWith('lbry://') && term !== 'lbry://';
  const error = '';

  if (wasCopiedFromWeb) {
    let prefix = WEB_PROD_PREFIX;
    if (includesLbryTvLocal) prefix = WEB_LOCAL_PREFIX;
    if (includesLbryTvDev) prefix = WEB_DEV_PREFIX;
    if (includesOdysee) prefix = ODYSEE_PREFIX;
    let query = (term && term.slice(prefix.length).replace(/:/g, '#')) || '';

    try {
      const lbryUrl = `lbry://${query}`;
      parseURI(lbryUrl);
      return [lbryUrl, null];
    } catch (e) {
      return [query, 'error'];
    }
  }

  if (!isLbryUrl) {
    if (term.startsWith('@')) {
      if (isNameValid(term.slice(1))) {
        return [term, null];
      } else {
        return [term, error];
      }
    }

    return [addLbryIfNot(term), null];
  } else {
    try {
      const isValid = isURIValid(term);

      if (isValid) {
        let uri;

        try {
          uri = normalizeURI(term);
        } catch (e) {
          return [term, null];
        }

        return [uri, null];
      } else {
        return [term, null];
      }
    } catch (e) {
      return [term, 'error'];
    }
  }
}

export function getRecommendationSearchOptions(
  matureEnabled: boolean,
  notChannelIds: Array<string>,
  claimId: string,
  language: string | null | undefined
) {
  const options = {
    size: 20,
    nsfw: matureEnabled,
    mode: 'any',
    not_channel_ids: notChannelIds,
    isBackgroundSearch: true,
  };

  options[SEARCH_OPTIONS.CLAIM_TYPE] = SEARCH_OPTIONS.INCLUDE_FILES;
  options[SEARCH_OPTIONS.MEDIA_VIDEO] = true;
  options[SEARCH_OPTIONS.PRICE_FILTER_FREE] = true;

  options[SEARCH_OPTIONS.RELATED_TO] = claimId;

  if (language) {
    options[SEARCH_OPTIONS.LANGUAGE] = language;
  }

  return options;
}

export function getShortsRecommendationSearchOptions(
  matureEnabled: boolean,
  notChannelIds: Array<string>,
  claimId: string,
  language: string | null | undefined,
  forChannel: boolean | null | undefined
) {
  const options = {
    size: 50,
    nsfw: matureEnabled,
    mode: 'any',
    not_channel_ids: notChannelIds,
    isBackgroundSearch: false,
  };
  options[SEARCH_OPTIONS.CLAIM_TYPE] = 'stream';
  options[SEARCH_OPTIONS.MEDIA_VIDEO] = true;
  options[SEARCH_OPTIONS.PRICE_FILTER_FREE] = true;
  options[SEARCH_OPTIONS.MAX_DURATION] = 3;
  options[SEARCH_OPTIONS.MAX_ASPECT_RATIO] = SETTINGS.SHORTS_ASPECT_RATIO_LTE;
  options[SEARCH_OPTIONS.DEBOOST_SAME_CREATOR] = 0.1;

  if (forChannel) {
    options[SEARCH_OPTIONS.CHANNEL_IDS] = [claimId];
  } else {
    options[SEARCH_OPTIONS.RELATED_TO] = claimId;
  }

  if (language) {
    options[SEARCH_OPTIONS.LANGUAGE] = language;
  }

  return options;
}
export function getRecommendationSearchKey(title: string, options: {}, tags?: Array<string> | null) {
  const query = getRecommendationSearchQuery(title, tags);
  return createNormalizedSearchKey(query, options);
}
export function tagSearchCsOptionsHook(options: Record<string, any>): Record<string, any> {
  if (options.any_tags && options.any_tags.length > 0) {
    // -- When doing a specific tag search, these restrictions should be lifted to make sense.
    delete options.limit_claims_per_channel;

    if (JSON.stringify(options.order_by) !== JSON.stringify(CS.ORDER_BY_TOP_VALUE)) {
      delete options.release_time;
    }
  }

  return options;
}
