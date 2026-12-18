# Native committed messages: the envelope contract

Every native feature (uploads, comments, reactions, subscriptions,
playlists) is built from generic committed messages written with
`POST /~message@1.0/commit` and discovered with `~query@1.0`. There are
no app devices (see `decisions/store-first-no-app-devices.md`) and no
mutable state: each state is a signed item, and what changes is a stock
`reference@1.0` that names the current item. A change writes a new item and
a `set`; the page selects the head with the device's own rules
(`ui/util/nativeReferences.ts`).

## Envelope fields

Written kebab-case on the wire.

| Field | Meaning |
|---|---|
| `schema` | The family tag, e.g. `odysee-reaction@1.0`. The query selector. |
| `type` | The kind of item within the family, e.g. `reaction`, `follows`, `comment-controls`. |
| `signature-scope` | The signing domain, where a family has one, e.g. `native-playlist-v1`. |

## References

An init (`device: reference@1.0`, `reference-value`, `timestamp`) names the
first item; its ID is the stable identity and its signer the only authority.
A `set` (`reference-id`, `reference-value`, `timestamp`) signed by that
authority moves the head; the newest timestamp wins, ties go to the earliest
in discovery order. Removal is a set to a tombstone or to an item that says
"none". Where the page finds a reference by what it is about rather than by
its ID, the init also carries `reference-type` and the family's keys, which
`~query@1.0/only` matches.

| Family | Reference |
|---|---|
| `odysee-reaction@1.0` | One per reactor, target and subject; init keys `reference-type: odysee-reaction`, `target`, `subject`; a clear is a set to a `reaction: none` item |
| `odysee-subscription@1.0` | One per account, its value the follow list (JSON body); init keys `reference-type: odysee-follows`, `profile-id` |
| `odysee-comment-control@1.0` | One per content owner and content for the `hidden`, `pinned` and `hearted` lists (`type: comment-controls`; init keys `reference-type: odysee-comment-controls`, `target`), and one per owner for channel blocks (`type: comment-blocks`; init keys `reference-type: odysee-comment-blocks`, `content-owner`) |
| `odysee-playlist@1.0` | One per playlist; init keys `reference-type: odysee-playlist`, `profile-id`; every save is a new snapshot and a set |
| `odysee-private-playlist@1.0` | The same playlist reference, its snapshots owner-bound ciphertext |
| uploads | An ANS-110 item per version, named by a reference whose init ID is the upload's; an edit sets it to a new item, a delete to a tombstone |
| channels | A `type: channel` profile item per version, named by a reference whose init ID is the channel's |
| `odysee-comment@1.0` | A comment item per version, named by a reference whose init ID is the comment's; a delete sets a tombstone |

## Identity and verification

The committer is the account's wallet; readers verify the
commitment (`hb_message` semantics via the node) and trust only committed
keys. `owner` in projections is always the verified signer's address, never a
self-declared field: base64url(SHA-256(owner)) for an RSA item, and
base64url(SHA-256(compressed key)) for a secp256k1 one (`ownerAddress`), whose
node committer is a `did:pkh` label.

Private playlist snapshots contain a `weavemail@1.0` envelope only: ciphertext,
a wrapped random AES-256-GCM key and its `key-wrap` scheme, IV, and
authentication tag. Their
decrypted payload uses the ordinary playlist fields under the separate
`odysee-private-playlist-payload@1.0` signing domain. The browser performs
encryption and decryption with the shared WeaveMail primitives, sealed to the
verified owner's public key and opened by the owner's wallet. The node
only commits and serves the generic ciphertext and reference messages; no
private-playlist or WeaveMail HTTP device participates.
