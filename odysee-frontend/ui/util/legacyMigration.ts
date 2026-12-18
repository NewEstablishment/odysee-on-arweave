// The move of a legacy account into a wallet the user holds
// (`decisions/legacy-migration.md`): what the page offers on load, and the
// steps the prompt (`component/legacyMigration`) takes in order. Every page
// asks whether to offer it, so the wallet code loads only for the move.
import { LBRY_API_URL, PROXY_URL } from 'config';
import { getAuthToken, getSavedPassword } from 'util/saved-passwords';
import { hyperbeamNodeBase } from 'util/hyperbeamDevices';
import { getHyperbeamAccount, recoverHyperbeamAccount, type HyperbeamAccount } from 'util/hyperbeamAccount';
import type { WalletChoice } from 'util/walletSigner';
import type { RecoveryKitAccount } from 'util/recoveryKit';

// A wallet that adds a key: the PermawebOS extension and web wallet.
export type KeyImporter = {
  importKey(key: string | object, options?: { name?: string }): Promise<{ address: string }>;
  getActiveAddress?(): Promise<string> | string;
};

type Importer = { importer: KeyImporter; choice: WalletChoice };

// The extension if it imports keys, else the embedded web wallet. Null for a
// wallet that cannot (Wander): the user takes the recovery kit instead.
export async function legacyKeyImporter(): Promise<Importer | null> {
  const extension = (window as Window & { permawebConnect?: KeyImporter }).permawebConnect;
  if (typeof extension?.importKey === 'function') return { importer: extension, choice: { provider: 'permaweb' } };
  const { webWalletProvider, webWalletUrl } = await import('util/webWallet');
  const url = webWalletUrl();
  const web = (await webWalletProvider(url).catch(() => null)) as unknown as KeyImporter | null;
  return typeof web?.importKey === 'function' ? { importer: web, choice: { provider: 'web', url } } : null;
}

// ── When to ask ────────────────────────────────────────────────────────────

const STATE_KEY = 'legacy-migration';
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

type MigrationState = { snoozedUntil?: number; done?: boolean; imported?: Array<string> };

function readState(): MigrationState {
  try {
    return JSON.parse(localStorage.getItem(STATE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function writeState(change: MigrationState) {
  localStorage.setItem(STATE_KEY, JSON.stringify({ ...readState(), ...change }));
}

export type LegacyMigrationSource = 'session' | 'gateway';

// A beta account the node held a key for: the page's saved record of it has
// no wallet. The node's cookie is not readable here.
function gatewayAccount(): HyperbeamAccount | null {
  for (const key of ['hyperbeam-account', 'hyperbeam-account-saved']) {
    try {
      const account = JSON.parse(localStorage.getItem(key) || 'null');
      if (account?.id && account.name && !account.wallet) return account;
    } catch {}
  }
  return null;
}

// What the page can move, when no wallet account is signed in and the user
// has neither finished nor put off the move.
export function legacyMigrationSource(now = Date.now()): LegacyMigrationSource | null {
  if (typeof localStorage === 'undefined' || !hyperbeamNodeBase()) return null;
  if (getHyperbeamAccount()?.wallet) return null;
  const { done, snoozedUntil } = readState();
  if (done || (snoozedUntil && snoozedUntil > now)) return null;
  if (gatewayAccount()) return 'gateway';
  return getAuthToken() ? 'session' : null;
}

export function snoozeLegacyMigration(now = Date.now()) {
  writeState({ snoozedUntil: now + SNOOZE_MS });
}

// ── The accounts ───────────────────────────────────────────────────────────

// An account to import: its key, and the profile it signs in as.
export type LegacyAccount = RecoveryKitAccount & { profile?: { id: string; name: string } };

export type LegacySession = { blob: string | null; claimIds: Array<string> };

// The hosted wallet (still encrypted) and the account's channel claim IDs.
export async function fetchLegacySession(): Promise<LegacySession> {
  const { fetchLegacyChannelIds, fetchLegacyWalletBlob } = await import('util/legacyWallet');
  const token = getAuthToken();
  const blob = await fetchLegacyWalletBlob(LBRY_API_URL, token);
  return { blob, claimIds: blob ? await fetchLegacyChannelIds(PROXY_URL, token) : [] };
}

// The channels whose keys the wallet holds. Without the password the user
// types, the empty and saved passwords are tried; a `password` problem
// (`LegacyWalletError`) asks for it.
export async function openLegacySession(session: LegacySession, password?: string): Promise<Array<LegacyAccount>> {
  if (!session.blob) return [];
  const { legacyChannelKeys, openLegacyWallet } = await import('util/legacyWallet');
  const { fetchLegacyChannel } = await import('util/legacyChannels');
  const saved = await getSavedPassword().catch(() => null);
  const wallet = await openLegacyWallet(session.blob, password === undefined ? ['', saved] : [password]);
  const node = hyperbeamNodeBase();
  const keys = await legacyChannelKeys(wallet, session.claimIds, (id) => fetchLegacyChannel(node, id));
  return keys.map((key) => ({
    name: key.name,
    address: key.address,
    claimId: key.claimId,
    key: { type: 'secp256k1', privateKeyHex: key.privateKeyHex },
    profile: { id: key.claimId, name: key.name },
  }));
}

// The beta's Gateway Wallet keys, from the node.
export async function fetchGatewayAccounts(): Promise<Array<LegacyAccount>> {
  const { exportGatewayWallets } = await import('util/legacyWallet');
  const saved = gatewayAccount();
  const keys = await exportGatewayWallets(hyperbeamNodeBase());
  return keys.map((key) => ({
    name: saved?.name || 'Gateway Wallet',
    address: key.address,
    key: { type: 'rsa', jwk: key.jwk },
    ...(saved && { profile: { id: saved.id, name: saved.name } }),
  }));
}

// ── Moving them ────────────────────────────────────────────────────────────

// Each key into the wallet, one approval each, the sign-in account last so
// that it is the wallet's active account. A key already imported here, or
// already active, is not asked for again.
export async function importLegacyAccounts(
  importer: KeyImporter,
  accounts: Array<LegacyAccount>,
  signIn: LegacyAccount
) {
  const order = [...accounts.filter((account) => account !== signIn), signIn];
  for (const account of order) {
    const { imported = [] } = readState();
    const active = await Promise.resolve(importer.getActiveAddress?.()).catch(() => null);
    if (active === account.address || (account !== signIn && imported.includes(account.address))) continue;
    const key = account.key.type === 'secp256k1' ? `0x${account.key.privateKeyHex}` : account.key.jwk;
    const { address } = await importer.importKey(key, { name: account.name });
    if (address !== account.address) throw new Error(`The wallet imported ${account.name} as another account.`);
    writeState({ imported: [...new Set([...imported, address])] });
  }
}

// Sign in as the account's profile with the wallet's active key. No Odysee
// credential is used: the profile verifies against the key.
export async function signInLegacyAccount(choice: WalletChoice, account: LegacyAccount) {
  const signedIn = await recoverHyperbeamAccount(choice, account.profile);
  if (!signedIn) throw new Error('The wallet could not sign in as this account.');
  writeState({ done: true });
  return signedIn;
}
