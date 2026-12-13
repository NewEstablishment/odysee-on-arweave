// The node issues the Gateway Wallet in an HttpOnly cookie. Browser
// storage holds the profile hint only. The node checks ownership on login.
//
// Session model:
//   sign up  -> request the client wallet and commit a channel profile.
//   sign out -> keep the cookie (identity persists); hide the account, keep it
//               as the login hint.
//   log in   -> verify the cookie still owns the hinted profile or discover one
//               it owns; no session shows an error and keeps the hint.
//   boot     -> same check on a signed-in account; a final 401/403 forgets it.

import { GATEWAY_WALLET_PATH } from 'util/nativeMessageVerification';
import { hyperbeamNodeBase } from 'util/hyperbeamDevices';

const ACCOUNT_KEY = 'hyperbeam-account';
const SAVED_KEY = 'hyperbeam-account-saved';

export type HyperbeamAccount = { name: string; id: string };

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

export async function signUpHyperbeam(name: string): Promise<HyperbeamAccount> {
  const base = hyperbeamNodeBase();
  if (!base) throw new Error('No HyperBEAM node configured.');
  const trimmed = name.trim();
  if (!trimmed) throw new Error('A name is required.');

  const wallet = await fetch(`${base}${GATEWAY_WALLET_PATH}`, {
    credentials: 'include',
    headers: { accept: 'application/json' },
    cache: 'no-store',
  });
  if (!wallet.ok) throw new Error(`Sign up failed (${wallet.status}).`);

  const { verifyHyperbeamAccountProfile, writeNativeMessage } = await import('util/hyperbeam');
  const id = await writeNativeMessage({ type: 'channel', name: trimmed }, 'profile');
  const account = { name: trimmed, id };
  if (!(await verifyHyperbeamAccountProfile(account))) {
    throw new Error('The new HyperBEAM account could not be verified against this browser session.');
  }
  localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
  return account;
}

export async function recoverHyperbeamAccount(): Promise<HyperbeamAccount | null> {
  const { recoverHyperbeamAccountProfile } = await import('util/hyperbeam');
  const account = await recoverHyperbeamAccountProfile(read(ACCOUNT_KEY) || read(SAVED_KEY));
  if (account) localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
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
