// In HyperBEAM mode the node is the only backend. Non-Lbryio legacy clients
// (recsys, geo, legal, blocklists) still fetch external hosts that
// CORS-fail; blocking by host neutralizes them all in one place, resolving an
// empty array so callers neither crash nor toast. Node and asset (arweave,
// fonts) requests are untouched. The SDK proxy is blocked as a final defense
// after method-level routing; the comment server remains outside this list.
// The one exception is the legacy migration's two calls (`util/legacyWallet.ts`).
import { LBRY_API_URL, PROXY_URL, PROXY_URL_NO_CF, RECSYS_FYP_ENDPOINT } from 'config';
import {
  hyperbeamLegacyFetchBases,
  hyperbeamLegacyUrlBlocked,
  legacyMigrationRequest,
} from 'util/hyperbeamLegacyBoundary';

if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
  const legacyHosts = hyperbeamLegacyFetchBases({
    lbryApiUrl: LBRY_API_URL,
    proxyUrl: PROXY_URL,
    proxyUrlNoCf: PROXY_URL_NO_CF,
    recsysFypEndpoint: RECSYS_FYP_ENDPOINT,
  });

  const nativeFetch = window.fetch.bind(window);
  (window as any).fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url || '';
    const method = init?.method || (input instanceof Request ? input.method : 'GET');
    if (
      hyperbeamLegacyUrlBlocked(url, legacyHosts, true) &&
      !legacyMigrationRequest(url, method, { lbryApiUrl: LBRY_API_URL, proxyUrl: PROXY_URL })
    ) {
      return Promise.resolve(new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }));
    }
    return nativeFetch(input, init);
  };
}
