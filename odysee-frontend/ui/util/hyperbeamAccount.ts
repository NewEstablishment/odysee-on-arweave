// A profile hint identifies which signer to ask. Only an exact verified
// profile whose committer matches the active wallet can restore an account.
import { connectWallet, walletSigner, type WalletChoice, type BrowserWallet } from 'util/walletSigner';
import { hyperbeamNodeBase } from 'util/hyperbeamDevices';

const ACCOUNT_KEY = 'hyperbeam-account';
const SAVED_KEY = 'hyperbeam-account-saved';
const COOKIE_PREFIX = 'secret-';

export type HyperbeamAccount = { name: string; id: string; wallet?: BrowserWallet };

function read(key: string): HyperbeamAccount | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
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

function clearNodeCookies(): void {
  if (typeof document === 'undefined') return;
  document.cookie.split(';').forEach((entry) => {
    const name = entry.split('=')[0].trim();
    if (name.startsWith(COOKIE_PREFIX)) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    }
  });
}

export function activeWalletSigner() {
  const base = hyperbeamNodeBase();
  if (!base) throw new Error('No HyperBEAM node configured.');
  const account = getHyperbeamAccount();
  if (!account) throw new Error('Sign in before writing.');
  return walletSigner(base, account.wallet);
}

export async function signUpHyperbeam(
  name: string,
  choice: WalletChoice = { provider: 'gateway' }
): Promise<HyperbeamAccount> {
  const base = hyperbeamNodeBase();
  if (!base) throw new Error('No HyperBEAM node configured.');
  const trimmed = name.trim();
  if (!trimmed) throw new Error('A name is required.');

  const wallet = await connectWallet(choice);
  if (!wallet) clearNodeCookies();
  const signer = walletSigner(base, wallet);
  const id = await signer.write({ type: 'channel', name: trimmed }, 'signup');
  const account = { name: trimmed, id, wallet };
  const { verifyHyperbeamAccountProfile } = await import('util/hyperbeam');
  const owner = await signer.owner();
  if (!owner || !(await verifyHyperbeamAccountProfile(account, owner))) {
    throw new Error('The new profile could not be verified against this wallet.');
  }
  localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
  return account;
}

export async function recoverHyperbeamAccount(choice?: WalletChoice): Promise<HyperbeamAccount | null> {
  const base = hyperbeamNodeBase();
  if (!base) throw new Error('No HyperBEAM node configured.');
  const current = read(ACCOUNT_KEY);
  const wallet = choice ? await connectWallet(choice) : current?.wallet;
  const owner = await walletSigner(base, wallet).owner();
  if (!owner) return null;
  const { recoverHyperbeamAccountProfile } = await import('util/hyperbeam');
  const profile = await recoverHyperbeamAccountProfile(current || read(SAVED_KEY), owner);
  if (!profile) return null;
  const account = { ...profile, wallet };
  localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
  return account;
}

// Sign out without destroying the identity: hide the account but keep the
// cookie so `recoverHyperbeamAccount' can restore it. Remember it for that.
export function signOutHyperbeam(): void {
  if (typeof localStorage === 'undefined') return;
  const current = read(ACCOUNT_KEY);
  if (current) localStorage.setItem(SAVED_KEY, JSON.stringify(current));
  localStorage.removeItem(ACCOUNT_KEY);
}

// The node no longer knows this browser's identity (e.g. its store was
// reset): nothing can be restored, so stop presenting the account.
export function forgetHyperbeamAccount(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(ACCOUNT_KEY);
  localStorage.removeItem(SAVED_KEY);
}
