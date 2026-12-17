# Moving legacy accounts into wallets users hold

Branch `feat/legacy-migration`, from `feat/self-custody` (`4e2a7efe`).
Builds decisions 4 to 6 of [self-custody](self-custody.md).

## The task as understood

A user still signed in to the old Odysee (the `auth_token` cookie), or to
the beta's Gateway Wallet (the node's cookie), becomes the owner of their
own key without signing out. The page asks once, takes the key from the
hosted wallet service (or the node), imports it into the wallet the user
chooses, and signs them in as their legacy channel. The channel key is the
one kept. Nothing runs on Odysee's servers; the page calls the existing
services. Afterwards the wallet server can be turned off, once a welcome
email has carried each user's recovery kit.

## What the wallet holds (lbry-sdk, read 17 Dec)

The brief said `accounts[].certificates` maps claim IDs to PEM keys. That is
true only of wallets from before lbry-sdk 0.60 or so. In lbry-sdk now:

- `certificates` is keyed by the channel key's LBRY address
  (`private_key.address`), not its claim ID
  (`lbry/wallet/account.py`, `add_channel_private_key`;
  `maybe_migrate_certificates` rewrites claim-ID keys to addresses).
- `channel_create` and `channel_update --new_signing_key` do not add to
  `certificates`. The key is the account's deterministic child
  `m/2/<n>` (`KeyPath.CHANNEL = 2`, non-hardened BIP-32,
  `DeterministicChannelKeyManager`). Only imported keys and keys from older
  SDKs are PEMs.
- `private_key` is always written: the account's BIP-32 extended private
  key, or (`encrypted: true`) that string under `aes_encrypt` with the wallet
  password (AES-256-CBC, key SHA-256(SHA-256(password)), IV first).

So the page cannot read claim IDs from the wallet, and most channel keys
are not in it as PEMs.

## Decisions

1. **Claims from `channel_list`, keys from both places.** The page asks the
   SDK proxy for the account's channels (`channel_list`, the token in the
   `X-Lbry-Auth-Token` header, as the old page did). Decision 5 of
   self-custody already names this call. For each claim ID it reads the
   claim from the node, as the page reads any channel, and takes the key
   from the wallet whose public key is the claim's: a certificate PEM, or
   one of the account's first 256 children of `m/2`. A claim ID named by a
   certificate (old wallets) is read too. `channel_list` is a locator only:
   a key is kept only when the node's claim names it.

   Rejected: trusting the SDK's `has_signing_key` or the PEM label. The
   claim on the node is the only thing a later reader also checks.

2. **The guard's exception is two exact requests.** `POST
   <LBRY_API_URL>/sync/get` and `POST <PROXY_URL>?m=channel_list`, matched
   on the whole URL and method (`legacyMigrationRequest` in
   `hyperbeamLegacyBoundary.ts`). A query string or another method is
   blocked. The token is in the body or a header, never the URL.

3. **The blob's scrypt cost is read from its header, bounded.** lbry-sdk
   writes `s:8192:16:1:`. The page accepts a power-of-two N with
   128·N·r ≤ 32 MiB and p ≤ 4, and refuses others before running scrypt.
   Deflated plaintext is capped at 32 MiB. Errors are `blob` (not a
   wallet-sync payload), `password` (does not open; a tampered blob looks
   the same) and `wallet` (opens but malformed). A malformed shape is never
   read as "no channels".

4. **No seed-phrase path.** lbry-sdk writes `private_key` in every account,
   encrypted or not, so the seed adds nothing and could not be checked
   against lbry-sdk here. Dropped.

5. **`sync/get` sends a hash no wallet has.** The service returns the wallet
   only when the hash differs from its own. The page has no SDK hash, so it
   sends 64 zeros. Not checked against the production service.

6. **Gateway Wallet.** The page cannot see the HttpOnly cookie. It offers the
   move when the page's saved account record has no `wallet` (a beta
   Gateway account) and exports only after the user agrees.

7. **The prompt.** One dialog on load when no wallet account is signed in
   and a legacy session (or a beta Gateway account record) is present. The
   wallet is the PermawebOS extension when it has `importKey`, else the
   embedded wallet once wired (`setEmbeddedKeyImporter`), else the kits
   alone. Keys go in one approval each, the sign-in channel last so it is
   active. A key already active, or already imported from this browser, is
   not asked for again. "Not now" puts the prompt off seven days; a
   finished move ends it.

8. **The test node.** Stock v0.11.1 with LMDB stores only: the claim table
   from `scripts/build-claim-table.escript`, and the transactions written
   into the cache by `lbry@1.0` from the node's shell
   (`scripts/legacy-claims.script`). No kernel or device change.

## Evidence

- `pnpm run test:legacy-migration`: every case of the importer's sweep of
  genuine `Wallet.pack` payloads, lbry-sdk's own payload, the Erlang
  corpus key, both PEM forms, encrypted accounts, BIP-32 children checked
  against node:crypto, claim matching against served claim transactions,
  the kit, and the email script.
- `ui/util/legacyChannels.test.ts`: the binding (type-3 owner, comments,
  sign-in).
- `tests/specs/legacyMigration/migration.spec.ts`: 4 of 4 in Chromium
  against `legacy-standin.mjs` and `scripts/legacy-node.sh`.
