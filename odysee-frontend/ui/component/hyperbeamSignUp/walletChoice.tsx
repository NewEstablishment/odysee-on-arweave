import React from 'react';
import { FormField } from 'component/common/form';
import { hyperbeamNodeOrigin } from 'util/hyperbeamNode';
import type { WalletChoice } from 'util/walletSigner';

type Props = {
  value: WalletChoice;
  onChange: (choice: WalletChoice) => void;
  disabled: boolean;
};

// The Gateway Wallet is a cookie of the node. A browser rejects a stock
// node's `access-control-allow-origin: *` for a request that carries one, so
// the wallet works only on a page that node served.
const gatewayWallet = () => hyperbeamNodeOrigin() === window.location.origin;

export const defaultWallet = (): WalletChoice => ({ provider: gatewayWallet() ? 'gateway' : 'wander' });

export default function WalletField({ value, onChange, disabled }: Props) {
  return (
    <>
      <FormField
        type="select"
        name="signing_wallet"
        label={__('Signing wallet')}
        value={value.provider}
        disabled={disabled}
        onChange={(event) => onChange({ provider: event.target.value })}
      >
        <option value="gateway" disabled={!gatewayWallet()}>
          {__('Gateway Wallet (this browser)')}
        </option>
        <option value="wander">{__('Wander extension')}</option>
        <option value="permaweb">{__('PermawebOS')}</option>
        <option value="web">{__('Arweave App (web wallet)')}</option>
      </FormField>
      {!gatewayWallet() && (
        <p className="help">{__('Gateway Wallet needs the page to be served by the node itself.')}</p>
      )}
      {value.provider === 'web' && (
        <>
          <FormField
            type="text"
            name="wallet_url"
            label={__('Trusted HTTPS wallet URL')}
            value={value.url || ''}
            disabled={disabled}
            onChange={(event) => onChange({ provider: 'web', url: event.target.value.trim() })}
          />
          <p className="help">
            {__(
              'This wallet signs video descriptions. Your browser signs the video bytes with a temporary key. Image uploads are unavailable.'
            )}
          </p>
        </>
      )}
      <p className="help">
        {value.provider === 'gateway'
          ? __('This node signs for you. Keep this browser’s cookie to access your account.')
          : __('Your wallet signs public posts. They may be stored permanently on Arweave.')}
      </p>
    </>
  );
}
