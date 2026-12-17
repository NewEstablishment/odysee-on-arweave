import React from 'react';
import { resolveWebWalletConnectionUrl } from '@permawebos/web-wallet';
import { WebWalletWindow } from '@permawebos/web-wallet/react';
import type { embeddedWebWallet } from 'util/webWallet';

type Props = { wallet: NonNullable<ReturnType<typeof embeddedWebWallet>> };

export default function WalletWindow({ wallet }: Props) {
  return (
    <WebWalletWindow
      provider={wallet.provider}
      source={resolveWebWalletConnectionUrl(window.location, wallet.url).href}
      title={__('PermawebOS wallet')}
      onFrame={(frame) => frame && wallet.attach()}
    />
  );
}
