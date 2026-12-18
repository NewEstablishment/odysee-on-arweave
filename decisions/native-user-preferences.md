# Decision: private preferences use encrypted snapshots and generic references

## Issue

User settings need a stable, reloadable head without making private values
public, restoring wallet sync, or turning an index into mutable authority. A
plain committed message would expose settings. An application device that owns
storage and revisions would also violate the generic-write architecture.

## Decision

- The persisted value is a wallet-signed immutable
  `odysee-preferences@1.0` snapshot written as in
  [stock writes](stock-writes.md#where-a-write-goes).
- Snapshot payloads contain only a `weavemail@1.0` envelope (ciphertext,
  wrapped content key, IV and tag), its owner and update time. Preference
  plaintext and wallet material are never committed.
- The pinned generic `reference@1.0` init commitment is the stable preference
  identity. A successful update writes a new snapshot and a strictly newer
  same-owner set message. Earlier snapshots remain exactly readable.
- Readers use `query@1.0` only for reference locators, hydrate and verify every
  exact message, derive authority from commitment committers, and reject
  foreign writers, foreign-owned snapshots, stale updates, and ambiguous
  equal-time updates. If one owner has duplicate init messages, the oldest
  timestamp and then lowest message ID chooses the canonical root.
- The browser encrypts and decrypts exactly as for
  [private playlists](private-playlists.md): the shared WeaveMail primitives,
  sealed to the owner's public key and opened by the owner's wallet. No
  device sees preference plaintext (12 Dec: an
  "encrypted bundle on Arweave, the weavemail way"; nodes serve data).
- The frontend keeps one SDK-shaped `preference_get` / `preference_set`
  integration. When HyperBEAM is configured it does not fall back to the
  legacy daemon on native errors.
- Application startup first proves that the wallet's account committed the exact
  active profile, establishes a native Redux user, and immediately hydrates
  shared preferences. Native Retry repeats that read rather than invoking
  legacy wallet sync.
- Snapshot and reference writes are acknowledged by exact commitment/owner
  readback. The query listener is eventually consistent, so discovery of the
  just-written reference is not part of the synchronous save transaction.
- After a successful write, unavailable exact readback is retried at most three
  times (250 ms and 750 ms between attempts). Only reads retry; no snapshot or
  reference is re-posted by this recovery. Every attempt still verifies the
  exact commitment; returned owner, timestamp and reference target must match.
  Exhaustion remains a failed acknowledgement, not assumed success.
- Native shared preferences deliberately contain only settings, tags, welcome
  state, analytics sharing choice, and announcement state. Native follows are
  authoritative for subscriptions, moderation owns blocked state, and local
  drafts/private collections remain local; the preference blob must not shadow
  those domains.

## Consequences

Preference contents are private at rest in public message stores and in
transit to the node, while their history and current-head movement remain
append-only and auditable. Recovery follows the wallet: any device where it
holds the account opens the settings, and the page never holds the key.
