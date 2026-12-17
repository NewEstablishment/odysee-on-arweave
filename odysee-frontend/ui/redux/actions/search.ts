import * as ACTIONS from 'constants/action_types';
import * as MODALS from 'constants/modal_types';
import * as SETTINGS from 'constants/settings';
import { doOpenModal } from 'redux/actions/app';
import { doToast } from 'redux/actions/notifications';
import { selectClientSetting, selectLanguage, selectShowMatureContent } from 'redux/selectors/settings';
import { selectClaimForUri, selectClaimIdForUri } from 'redux/selectors/claims';
import { doClaimSearch, doResolveUri } from 'redux/actions/claims';
import { buildURI, isURIValid } from 'util/lbryURI';
import { selectPersonalRecommendations, selectSearchOptions } from 'redux/selectors/search';
import { selectMutedAndBlockedChannelIds } from 'redux/selectors/blocked';
import { selectUser } from 'redux/selectors/user';
import {
  createNormalizedSearchKey,
  getRecommendationSearchOptions,
  getShortsRecommendationSearchOptions,
  searchErrorMessage,
} from 'util/search';
import { getRecommendationSearchQuery } from 'util/relatedSearch';
import { isClaimNsfw } from 'util/claim';
import { fetchSearchIds } from 'util/hyperbeam';
import { hyperbeamImmutableUri } from 'util/hyperbeam-route';
import { hyperbeamSearchRequest } from 'util/hyperbeamSearch';
import { RECSYS_FYP_ENDPOINT } from 'config';
import { X_LBRY_AUTH_TOKEN } from 'constants/token';
import { getAuthToken } from 'util/saved-passwords';
import { LocalStorage, LS } from 'util/storage';
// ****************************************************************************
// FYP
// ****************************************************************************
// TODO: This should be part of `extras/recsys/recsys`, but due to the circular
// dependency problem with `extras`, I'm temporarily placing it. The recsys
// object should be moved into `ui`, but that change will require more testing.
assert(RECSYS_FYP_ENDPOINT, 'RECSYS_FYP_ENDPOINT not defined!');
const recsysFyp = {
  fetchPersonalRecommendations: (userId: string) => {
    return fetch(`${RECSYS_FYP_ENDPOINT}/${userId}/fyp`, {
      headers: {
        [X_LBRY_AUTH_TOKEN]: getAuthToken(),
      },
    })
      .then((response) => response.json())
      .then((result) => result)
      .catch((error) => {
        console.log('FYP: fetch', {
          error,
          userId,
        }); // eslint-disable-line no-console

        return {};
      });
  },
  markPersonalRecommendations: (userId: string, gid: string) => {
    return fetch(`${RECSYS_FYP_ENDPOINT}/${userId}/fyp/${gid}/mark`, {
      method: 'POST',
      headers: {
        [X_LBRY_AUTH_TOKEN]: getAuthToken(),
      },
    }).catch((error) => {
      console.log('FYP: mark', {
        error,
        userId,
        gid,
      }); // eslint-disable-line no-console

      return {};
    });
  },
  ignoreRecommendation: (userId: string, gid: string, claimId: string, ignoreChannel: boolean) => {
    let endpoint = `${RECSYS_FYP_ENDPOINT}/${userId}/fyp/${gid}/c/${claimId}/ignore`;

    if (ignoreChannel) {
      endpoint += '?entire_channel=1';
    }

    return fetch(endpoint, {
      method: 'POST',
      headers: {
        [X_LBRY_AUTH_TOKEN]: getAuthToken(),
      },
    })
      .then((result) => result)
      .catch((error) => {
        console.log('FYP: ignore', {
          error,
          userId,
          gid,
          claimId,
        }); // eslint-disable-line no-console

        return {};
      });
  },
};
// ****************************************************************************
// ****************************************************************************
type SearchOptions = {
  [key: string]: any;
  size?: number;
  related_to?: string;
  nsfw?: boolean;
  isBackgroundSearch?: boolean;
  language?: string;
  gid?: string;
  // for fyp only
  uuid?: string; // for fyp only
};
/**
 * Processes a search-service-formatted result to an array of uris.
 * @param results
 */
const processSearchResults = (results: Array<any>) => {
  const uris = [];
  results.forEach((item) => {
    if (item) {
      const { name, claimId } = item;
      const urlObj: LbryUrlObj = {};

      if (name.startsWith('@')) {
        urlObj.channelName = name;
        urlObj.channelClaimId = claimId;
      } else {
        urlObj.streamName = name;
        urlObj.streamClaimId = claimId;
      }

      const url = buildURI(urlObj, true);

      if (isURIValid(url)) {
        uris.push(url);
      }
    }
  });
  return uris;
};

