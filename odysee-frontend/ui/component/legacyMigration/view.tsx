import React from 'react';
import Button from 'component/button';
import { Form, FormField } from 'component/common/form';
import { Modal } from 'modal/modal';
import { LegacyWalletError } from 'util/legacyWallet';
import {
  fetchGatewayAccounts,
  fetchLegacySession,
  importLegacyAccounts,
  legacyKeyImporter,
  openLegacySession,
  signInLegacyAccount,
  snoozeLegacyMigration,
  type LegacyAccount,
  type LegacyMigrationSource,
  type LegacySession,
} from 'util/legacyMigration';
import { downloadRecoveryKit } from 'util/recoveryKit';

type Step =
  | { name: 'offer' }
  | { name: 'reading' }
  | { name: 'password'; session: LegacySession; wrong: boolean }
  | { name: 'choose'; accounts: Array<LegacyAccount> }
  | { name: 'moving'; accounts: Array<LegacyAccount> }
  | { name: 'moved'; accounts: Array<LegacyAccount>; signedIn: LegacyAccount }
  | { name: 'kit'; accounts: Array<LegacyAccount> }
  | { name: 'none' };

type Importer = Awaited<ReturnType<typeof legacyKeyImporter>>;

// One prompt: move the legacy account's keys into the user's wallet and sign
// in as its channel, then offer the recovery kit. Nothing is sent to Odysee
// but the session's own requests (`util/legacyWallet.ts`).
export default function LegacyMigrationDialog({ source }: { source: LegacyMigrationSource }) {
  const [step, setStep] = React.useState<Step>({ name: 'offer' });
  const [open, setOpen] = React.useState(true);
  const [error, setError] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [signInId, setSignInId] = React.useState('');
  const [importer, setImporter] = React.useState<Importer>(null);

  function later() {
    snoozeLegacyMigration();
    setOpen(false);
  }

  async function attempt(run: () => Promise<void>) {
    setError('');
    try {
      await run();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  function found(accounts: Array<LegacyAccount>, wallet: Importer) {
    setImporter(wallet);
    setSignInId(accounts[0]?.address || '');
    setStep(!accounts.length ? { name: 'none' } : wallet ? { name: 'choose', accounts } : { name: 'kit', accounts });
  }

  function read() {
    setStep({ name: 'reading' });
    return attempt(async () => {
      const wallet = await legacyKeyImporter();
      if (source === 'gateway') return found(await fetchGatewayAccounts(), wallet);
      const session = await fetchLegacySession();
      try {
        found(await openLegacySession(session), wallet);
      } catch (failure) {
        if (!(failure instanceof LegacyWalletError && failure.problem === 'password')) throw failure;
        setImporter(wallet);
        setStep({ name: 'password', session, wrong: false });
      }
    }).finally(() => setStep((current) => (current.name === 'reading' ? { name: 'offer' } : current)));
  }

  function unlock(session: LegacySession) {
    return attempt(async () => {
      try {
        found(await openLegacySession(session, password), importer);
      } catch (failure) {
        if (!(failure instanceof LegacyWalletError && failure.problem === 'password')) throw failure;
        setStep({ name: 'password', session, wrong: true });
      }
    });
  }

  function move(accounts: Array<LegacyAccount>) {
    const signedIn = accounts.find((account) => account.address === signInId) || accounts[0];
    setStep({ name: 'moving', accounts });
    return attempt(async () => {
      await importLegacyAccounts(importer.importer, accounts, signedIn);
      await signInLegacyAccount(importer.choice, signedIn);
      setStep({ name: 'moved', accounts, signedIn });
    }).finally(() => setStep((current) => (current.name === 'moving' ? { name: 'choose', accounts } : current)));
  }

  function kits(accounts: Array<LegacyAccount>) {
    return (
      <div className="section">
        {accounts.map((account) => (
          <div key={account.address} className="section__actions">
            <Button
              button="secondary"
              label={__('Download recovery kit for %name%', { name: account.name })}
              onClick={() => downloadRecoveryKit(account)}
            />
          </div>
        ))}
        <p className="help">
          {__(
            'Each kit holds a private key. Keep it offline: whoever has it controls the account, and Odysee keeps no copy.'
          )}
        </p>
      </div>
    );
  }

  const busy = step.name === 'reading' || step.name === 'moving';
  const title =
    step.name === 'moved' ? __('Your account is in your wallet') : __('Move your Odysee account to your own wallet');
  let body: React.ReactNode = null;
  let actions: React.ReactNode = null;

  switch (step.name) {
    case 'offer':
    case 'reading':
      body = (
        <p>
          {__(
            'Odysee no longer keeps wallets for you. Your channel keys can move into a wallet you hold, so you stay signed in as the same channel.'
          )}
        </p>
      );
      actions = (
        <>
          <Button
            button="primary"
            label={busy ? __('Reading your account...') : __('Move my account')}
            disabled={busy}
            onClick={read}
          />
          <Button button="link" label={__('Not now')} disabled={busy} onClick={later} />
        </>
      );
      break;
    case 'password': {
      const { session, wrong } = step;
      body = (
        <Form onSubmit={() => unlock(session)}>
          <p>{__('Your Odysee wallet is locked with a password. Enter it to open the wallet here.')}</p>
          <FormField
            autoFocus
            type="password"
            name="legacy-wallet-password"
            id="legacy-wallet-password"
            label={__('Wallet password')}
            error={wrong ? __('This password does not open your Odysee wallet.') : undefined}
            value={password}
            onChange={(event) => setPassword((event.target as HTMLInputElement).value)}
          />
        </Form>
      );
      actions = (
        <>
          <Button button="primary" label={__('Open wallet')} onClick={() => unlock(session)} />
          <Button button="link" label={__('Not now')} onClick={later} />
        </>
      );
      break;
    }
    case 'choose':
    case 'moving': {
      const { accounts } = step;
      body = (
        <>
          <p>
            {accounts.length > 1
              ? __('Your wallet will ask you to approve each of these keys. Choose the channel to sign in as.')
              : __('Your wallet will ask you to approve this key, then you are signed in as this channel.')}
          </p>
          <fieldset-section>
            {accounts.map((account) => (
              <FormField
                key={account.address}
                type="radio"
                name={`legacy-account-${account.address}`}
                label={account.name}
                checked={signInId === account.address}
                disabled={busy}
                onChange={() => setSignInId(account.address)}
              />
            ))}
          </fieldset-section>
        </>
      );
      actions = (
        <>
          <Button
            button="primary"
            label={busy ? __('Waiting for your wallet...') : __('Move to my wallet')}
            disabled={busy}
            onClick={() => move(accounts)}
          />
          <Button button="link" label={__('Not now')} disabled={busy} onClick={later} />
        </>
      );
      break;
    }
    case 'moved':
      body = (
        <>
          <p>
            {__('You are signed in as %name% with your own wallet. Save a recovery kit for each account:', {
              name: step.signedIn.name,
            })}
          </p>
          {kits(step.accounts)}
        </>
      );
      actions = <Button button="primary" label={__('Continue')} onClick={() => window.location.reload()} />;
      break;
    case 'kit':
      body = (
        <>
          <p>
            {__(
              'Your wallet cannot add keys from this page. Download a recovery kit for each account, import it into a wallet as the kit describes, then log in with that wallet.'
            )}
          </p>
          {kits(step.accounts)}
        </>
      );
      actions = <Button button="primary" label={__('Done')} onClick={later} />;
      break;
    case 'none':
      body = <p>{__('Your Odysee account holds no channel keys to move.')}</p>;
      actions = <Button button="primary" label={__('Close')} onClick={later} />;
      break;
  }

  return (
    <Modal isOpen={open} type="custom" title={title} contentLabel={title} disableOutsideClick onAborted={later}>
      <div className="legacy-migration">
        {body}
        {error && <p className="error__text">{error}</p>}
        <div className="section__actions">{actions}</div>
      </div>
    </Modal>
  );
}
