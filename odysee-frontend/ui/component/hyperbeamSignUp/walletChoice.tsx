import React from 'react';
import { FormField } from 'component/common/form';
import { webWalletProvider, webWalletUrl } from 'util/webWallet';
import type { WalletChoice } from 'util/walletSigner';

type Props = {
  value: WalletChoice;
  onChange: (choice: WalletChoice) => void;
  disabled: boolean;
};

const browser = () => window as Window & { permawebConnect?: unknown; arweaveWallet?: unknown };
const permawebExtension = () => Boolean(browser().permawebConnect);
const wanderExtension = () => Boolean(browser().arweaveWallet) && browser().arweaveWallet !== browser().permawebConnect;

// An installed extension, else the PermawebOS web wallet.
export const defaultWallet = (): WalletChoice =>
  permawebExtension()
    ? { provider: 'permaweb' }
    : wanderExtension()
      ? { provider: 'wander' }
      : { provider: 'web', url: webWalletUrl() };

export default function WalletField({ value, onChange, disabled }: Props) {
  const web = value.provider === 'web';
  // The embedded wallet must be on the page before the click that signs in.
  React.useEffect(() => {
    if (web) webWalletProvider(webWalletUrl()).catch(() => {});
  }, [web]);

  return (
    <>
      <FormField
        type="select"
        name="signing_wallet"
        label={__('Signing wallet')}
        value={value.provider}
        disabled={disabled}
        onChange={(event) =>
          onChange(
            event.target.value === 'web' ? { provider: 'web', url: webWalletUrl() } : { provider: event.target.value }
          )
        }
      >
        <option value="permaweb" disabled={!permawebExtension()}>
          {__('PermawebOS extension')}
        </option>
        <option value="wander" disabled={!wanderExtension()}>
          {__('Wander extension')}
        </option>
        <option value="web">{__('PermawebOS web wallet')}</option>
      </FormField>
      <p className="help">
        {web
          ? __('Your wallet runs in this page from %origin%. It signs your posts and keeps your key.', {
              origin: new URL(value.url || webWalletUrl()).host,
            })
          : __('Your wallet signs your posts and keeps your key.')}{' '}
        {__('Public posts may be stored permanently on Arweave.')}
      </p>
    </>
  );
}
