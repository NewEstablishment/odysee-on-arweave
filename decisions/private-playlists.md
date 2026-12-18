# Decision: private playlists use owner-bound encrypted snapshots

## Issue

Playlists need durable cross-session storage without exposing their title,
description, thumbnail, tags, profile metadata, or ordered item locators before
the owner chooses to publish them. Storing them in user preferences would mix
independent state domains, while adding a playlist write device would duplicate
the generic committed-message and reference contracts.

## Decision

- New and copied user playlists default private.
- A private version is a generic committed
  `odysee-private-playlist@1.0` message containing only a `weavemail@1.0`
  envelope and its cryptographic metadata. The decrypted
  `odysee-private-playlist-payload@1.0` value carries the normal complete
  playlist snapshot.
- The browser seals and opens with the shared WeaveMail client primitives
  (vendored from permaweb/PermawebOS-Browser, `ui/util/weavemail.ts`): a fresh
  AES-256-GCM content key per snapshot, wrapped to the owner's public key
  (`getActivePublicKey`) and unwrapped by the owner's wallet (`decrypt`), as
  [self-custody](self-custody.md) sets out. `key-wrap` records the scheme:
  `rsa-oaep-permawebos` (RSA-OAEP/SHA-256 labelled
  `permawebos:dapp-oaep:v1:odysee-private-v1`), `rsa-oaep` for Wander, or
  `ecies-secp256k1` (PermawebOS ECIES-secp256k1 v1) for a secp256k1 account.
  The browser holds no private key, there is no private-playlist or WeaveMail
  HTTP device, and no plaintext or content key is sent to the node.
- The generic `reference@1.0` init commitment remains the playlist's stable
  route. Reference messages bind `playlist-owner` to their exact verified
  committer. Discovery is owner-scoped, and readers verify the exact reference
  and ciphertext commitments before the browser opens the snapshot.
- Making a private playlist public writes a plaintext
  `odysee-playlist@1.0` snapshot and advances the existing reference. The UI
  requires explicit irreversible confirmation. Public-to-private is rejected
  because an immutable public snapshot cannot be made secret.
- Queue, Watch Later, Favorites, and failed-save recovery drafts remain local.
- Owner deletion advances the reference to a metadata-free terminal marker;
  it does not expose private titles/items or erase ciphertext history. See
  [playlist deletion](playlist-deletion.md).

## Consequences

Private playlist contents remain confidential at rest and across ordinary
query/index paths while preserving the same append-only history and stable URL
model as public playlists. A public conversion does not create a second
playlist identity, and no private key, unwrapped content key, or plaintext
enters public storage. Anyone can observe that the owner has a reference and
encrypted snapshot, but only the owner wallet can recover its contents. Because
identity and recipient key are the same wallet, recovery follows the account:
clearing browser data loses nothing once the owner signs in again, and any
device where the wallet holds the account opens the same snapshots. No node
operator and no page script holds the private key. Snapshots sealed to a beta
Gateway key before self-custody are opened only by the separate migration.
Experimental snapshots created on this branch before this format are
intentionally rejected; they are test data, not a supported persisted format.
