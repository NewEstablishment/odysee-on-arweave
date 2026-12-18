# Moving legacy accounts into wallets users hold

Branch `feat/legacy-migration`, from `feat/self-custody` (`4e2a7efe`).
Builds decisions 4 to 6 of [self-custody](self-custody.md).

## The task as understood

A user still signed in to the old Odysee (the `auth_token` cookie) becomes
the owner of their own key without signing out. The page asks once, takes
the key from the hosted wallet service, imports it into the user's wallet,
and signs them in as their legacy channel. The channel key is the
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
   sends 64 zeros. Checked on 18 Dec with a new test account: the production
   service returned its wallet, which opened with an empty password, and the
   proxy's `channel_list` answered from `localhost:1337`.

   A channel made after the node's claim table was built isn't on the node,
   so the move can't find it (one made at 13:53 UTC on 18 Dec, checked on
   node 19545). The table must be current when the move is used.

6. **No node-held keys.** The hosted wallet service is the only source, kept
   up for a period. The beta's Gateway Wallet export (`~secret@1.0/export`)
   was removed on 18 Dec: "No need to import the secrets into a secret@1.0
   Hyperbeam host."

7. **The prompt.** One dialog on load when a legacy session is present and
   the page knows no wallet of the user's: none signed in, and none saved at
   sign-out. The wallet is the PermawebOS extension when it has
   `importKey`, else the embedded web wallet, else the kits alone. Keys go in one approval each, the sign-in channel last so it is
   active. A key already active, or already imported from this browser, is
   not asked for again. "Not now" puts the prompt off seven days; a
   finished move ends it.

8. **The test node.** Stock v0.11.1 with LMDB stores only: the claim table
   from `scripts/build-claim-table.escript`, and the transactions written
   into the cache by `lbry@1.0` from the node's shell
   (`scripts/legacy-claims.script`). No kernel or device change.

9. **A legacy channel's profile edit is a reference the claim's key signs.**
   The node gives a claim ID no reference semantics: the claim table read
   (`~cache@1.0/read?read=~lbry@1.0/claims/<id>`) carries only the node's
   HMAC and its own `hashpath` signature, no commitment by the claim's key,
   and `GET /<claim ID>` is 404. Stock `reference@1.0` takes its authority
   from a signed init (`dev_reference.erl` at hb `acb90b14`, lines 28-29
   and 242-258; `refresh` returns `unknown-reference` without one, 206-211),
   and the page reads only 43-character reference IDs
   (`nativeReferences.ts:14`, `:66-74`). So the edit is the smallest standard
   form that fits: a stock `reference@1.0` init with `reference-type:
   odysee-profile` and `profile-id: <claim ID>`
   (`legacyProfileReferenceKeys`, `legacyChannels.ts:24`), signed by the
   channel key, whose value is a `type: channel` profile item with the
   claim's name; later edits are sets on it. No lookup table, no new device,
   no kernel change.

   The page takes the newest state of an init with those keys whose signer
   is the claim's address (`fetchReferenceStates(keys).get(owner)`,
   `hyperbeam.ts:775`; each state keyed by its init's verified signer,
   `hyperbeam.ts:2901-2912`; sets only by that signer,
   `nativeReferences.ts:172`). Another key's init or set is never read as
   the channel's. Every legacy channel the page builds takes the edit:
   `fetchNativeChannel` (`hyperbeam.ts:765`, the account, header and
   editor) and `lbryClaimWithChannel` (`hyperbeam.ts:429-442`, the channel
   page and every stream's signing channel). Images the edit leaves empty
   fall back to the claim's. The init is never a native channel
   (`hyperbeam.ts:806`), and a read of it shows the channel it edits
   (`hyperbeam.ts:3070`). A legacy channel's comments name it by its claim
   URI (`hyperbeam.ts:3306`), so their author shows the edit too.

   Rejected: an init whose `authority` names the claim's key, which still
   needs its own ID and adds nothing over the signer; a set with the claim
   ID as `reference-id`, which stock `reference@1.0` cannot resolve.

10. **The avatar after sign-in.** Two causes. The account's channel was
    built from the claim without its `thumbnail` and `cover`, so the header
    fell back to `AVATAR_DEFAULT`; it now carries them
    (`legacyChannel`, and `nativeChannelResult`'s `image`). And that default,
    `./img/spaceman.png`, was sent through the external optimizer, which
    cannot read a page-relative path; relative paths are now served directly
    (`thumbnailProxy.ts:23`), as for `/` paths. The claim's thumbnail is read
    directly from its host, as for any legacy channel.

## Evidence

- `pnpm run test:legacy-migration`: every case of the importer's sweep of
  genuine `Wallet.pack` payloads, lbry-sdk's own payload, the Erlang
  corpus key, both PEM forms, encrypted accounts, BIP-32 children checked
  against node:crypto, claim matching against served claim transactions,
  the kit, and the email script.
- `ui/util/legacyChannels.test.ts`: the binding (type-3 owner, comments,
  sign-in), the claim's thumbnail, the profile edit (the channel key's
  reference and set win over another key's newer init and its set on the
  channel's reference, through the profile, the channel URI, and reads of
  the reference or the edit), and the save path (init, then a set; a stale
  editor is refused).
- `tests/specs/legacyMigration/migration.spec.ts`: after the move, the
  header avatar is the claim's thumbnail and loads; the editor saves a title,
  bio and avatar as three items signed by the channel key; after a reload
  the channel page, header, editor and a comment's author show the edit; a
  newer profile another key pins to the claim is ignored. 3 of 4 in
  Chromium on 17 Dec: "exports a beta Gateway Wallet" fails before and
  after this change, because `GATEWAY_WALLET_PATH` and the node's cookie
  hook were removed (9948cceb, a7a8ebe1). Each run takes a fresh fixture:
  the edit stays on the node.
