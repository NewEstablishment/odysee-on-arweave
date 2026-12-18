# Self-custody: wallets users hold, no Gateway Wallet

Written 17 Dec before the code. Supersedes `cookie-identity-persistence.md`
and the Gateway parts of `wallet-signers.md`, `stock-writes.md`,
`private-playlists.md` and `native-user-preferences.md`.

## The task as understood

The owner's words, 17 Dec:

- "Users are smoothly transitioned to being self-hosted; without logging
  out. We can eventually terminate our wallet hosting server."
- "we don't need the gateway wallet. The whole idea here was to remove the
  necessity for the gateway wallet completely."
- Sign with the browser extension if it is installed, otherwise with the
  PermawebOS web wallet embedded in the page.
- "we just want to keep the channel key. That's the one." No fresh key and
  no lookup table from old identities to new ones.
- The UI exports the key from the hosted wallet on the user's behalf, and
  Odysee.com stays "just a normal HyperBEAM node".
- Writes use the wallet's `dispatch`, so the wallet takes them to the user's
  chosen bundler. A wallet need not ask for every signature ("sign if not
  spending"), and PermawebOS should be fixed if it does.
- Video pieces are signed with the user's real key, and a write is stored by
  the request that sends it.
- Recovery: a welcome email carrying the key or a recovery kit (12 Dec).

## What the code does today (17 Dec, 0.2.26 and beta `011ee8d8`)

PermawebOS `release/v0.2.26`:

- `dispatch` takes an L1 transaction and posts it to a **gateway's `/tx`** as
  a base-layer transaction, paid in AR (`browserWalletApi.ts:1122-1176`). It
  never uses the user's bundler, `bundlerUrl` (default `up.arweave.net`),
  which only the wallet's own uploads use (`dataItemPublisher.ts:114-131`,
  `publishSignedDataItem`).
- Auto-sign (mode `auto`, the default for new connections) covers `sign`,
  `dispatch`, `signMessage`, `signDataItem` and `batchSignDataItem`, but
  only in the extension. The embedded web wallet turns it off
  (`webWalletHostAdapter.ts:511`), so every signature opens the wallet's
  top-level approval window.
- No call lets a page import a key. Keys are imported in the wallet's own
  screens: Arweave keyfiles, `0x` private keys, keystores and recovery
  phrases.
- A secp256k1 ("Ethereum") account signs ANS-104 type 3 (EIP-191 over
  keccak-256), with a 65-byte uncompressed owner. `getActiveAddress` is the
  base64url SHA-256 of the 33-byte compressed key. `encrypt` and `decrypt`
  are not available for it.

The node (stock v0.11.1 with the Odysee stores) reads an ID it lacks through
`peer-store@1.0` (no peers) and `hb_store_arweave` over published offset
indexes. Those find settled data, not an item a bundler accepted seconds ago.
So a node cannot learn of a dispatched item in time to show it.

The legacy hosted wallet: with the user's own session token the browser
already pulls the whole encrypted wallet (`sync/get`), scrypt N=8192, r=16,
p=1 and AES-256-CBC, usually with an empty or cookie-saved password. The
channel keys are secp256k1 PEMs in `accounts[].certificates`. A decryptor
and real lbry-sdk fixtures exist (port repo `23dff26:importer/`).

## Decisions

1. **Signers.** The extension (`window.permawebConnect`, else
   `window.arweaveWallet`), otherwise `@permawebos/web-wallet` embedded in
   the page. The Gateway Wallet and arweave.app choices go: arweave.app
   cannot sign binary data, so it cannot sign video with the real key.

2. **A write.** The wallet signs the item (`signDataItem`, or
   `batchSignDataItem` for video pieces). The page posts the signed bytes to
   the node once, storing them
   (`/~ans104@1.0/deserialize&cache-control=no-cache,store`), so the item
   shows at once. Then the page asks the wallet to `dispatch` a bundle
   holding exactly that item (ANS-104 nested bundle: `Bundle-Format: binary`,
   `Bundle-Version: 2.0.0`). The wallet takes it to its own bundler, and the
   item keeps its ID on Arweave and on the node. No relay, no second store,
   no bundler address read from the node. Video pieces stay on the node
   (paid sizes); only metadata is dispatched.

3. **PermawebOS changes** (branch `feat/odysee-key-import`):
   - `dispatch` of a data-only transaction (no target, zero quantity) signs
     a data item and publishes it with `publishSignedDataItem` to the
     user's `bundlerUrl`, returning `type: 'BUNDLED'`, as Wander does.
     Transfers keep the L1 path.
   - The embedded wallet honours auto-sign once the user has chosen it in
     the wallet's own top-level window, under the same spending rules.
   - `importKey`: a page asks the wallet to add a key. The wallet shows the
     address and the requesting site in its approval window, the user
     approves, and the key is stored the way the import screen stores it.

4. **Identity.** An account's address is the base64url SHA-256 of its public
   key: the RSA modulus for type 1, the compressed secp256k1 key for type 3.
   The page derives it from the item's owner bytes. A legacy channel's
   address is derived the same way from the public key in its claim, so an
   item signed by the channel key proves it is that channel's, with nothing
   looked up.

