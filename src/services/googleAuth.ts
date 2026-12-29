/** Google Identity Services popup token model; access tokens remain in memory. */
import { PopupAuthorization, type TokenResponse } from './popupAuthorization.ts';

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;
const SCOPES = [
  'https://www.googleapis.com/auth/contacts',
  'https://www.googleapis.com/auth/tasks',
];

interface GoogleOAuth {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    include_granted_scopes: boolean;
    callback: (response: TokenResponse) => void;
    error_callback: () => void;
  }): { requestAccessToken(config: { prompt: 'select_account' }): void };
  hasGrantedAllScopes(response: TokenResponse, firstScope: string, ...rest: string[]): boolean;
}

function provider(): GoogleOAuth {
  const oauth = (window as Window & { google?: { accounts?: { oauth2?: GoogleOAuth } } }).google?.accounts?.oauth2;
  if (!oauth || !CLIENT_ID) throw new Error('Google Identity Services is not available');
  return oauth;
}

const authorization = new PopupAuthorization({
  request(callback, failure) {
    const client = provider().initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPES.join(' '),
      include_granted_scopes: false,
      callback,
      error_callback: failure,
    });
    client.requestAccessToken({ prompt: 'select_account' });
  },
  grantsRequiredScopes(response) {
    return provider().hasGrantedAllScopes(response, SCOPES[0], ...SCOPES.slice(1));
  },
});

export const googleAuth = {
  peekToken: authorization.peekToken,
  getSessionSnapshot: authorization.getSnapshot,
  subscribeSession: authorization.subscribe,
  login: authorization.login,
  logout: authorization.logout,
  initialize(): void {
    // Migrate old clients without accepting old redirect fragments or stored credentials.
    try {
      localStorage.removeItem('nw_auth_token');
      localStorage.removeItem('nw_auth_expires');
    } catch { /* Storage restrictions cannot restore legacy credentials. */ }
    if (new URLSearchParams(window.location.hash.slice(1)).has('access_token')) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  },
};
