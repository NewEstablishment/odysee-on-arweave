# Native upload revisions and search projection

Native upload create/edit/delete remains ordinary wallet-signed writes
([stock writes](stock-writes.md#where-a-write-goes)).
No upload write, revision, or search-proxy device is introduced.

## State and identity

New edits contain complete editable metadata snapshots, including tags,
languages and explicit empty strings/lists. The writer merges unspecified
fields from the verified effective state. Older sparse revisions remain
readable by applying their defined fields in chain order. Media ID, creation
name/time and owner/channel binding stay anchored to the root.

New predecessors are exact immutable message IDs. Existing UUID version
references remain readable using query to locate and verify their messages.
The frontend serializes saves per node/owner/root with Web Locks across tabs
where supported. Persisted version-ID hints cover query lag; every hint is
exact-read and verified, so browser storage cannot grant authority. Conflicting
valid children stop discovery at the last unambiguous state and block further
saves; they are never resolved by taking the largest claimed revision.

Friendly `name#root-id` links and name discovery resolve current state. Explicit
`immutable_<ID>` routes read that version, including prior playlist items.
Tombstones remove an upload from current discovery; immutable history/media
remain addressable. Deletion is not access revocation or byte erasure.

## Search ownership

The node's [policy](../config.json) binds the generic
[`search-index@1.0` cache hook](../docs/search-index.md#operator-policy)
to signed uploads. Channel attribution requires a local profile verified
under the same owner. The searchable version has its own immutable ID.
Search keeps a stable root filter and uses the published revision chain
to select a tip before admitting hits to a ranked page. Replay verified
writes in ancestry order after interrupted or out-of-order delivery.

Channel and Following requests use the same frozen and writable stores
with server-side filters, sort and cursors. Owner-library enumeration
uses exact query plus verified projection.

## Validation

Use the [search checks](../scripts/search/README.md) for device behavior.
The browser revision tests cover metadata, clears, serialization,
equivalent commitments, foreign versions and forks.

The Playwright `tests/specs/native/hyperbeam-upload-revisions.spec.ts` checks
the actual manifest editor, metadata clearing, reload and exact root/revision
history. Set `HYPERBEAM_MANIFEST_URL` to an isolated published manifest.

2026-09-09 local results: frontend contracts, TypeScript, formatting/lint
(six pre-existing warnings), static manifest build, backend compile and all
357 device/core tests passed. The live upload/search lifecycle and cookie
comments/reactions/playlists/subscriptions/preferences checks passed. Chromium
confirmed title edit, description clear, tag/language preservation, refresh,
and exact original history. The separate EUnit run timed out while
initializing the volatile store and must not be counted as passing.

## Acceptance limits

Recovery requires replay from verified messages. Switching images and
tails requires a coordinated cut. See [maintenance](../docs/search-index.md#replacements-withdrawals-and-maintenance).
Cross-device simultaneous writers and ambiguous/lost write responses still need
a recovery UX; conflicting chains fail closed, with no automatic merge.
Delayed-index serialization has a deterministic regression, not a full network
chaos or multi-browser acceptance test. Mixed historical/native Following and
playlist rendering still need a populated historical-node rehearsal.
Legacy `has_source`/`has_no_source` search facets are not added: the existing
historical index lacks that authoritative field. Do not filter existing legacy
documents against a native-only facet and silently hide them.
