import React from 'react';
import { FormField } from 'component/common/form';
import type { WalletChoice } from 'util/walletSigner';

type Props = {
  value: WalletChoice;
  onChange: (choice: WalletChoice) => void;
  disabled: boolean;
};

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
        <option value="gateway">{__('Gateway Wallet (this browser)')}</option>
        <option value="wander">{__('Wander extension')}</option>
        <option value="permaweb">{__('PermawebOS')}</option>
        <option value="web">{__('Arweave App (web wallet)')}</option>
      </FormField>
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
