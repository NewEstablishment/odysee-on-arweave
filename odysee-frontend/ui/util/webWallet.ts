// The PermawebOS web wallet signs when no wallet extension is installed. The
// page embeds it (`component/webWalletHost`) from its hosted origin:
// `https://permawebos.arweave.net/` unless the page was opened with
// `?web-wallet=<URL>`, which the tab remembers as it remembers `hb-node`.
// `?web-wallet=/`, or any value that is not a wallet location, forgets it.
import type { WebWalletClientProvider } from '@permawebos/web-wallet';

export const WEB_WALLET_PARAM = 'web-wallet';
export const DEFAULT_WEB_WALLET_URL = 'https://permawebos.arweave.net/';

// HTTPS, or HTTP on this machine for a wallet under development.
export function webWalletParamUrl(value: any): string {
  try {
    const url = new URL(value);
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    const bare = !url.search && !url.hash && !url.username && !url.password;
    return bare && (url.protocol === 'https:' || local) ? url.href : '';
  } catch (_e) {
    return '';
  }
}

export function resolveWebWalletUrl(
  search: string,
  tab: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): string {
  const params = new URLSearchParams(search);
  if (!params.has(WEB_WALLET_PARAM)) return webWalletParamUrl(tab?.getItem(WEB_WALLET_PARAM)) || DEFAULT_WEB_WALLET_URL;
  const url = webWalletParamUrl(params.get(WEB_WALLET_PARAM));
  if (url) tab?.setItem(WEB_WALLET_PARAM, url);
  else tab?.removeItem(WEB_WALLET_PARAM);
  return url || DEFAULT_WEB_WALLET_URL;
}

function tabWalletAtLoad(): string {
  const query = window.location.search || window.location.hash.replace(/^[^?]*/, '');
  try {
    return resolveWebWalletUrl(query, window.sessionStorage);
  } catch (_e) {
    return resolveWebWalletUrl(query, null);
  }
}

const tabWallet = typeof window === 'undefined' ? DEFAULT_WEB_WALLET_URL : tabWalletAtLoad();

export function webWalletUrl(): string {
  return tabWallet;
}

// The wallet the page shows, once a sign-in form or an account asks for it.
// Its calls need its frame on the page.
type Embedded = { url: string; provider: WebWalletClientProvider; attached: Promise<void>; attach: () => void };

let embedded: Embedded | null = null;
const listeners = new Set<() => void>();

export function embeddedWebWallet(): Embedded | null {
  return embedded;
}

export function subscribeWebWallet(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function webWalletProvider(url: string): Promise<WebWalletClientProvider> {
  if (embedded?.url !== url) {
    const { createWebWalletClientProvider } = await import('@permawebos/web-wallet');
    if (embedded?.url !== url) {
      let attach!: () => void;
      const attached = new Promise<void>((resolve) => (attach = resolve));
      embedded = { url, provider: createWebWalletClientProvider({ walletUrl: url }), attached, attach };
      listeners.forEach((listener) => listener());
    }
  }
  await embedded.attached;
  return embedded.provider;
}
