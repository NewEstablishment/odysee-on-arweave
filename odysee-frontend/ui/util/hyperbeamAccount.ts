// A profile hint identifies which signer to ask. Only an exact verified
// profile whose signer is the wallet's active account can restore an account.
import {
  connectWallet,
  followWalletAccount,
  walletSigner,
  type WalletChoice,
  type BrowserWallet,
} from 'util/walletSigner';
import { hyperbeamNodeBase } from 'util/hyperbeamDevices';
import { nativeChannelItem } from 'util/nativeChannels';
import { referenceInitMessage } from 'util/nativeReferences';

const ACCOUNT_KEY = 'hyperbeam-account';
const SAVED_KEY = 'hyperbeam-account-saved';

export type HyperbeamAccount = { name: string; id: string; wallet: BrowserWallet };

// An account without the wallet that signs for it cannot write: forget it.
function read(key: string): HyperbeamAccount | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    const account = raw ? JSON.parse(raw) : null;
    if (account && !account.wallet?.address) localStorage.removeItem(key);
    return account?.wallet?.address ? account : null;
  } catch {
    return null;
  }
}

export function getHyperbeamAccount(): HyperbeamAccount | null {
  return read(ACCOUNT_KEY);
}

export function isHyperbeamSignedIn(): boolean {
  return Boolean(getHyperbeamAccount());
}

// A wallet the user signed in with here, now or before signing out.
export function hasHyperbeamWallet(): boolean {
  return Boolean(read(ACCOUNT_KEY) || read(SAVED_KEY));
}

function signer(base: string, wallet: BrowserWallet) {
  return walletSigner(base, wallet, async (ids, error) => {
    console.error('Wallet dispatch failed', ids, error);
    const { doToast } = await import('redux/actions/notifications');
    const message = __('Saved on this node, but your wallet could not publish it to Arweave.');
    window.store.dispatch(doToast({ message, isError: true }));
  });
}

export function activeWalletSigner() {
  const base = hyperbeamNodeBase();
  if (!base) throw new Error('No HyperBEAM node configured.');
  const account = getHyperbeamAccount();
  if (!account) throw new Error('Sign in before writing.');
  return signer(base, account.wallet);
}

export async function signUpHyperbeam(name: string, choice: WalletChoice): Promise<HyperbeamAccount> {
  const base = hyperbeamNodeBase();
  if (!base) throw new Error('No HyperBEAM node configured.');
  const trimmed = name.trim();
  if (!trimmed) throw new Error('A name is required.');

  const wallet = await connectWallet(choice);
  // The channel is a reference to its profile item; its ID is the reference's.
  const id = await signer(base, wallet).write(async (write) => {
    const item = await write(nativeChannelItem(trimmed), 'signup');
    return write(referenceInitMessage(item, Date.now()), 'channel');
  });
  const account = { name: trimmed, id, wallet };
  const { verifyHyperbeamAccountProfile } = await import('util/hyperbeam');
  if (!(await verifyHyperbeamAccountProfile(account, wallet.address))) {
    throw new Error('The new profile could not be verified against this wallet.');
  }
  localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
  return account;
}

// `known`: the profile to sign in as, when the page knows it (a moved legacy
// channel).
export async function recoverHyperbeamAccount(
  choice?: WalletChoice,
  known?: { name: string; id: string }
): Promise<HyperbeamAccount | null> {
  const base = hyperbeamNodeBase();
  if (!base) throw new Error('No HyperBEAM node configured.');
  const current = read(ACCOUNT_KEY);
  // Without a choice, the account the wallet has active now. Another account
  // than the saved one is a switch.
  const wallet = choice ? await connectWallet(choice) : current && (await connectWallet(current.wallet, false));
  if (!wallet) return null;
  if (current && wallet.address !== current.wallet.address) signOutHyperbeam();
  const owner = await signer(base, wallet).owner();
  const { recoverHyperbeamAccountProfile } = await import('util/hyperbeam');
  const profile = await recoverHyperbeamAccountProfile(known || current || read(SAVED_KEY), owner);
  if (!profile) return null;
  const account = { ...profile, wallet };
  localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
  return account;
}

// Another account chosen in the wallet is a switch of account: sign out, then
// sign in as that account if it has a profile here.
export function followHyperbeamWallet(changed: () => void): void {
  const account = getHyperbeamAccount();
  if (!account) return;
  followWalletAccount(account.wallet, async () => {
    await recoverHyperbeamAccount().catch(() => null);
    changed();
  }).catch(() => {});
}

// A wallet that is locked after a reload unlocks when the page connects to it
// from a click.
export async function unlockHyperbeamWallet(): Promise<void> {
  const account = getHyperbeamAccount();
  if (account) await connectWallet(account.wallet);
}

// Sign out without forgetting the profile: `recoverHyperbeamAccount` offers
// it again when the same wallet account signs in.
export function signOutHyperbeam(): void {
  if (typeof localStorage === 'undefined') return;
  const current = read(ACCOUNT_KEY);
  if (current) localStorage.setItem(SAVED_KEY, JSON.stringify(current));
  localStorage.removeItem(ACCOUNT_KEY);
}

// The node holds no profile for this account: stop presenting it.
export function forgetHyperbeamAccount(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(ACCOUNT_KEY);
  localStorage.removeItem(SAVED_KEY);
}