const uniqueUris = (uris: Array<string>) => Array.from(new Set(uris.filter(Boolean)));

export const doSearch =
  (rawQuery: string, searchOptions: SearchOptions, cursor?: string) => (dispatch: Dispatch, getState: GetState) => {
    const query = createNormalizedSearchKey(rawQuery, searchOptions);
    const { loadingByQuery, resultsByQuery } = getState().search;
    const previous = cursor ? resultsByQuery[query] : undefined;
    if (loadingByQuery[query] || (cursor && cursor !== previous?.cursor)) return;

    const text = rawQuery
      .replace(/^lbry:\/\//i, '')
      .replace(/\//, ' ')
      .trim();
    if (!text) return;

    const now = previous?.now ?? Math.floor(Date.now() / 1000);
    dispatch({ type: ACTIONS.SEARCH_START, data: { query, previous } });

    Promise.resolve()
      .then(() => {
        const request = hyperbeamSearchRequest(text, searchOptions, now);
        return fetchSearchIds(cursor ? { ...request, cursor } : request);
      })
      .then(async ({ ids, cursor: nextCursor }) => {
        const candidates = uniqueUris(ids.map((id) => hyperbeamImmutableUri(id)));
        const publish = (uris: Array<string>, loading: boolean) =>
          dispatch({
            type: ACTIONS.SEARCH_SUCCESS,
            data: {
              query,
              uris: previous ? uniqueUris(previous.uris.concat(uris)) : uris,
              page: (previous?.page || 0) + 1,
              cursor: nextCursor,
              now,
              loading,
              poweredBy: 'HyperBEAM',
              uuid: '',
            },
          });

        // Keep the ranked slots while each claim resolves independently. Finish
        // this page before using its cursor, even if some claims cannot be resolved.
        // Every version of an upload is a hit: show its reference once, at its best
        // rank, not among the results related to it, and only if its head still
        // matches the mature filter. Untitled data, such as the page's own
        // assets, shows by its ID but is not listed.
        const claimIds = new Map<string, string>();
        const shown = new Set([
          searchOptions.related_to,
          ...(previous?.uris || []).map((uri) => selectClaimIdForUri(getState(), uri)),
        ]);
        const first = (uri: string) => {
          const claimId = claimIds.get(uri);
          return !claimId || (!shown.has(claimId) && candidates.find((hit) => claimIds.get(hit) === claimId) === uri);
        };
        let remaining = candidates;
        publish(remaining, true);
        await Promise.all(
          candidates.map(async (uri) => {
            const resolved = await dispatch(doResolveUri(uri, false, true));
            const claim = selectClaimForUri(getState(), uri);
            const error =
              Boolean(resolved?.[uri]?.error) ||
              Boolean(claim?.hyperbeam?.untitled) ||
              (searchOptions.nsfw === false && claim && isClaimNsfw(claim));
            const claimId = !error && selectClaimIdForUri(getState(), uri);
            if (!error && !claimId) return;
            if (claimId) claimIds.set(uri, claimId);
            const next = remaining.filter((other) => other !== uri || !error).filter(first);
            if (next.length === remaining.length) return;
            remaining = next;
            publish(remaining, true);
          })
        );
        publish(remaining, false);
      })
      .catch((error) => {
        const message = searchErrorMessage(error);
        dispatch({ type: ACTIONS.SEARCH_FAIL, data: { query, previous, message } });
        if (searchOptions.mode === 'any') dispatch(doToast({ isError: true, message }));
      });
  };

export const doUpdateSearchOptions = (newOptions: SearchOptions) => (dispatch: Dispatch, getState: GetState) => {
  const updatedOptions = { ...selectSearchOptions(getState()), ...newOptions };
  LocalStorage.setItem(LS.SEARCH_OPTIONS, JSON.stringify(updatedOptions));
  dispatch({ type: ACTIONS.UPDATE_SEARCH_OPTIONS, data: newOptions });
};
export const doSetMentionSearchResults = (query: string, uris: Array<string>) => (dispatch: Dispatch) => {
  dispatch({
    type: ACTIONS.SET_MENTION_SEARCH_RESULTS,
    data: {
      query,
      uris,
    },
  });
};
export const doFetchShortsRecommendedContent =
  (uri: string, fyp: FypParam | null | undefined = null, forChannel: boolean | null | undefined = false) =>
  (dispatch: Dispatch, getState: GetState) => {
    const state = getState();
    const claim = selectClaimForUri(state, uri);
    const matureEnabled = selectShowMatureContent(state);
    const languageSetting = selectLanguage(state);
    const searchInLanguage = selectClientSetting(state, SETTINGS.SEARCH_IN_LANGUAGE);
    const language = searchInLanguage ? languageSetting : null;

    if (claim && claim.value && claim.claim_id) {
      let idToUse;

      if (forChannel) {
        const channelClaim = claim.signing_channel;
        idToUse = channelClaim?.claim_id;

        if (!idToUse) {
          console.error('No channel ID found for channel shorts mode');
          return;
        }
      } else {
        idToUse = claim.claim_id;
      }

      const options: SearchOptions = getShortsRecommendationSearchOptions(
        matureEnabled,
        selectMutedAndBlockedChannelIds(state),
        idToUse,
        language,
        forChannel
      );

      if (fyp) {
        options['gid'] = fyp.gid;
        options['uuid'] = fyp.uuid;
      }

      const { title } = claim.value;

      if (title && options) {
        dispatch(doSearch(getRecommendationSearchQuery(title), options));
      }
    }
  };
export const doFetchRecommendedContent =
  (uri: string, fyp: FypParam | null | undefined = null) =>
  (dispatch: Dispatch, getState: GetState) => {
    const state = getState();
    const claim = selectClaimForUri(state, uri);
    const matureEnabled = selectShowMatureContent(state);
    const languageSetting = selectLanguage(state);
    const searchInLanguage = selectClientSetting(state, SETTINGS.SEARCH_IN_LANGUAGE);
    const language = searchInLanguage ? languageSetting : null;

    // An untitled message shows by its ID, which relates it to nothing.
    if (claim && claim.value && claim.claim_id && !claim.hyperbeam?.untitled) {
      const options: SearchOptions = getRecommendationSearchOptions(
        matureEnabled,
        selectMutedAndBlockedChannelIds(state),
        claim.claim_id,
        language
      );

      if (fyp) {
        options['gid'] = fyp.gid;
        options['uuid'] = fyp.uuid;
      }

      const { title, tags } = claim.value;
      const searchQuery = getRecommendationSearchQuery(title, tags);

      if (searchQuery && options) {
        dispatch(doSearch(searchQuery, options));
      }
    }
  };
export const doFetchPersonalRecommendations = () => (dispatch: Dispatch, getState: GetState) => {
  const state = getState();
  const user = selectUser(state);

  if (!user || !user.id) {
    dispatch({
      type: ACTIONS.FYP_FETCH_FAILED,
    });
    return;
  }

  recsysFyp
    .fetchPersonalRecommendations(user.id)
    .then((data) => {
      const { gid, recs } = data;

      if (gid && recs) {
        const uris = processSearchResults(recs);
        dispatch(
          doClaimSearch({
            claim_ids: recs.map((r) => r.claimId),
            page: 1,
            page_size: 50,
            no_totals: true,
          })
        ).finally(() => {
          dispatch({
            type: ACTIONS.FYP_FETCH_SUCCESS,
            data: {
              gid,
              uris,
            },
          });
        });
      } else {
        dispatch({
          type: ACTIONS.FYP_FETCH_FAILED,
        });
      }
    })
    .catch(() => {
      dispatch({
        type: ACTIONS.FYP_FETCH_FAILED,
      });
    });
};
export const doRemovePersonalRecommendation = (uri: string) => (dispatch: Dispatch, getState: GetState) => {
  const state = getState();
  const user = selectUser(state);
  const personalRecommendations = selectPersonalRecommendations(state);
  const claimId = selectClaimIdForUri(state, uri);

  if (!user || !user.id || !personalRecommendations.gid || !claimId) {
    return;
  }

  dispatch(
    doOpenModal(MODALS.HIDE_RECOMMENDATION, {
      uri,
      onConfirm: (hideChannel) => {
        recsysFyp
          .ignoreRecommendation(user.id, personalRecommendations.gid, claimId, hideChannel)
          .then((res) => {
            dispatch({
              type: ACTIONS.FYP_HIDE_URI,
              data: {
                uri,
              },
            });
            dispatch(
              doToast({
                message: __('Recommendation removed.'),
                subMessage: __('Thanks for the feedback!'),
              })
            );
          })
          .catch((err) => {
            assert(false, 'recsys "ignore" failed', err);
          });
      },
    })
  );
};
export { recsysFyp };
