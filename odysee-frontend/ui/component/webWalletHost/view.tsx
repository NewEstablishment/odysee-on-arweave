import React from 'react';
import { lazyImport } from 'util/lazyImport';
import { embeddedWebWallet, subscribeWebWallet } from 'util/webWallet';

const WalletWindow = lazyImport(() => import('./window' /* webpackChunkName: "webWallet" */));

// The embedded PermawebOS wallet, once a sign-in form or an account asks for
// it. It stays mounted so the wallet keeps its session, and outside the
// app's sign-in gate, which waits for it.
export default function WebWalletHost() {
  const wallet = React.useSyncExternalStore(subscribeWebWallet, embeddedWebWallet);
  if (!wallet) return null;
  return (
    <React.Suspense fallback={null}>
      <WalletWindow key={wallet.url} wallet={wallet} />
    </React.Suspense>
  );
}
