import * as ACTIONS from 'constants/action_types';
import { handleActions } from 'util/redux-utils';
import { SEARCH_OPTIONS, SEARCH_PAGE_SIZE } from 'constants/search';
import { SEARCH_DEFAULT_TYPES } from 'config';
import { LocalStorage, LS } from 'util/storage';

const defaultSearchTypes = (SEARCH_DEFAULT_TYPES && SEARCH_DEFAULT_TYPES.split(',')) || [];

const baseSearchOptions = {
  [SEARCH_OPTIONS.RESULT_COUNT]: SEARCH_PAGE_SIZE,
  [SEARCH_OPTIONS.CLAIM_TYPE]: SEARCH_OPTIONS.INCLUDE_FILES_AND_CHANNELS,
  [SEARCH_OPTIONS.MEDIA_AUDIO]: defaultSearchTypes.includes(SEARCH_OPTIONS.MEDIA_AUDIO),
  [SEARCH_OPTIONS.MEDIA_VIDEO]: defaultSearchTypes.includes(SEARCH_OPTIONS.MEDIA_VIDEO),
  [SEARCH_OPTIONS.MEDIA_TEXT]: defaultSearchTypes.includes(SEARCH_OPTIONS.MEDIA_TEXT),
  [SEARCH_OPTIONS.MEDIA_IMAGE]: defaultSearchTypes.includes(SEARCH_OPTIONS.MEDIA_IMAGE),
  [SEARCH_OPTIONS.MEDIA_APPLICATION]: defaultSearchTypes.includes(SEARCH_OPTIONS.MEDIA_APPLICATION),
};

function getStoredSearchOptions() {
  const storedOptions = LocalStorage.getItem(LS.SEARCH_OPTIONS);

  if (!storedOptions) {
    return {};
  }

  try {
    const parsedOptions = JSON.parse(storedOptions);
    return parsedOptions && typeof parsedOptions === 'object' ? parsedOptions : {};
  } catch (e) {
    return {};
  }
}

const defaultState = {
  options: { ...baseSearchOptions, ...getStoredSearchOptions() },
  resultsByQuery: {},
  loadingByQuery: {},
  results: [],
  mentionQuery: '',
  personalRecommendations: {
    gid: '',
    uris: [],
    fetched: false,
  },
};
export default handleActions(
  {
    [ACTIONS.SEARCH_START]: (state: SearchState, action: any): SearchState => {
      const { query, previous } = action.data;
      return {
        ...state,
        loadingByQuery: { ...state.loadingByQuery, [query]: true },
        resultsByQuery: { ...state.resultsByQuery, [query]: previous },
      };
    },
    [ACTIONS.SEARCH_SUCCESS]: (state: SearchState, action: SearchSuccess): SearchState => {
      const { query, uris, page, now, cursor, loading, poweredBy: recsys, uuid } = action.data;
      const { [query]: _completed, ...remaining } = state.loadingByQuery;
      return {
        ...state,
        loadingByQuery: loading ? state.loadingByQuery : remaining,
        resultsByQuery: { ...state.resultsByQuery, [query]: { uris, page, now, cursor, recsys, uuid } },
      };
    },
    [ACTIONS.SEARCH_FAIL]: (state: SearchState, action: any): SearchState => {
      const { query, previous, message } = action.data;
      const { [query]: _failed, ...remaining } = state.loadingByQuery;
      return {
        ...state,
        loadingByQuery: remaining,
        resultsByQuery: { ...state.resultsByQuery, [query]: { ...previous, error: message } },
      };
    },
    [ACTIONS.UPDATE_SEARCH_OPTIONS]: (state: SearchState, action: UpdateSearchOptions): SearchState => {
      const { options: oldOptions } = state;
      const newOptions = action.data;
      const options = { ...oldOptions, ...newOptions };
      return { ...state, options };
    },
    [ACTIONS.SET_MENTION_SEARCH_RESULTS]: (state: SearchState, action: SearchSuccess): SearchState => ({
      ...state,
      results: action.data.uris,
      mentionQuery: action.data.query,
    }),
    [ACTIONS.FYP_FETCH_SUCCESS]: (state: SearchState, action: any): SearchState => {
      return {
        ...state,
        personalRecommendations: {
          gid: action.data.gid,
          uris: action.data.uris,
          fetched: true,
        },
      };
    },
    [ACTIONS.FYP_FETCH_FAILED]: (state: SearchState, action: any): SearchState => ({
      ...state,
      personalRecommendations: {
        ...defaultState.personalRecommendations,
        fetched: true,
      },
    }),
    [ACTIONS.FYP_HIDE_URI]: (state: SearchState, action: any): SearchState => {
      const { uri } = action.data;
      const uris = state.personalRecommendations.uris.slice();
      const index = uris.findIndex((x) => x === uri);

      if (index !== -1) {
        uris.splice(index, 1);
        return {
          ...state,
          personalRecommendations: {
            ...state.personalRecommendations,
            gid: state.personalRecommendations.gid,
            uris,
          },
        };
      }

      return state;
    },
  },
  defaultState
);
