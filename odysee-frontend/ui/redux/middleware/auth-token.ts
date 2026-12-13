import * as ACTIONS from 'constants/action_types';
import { X_LBRY_AUTH_TOKEN } from 'constants/token';
import Lbry from 'lbry';
import { Lbryio } from 'lbryinc';
import { getAuthToken } from 'util/saved-passwords';
type Store = {
  dispatch: Dispatch;
  getState: GetState;
};
export const populateAuthTokenHeader = (store: Store) => {
  return (next: any) => (action: any) => {
    const { dispatch, getState } = store;

    switch (action.type) {
      case ACTIONS.USER_FETCH_SUCCESS:
      case ACTIONS.AUTHENTICATION_SUCCESS:
        if (action.data.user?.has_verified_email === true) {
          const actionToken = action.data.accessToken;
          const cookieToken = actionToken || getAuthToken();
          if (cookieToken) Lbry.setApiHeader(X_LBRY_AUTH_TOKEN, cookieToken);

          Lbryio.getAuthToken()
            .then((token) => token || cookieToken || getAuthToken())
            .then((authToken) => {
              if (authToken) Lbry.setApiHeader(X_LBRY_AUTH_TOKEN, authToken);
              dispatch({
                type: ACTIONS.USER_LOGGED_IN_BROADCAST,
              });
            })
            .catch(() => {
              dispatch({
                type: ACTIONS.USER_LOGGED_IN_BROADCAST,
              });
            });
        }

        break;

      case ACTIONS.USER_LOGGED_IN_BROADCAST:
        const xAuth = (Lbry.getApiRequestHeaders() || {})[X_LBRY_AUTH_TOKEN] || '';
        const state = getState();

        if (!xAuth && !state.user.authenticationIsPending) {
          window.location.reload();
        }

        break;

      default:
        break;
      // skip
    }

    return next(action);
  };
};