5. **Migration**, on load when the page knows no wallet of the user's
   (signed in, or saved at sign-out) and has a legacy session:
   - With the `auth_token` cookie: `sync/get`, decrypt in the page (empty
     password, then the saved one, then ask), take the channel keys, and
     `importKey` each into the wallet. Then the account is the legacy
     channel: its claim ID, its name, the wallet's address.
   - Odysee's hosted wallet service is the only source of keys, and stays up
     for a period. No node holds or exports a user's key: "No need to import
     the secrets into a secret@1.0 Hyperbeam host" (18 Dec).
   - The legacy calls (`sync/get`, the proxy's `channel_list`) go through
     one migration module, the only exception to the legacy fetch guard.

6. **Recovery kit.** After an import the page offers the kit: each key as a
   file (JWK, plus the `0x` form for secp256k1) with instructions for
   PermawebOS and Wander. The welcome email is a template with the kit
   attached. Nothing is sent from here.

7. **Private data** (private playlists, preferences, receipts): the content
   key is wrapped to the wallet's public key and unwrapped by the wallet's
   `decrypt`. For RSA accounts this is RSA-OAEP with PermawebOS's label
   (plain RSA-OAEP for Wander). For secp256k1 accounts, the legacy channel
   keys, PermawebOS gains `ECIES-secp256k1`: ephemeral key E, the shared
   x-coordinate S, HKDF-SHA256(S, salt E, info
   `permawebos:dapp-ecies:v1:<label>`), AES-256-GCM; the wrapped key is
   E ‖ iv ‖ ciphertext. Without it a legacy user would lose their encrypted
   follows and settings.

## Evidence

- Nested bundles, 17 Dec 17:48: a data item whose data is a two-item ANS-104
  bundle (`Bundle-Format: binary`, `Bundle-Version: 2.0.0`), signed by a
  throwaway key, was posted to `https://up.arweave.net/tx` (200). Within a
  minute `https://arweave.net/<inner id>` served each inner item's data by its
  own ID (`sJ7CS1Ge…`, `JIhQv621…`; outer `LkGPMgTL…`).
- The node verifies ANS-104 types 1, 2, 3, 4 and 7 (`ar_bundles.erl:574-588`,
  type 3 by key recovery over EIP-191, `ar_wallet.erl:230-233`). It names a
  type-3 signer `uri-did-pkh-eip155-1-0x<keccak address>` and a type-1
  signer `uri-did-ar-…` (`hb_committer.erl`).
- The node does not find an item a bundler accepted seconds ago: remote reads
  go through `hb_store_arweave`, which finds settled data only
  (`hb_store_arweave.erl:115-116`). Hence the page's one storing POST.

## Evidence: browser runs with the real wallets (18 Dec)

`tests/e2e/wallet/` drives the page with the PermawebOS extension and the
hosted PermawebOS web wallet, both built from source, and records each
wallet window and every network request.

- The Odysee steps passed for both wallets on a static manifest served by a
  node: sign-up, then a profile edit, comment, reaction, follow, playlist and
  setting, each shown at once and again after a reload, then a 503 KB and a
  10.8 MB video upload with playback after a reload. The extension asked once
  (Connect). The web wallet asked at setup, at Connect and once to unlock
  after each reload. The page made no request to a public host.
- The migration passed for both wallets on a production build: three channel
  keys imported, the chosen channel active, a write signed by its key, and
  private settings sealed to a channel key and opened by the wallet (ECIES).
- On the page served by arweave.net the same steps, without video, passed
  for both wallets. A hosted web wallet on a loopback origin needs its
  offline service worker removed for this: with it installed, an approval
  window a public page opens never loads. Approvals do not use the worker.

The legacy endpoints in these runs are a local stand-in
(`tests/scripts/legacy-standin.mjs`); `sync/get` against the production
service is still unshown.

## Evidence: legacy migration (`feat/legacy-migration`)

- Decision 4: a type-3 item's owner is the base64url SHA-256 of its
  compressed key, and a legacy channel's owner is the same address of the
  key in its claim. Comments signed by the claim's key show as the channel;
  the same comment signed by another key shows no channel; sign-in verifies
  only with the claim's key (`ui/util/legacyChannels.test.ts`).
- Decision 5: in Chromium, against a stand-in for `sync/get` and
  `channel_list` and a local stock node holding three channel claims, the
  page opened a password-locked wallet, found two `m/2/<n>` keys and one
  certificate key, imported all three with `importKey` (the chosen channel
  last), and signed in as it after a reload. The token was in no URL; the
  two calls were the only legacy requests. A rerun imported nothing twice.
  The Gateway export returned the node-held RSA key with its address.
  Not shown: `sync/get` against the production service, and a write signed
  by the channel key (the signer accepts only type 1 on this branch).
- Decision 6: the kit downloads from the page with the `0x` key and its
  JWK; `tools/recovery-kit-email.mjs` writes the .eml with one kit per
  channel and sends nothing.
