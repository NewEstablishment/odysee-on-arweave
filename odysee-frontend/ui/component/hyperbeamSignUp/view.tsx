import React from 'react';
import WalletField, { defaultWallet } from 'component/hyperbeamSignUp/walletChoice';
import type { WalletChoice } from 'util/walletSigner';
import { useLocation, useNavigate } from 'react-router-dom';
import { FormField, Form } from 'component/common/form';
import Button from 'component/button';
import Card from 'component/common/card';
import { signUpHyperbeam } from 'util/hyperbeamAccount';

export default function HyperbeamSignUp() {
  const navigate = useNavigate();
  const [wallet, setWallet] = React.useState<WalletChoice>(defaultWallet);
  const location = useLocation();
  const [name, setName] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const redirectTo = new URLSearchParams(location.search).get('redirect') || '/';

  async function onSubmit() {
    setError(null);
    setPending(true);
    try {
      await signUpHyperbeam(name, wallet);
      navigate(redirectTo);
      window.location.reload();
    } catch (e: any) {
      setError(e?.message || __('Something went wrong. Please try again.'));
      setPending(false);
    }
  }

  return (
    <div className="main--contained">
      <Card
        title={__('Create your account')}
        actions={
          <Form onSubmit={onSubmit}>
            <WalletField value={wallet} onChange={setWallet} disabled={pending} />
            <FormField
              type="text"
              name="hyperbeam_name"
              label={__('Name')}
              placeholder={__('yourname')}
              value={name}
              disabled={pending}
              onChange={(e) => setName(e.target.value)}
            />
            {error && <p className="error__text">{error}</p>}
            <div className="section__actions">
              <Button
                button="primary"
                type="submit"
                disabled={pending || !name.trim()}
                label={pending ? __('Creating…') : __('Create account')}
              />
            </div>
          </Form>
        }
      />
    </div>
  );
}
