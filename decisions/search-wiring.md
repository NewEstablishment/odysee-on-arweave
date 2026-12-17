# Wire the store index into the candidate

The [scale decision](search-scale.md) supersedes the temporary dual
device arrangement below. Only `search-index@1.0` remains packaged.

## Task and evidence before implementation

Serve the [26 request shapes](../docs/search-requests.md) on stock v0.11.1
without a running search service, uploader process, shared table, global
lock or modified browser. Keep the generic device useful on other nodes.
The launcher is the cutover boundary in this round. The actual page
request migration, operator deployment, public uploads, external source
reads and a new 44M benchmark are outside this change.

The snapshot contains 649,090 distinct imported outpoints, including
34,715 missing release times and 37,685 missing durations. The active
index also holds comments, other cache writes and native projections.
Copying that entire index would import the existing admission defect.
The release time of a claim and its importer's fallback sort time differ
precisely on those missing rows. Preserve absence for range evaluation.

## Choices

1. **Keep the candidate name.** Use `search-index@1.0/query` for the
   migration. Disable the old Meilisearch path in the launcher. Replacing
   the old query parser with an interpreter for Meilisearch expressions
   would preserve the existing silent filter loss. Use literal scalar
   fields and bounded groups with explicit inclusion, exclusion and
   time comparisons. Bind every predicate, sort and generation to the
   continuation. Document all differences per request before coding.
2. **Intersect groups before top K.** Keep the original fast conjunctive
   reader. For alternatives, exclusions, ordered ranges, phrases and
   alternative sorts, combine posting masks inside each existing 16,384
   row window. A date restriction can binary search the same ordered
   rows. Extra columns store duration and amount. Keep normalized word
   sequences for exact phrase verification on configured images only.
   A lexically ordered term dictionary permits bounded last-token
   completion. Explicit any-word ranking serves tag-plus-title queries
   without weakening the AND default. Broad expansions or expensive exact
   checks must return an error, never an incomplete top K. Per-branch
   top K followed by exclusions would lose results and misplace cursors.
3. **Select before analyzing.** The operator supplies admission rules and
   a field list. Verify the selected commitment, including unsigned LBRY
   commitments in the cache hook. Keep the application projection separate
   from tokenization and ranking, packaged by Forge. Only upload metadata
   from an owned version and verified channel attribution are eligible.
   Ignore field names in configured text mode. A trusted offline importer
   may project historical locators from the frozen operator export. It
   cannot claim to have verified transaction bytes from those columns.
   The serving hook must independently require the commitment. A bare
   claim-name or an asserted owner is insufficient.
4. **Immutable changes.** Avoid a read-modify-write head that can lose
   concurrent children. Publish postings and immutable metadata before
   making a revision visible. Keep a bounded append-only per-root list.
   Resolve same-owner, contiguous, root-bound children, merge defined
   metadata and stop at ambiguous branches. Check visibility inside the
   collector before a hit consumes a result slot. A delete hides a chain
   without removing evidence. Keep legacy generations immutable and
   separate from native roots. Support an operator withdrawal via the
   writable store. Neither projection nor the index grants read authority.
5. **Rank live postings by impact.** The original reader issues at least
   one read per matching vector. Add impact ordering to live word keys.
   The upper bound of unseen postings can end a ranked read early, with
   the date and locator tie-break in the key. Keep the date path for
   listings. Long intersections, deep pages and heavily withdrawn terms
   still share the fixed budget. A background freezer would introduce a
   worker lifecycle and a write cutover protocol. Use immutable writes
   and measured limits instead.
6. **Measure independently.** Run the previous reader and candidate on
   the same ordered real records. Interleave cases three times, record
   load, compare IDs, hit order and explicit refusals. Sample real filters
   with a fixed seed. Use a raw-record scan to separate correct differences
   from index defects and compare all request shapes with the local
   Meilisearch via read-only requests. Exercise real signed writes and
   HTTP continuation on the launcher with a local held bundler.

## Second review pass

The runner precludes another agent. A separate pass through the SDK
mapper, Lua path and stock hook changed the design in four places.
The global picker currently checks a channel after fetching twenty hits,
so give the next page a server-side channel predicate. A related query
would often find nothing under strict AND, so allow explicit any-word
ranking. The hook's signed IDs omit LBRY evidence, so inspect unsigned
IDs separately. Multiple signatures over equivalent edits are aliases,
so conflict detection must compare semantic versions. Membership in a
second, frozen generation must also prevent a warmed outpoint from taking
a live slot.

## Changes after measurement

* The broad Shorts query initially exhausted the shared read allowance
  while loading both columns of every candidate group. Read duration
  first and defer locators until score and duration qualify. The same
  request now fits without raising the limit.
* Complete walks exposed leading whitespace in exported tags. Trim it
  on both sides of matching. A bare host path in a description also
  survived URI removal. Include that form and rebuild from the same
  export. The [second comparison](../docs/search-parity.md) has no
  missing or extra listing IDs in the legacy cohort.
* The first launcher inherited the kernel's remote source and match
  stores. Their offset lookups appeared in the node log. The local
  verification option now selects only local LMDB for both roles.
  Leave the application's ordinary source stack available outside
  that test configuration.
* Literal Meilisearch pages can violate the requested time order. Keep
  explicit order and a stable locator tie-break. Compare complete sets
  separately from the old first-page order. No UI code is changed here.
* Keep the higher disk cost of a second live order. On the measured
  data it eliminates refusal at the old threshold. Deep queries and
  many hidden rows remain subject to the same explicit refusal. A
  version directory is bounded at 128 entries. Replaying missing
  ancestors in order is an operator action until the kernel supplies
  durable hook delivery.

## Make the device reusable (round 3)

Keep the page request and reply contract at `9748f08`. Remove the packaged
application helper. The operator owns the input schema. A node with no
admission list keeps the signed, public keys-and-values walk. The browser,
kernel and other devices are outside this change.

| Rule | Decision and reason |
| --- | --- |
| Admission | Match the selected commitment and its own committed fields. Allow a list of literal alternatives for a field and require nonempty root fields. This covers categories and both kinds of outpoint without a device callback. |
| Native fields | Select source names for text, exact facets and the three existing numeric columns. Allow a destination to read the first present source in order. Restrict list decoding to named list fields. Supply the root ID under a named facet after selection so a signed body cannot choose its identity. |
| Derived values | Have the writer sign media kind and the mature flag. Stream type and zero fee are fixed for this cohort and can be bound as literal values. Do not add transforms or a predicate language. A signed flag is a publisher assertion. |
| Revisions | Name the root, predecessor, number and optional predecessor alias. Match edit and delete markers, require equal bound fields, merge only named editable fields and compare only the configured change for equivalence. Keep the immutable directory, owner, fork, gap, publication and work bounds. An edit cannot supply a replacement for the original media. |
| Attribution | Name the reference, the required facts on its selected commitment and dependent fields to suppress on failure. Check the exact referenced ID and signer locally. A missing profile must never suppress discovery of the rest of the document. |
| Legacy | A fixed operator AO-Core path takes only the selected message after proof admission. The existing store device can construct an outpoint and flatten nested, media-dependent values. Expressing that in a field map would require concatenation, branching and dynamic paths. Return a locator with the document. The generic writer checks image membership before publishing. |
| Locality | Restrict the hook at entry, including decoding, link and reference reads, to locally scoped stores. Do not inherit remote match stores. Use an isolated resolution with no result caching for the configured projection. Trust the node operator to select a local, pure device. Never dispatch on a field of the indexed message. |

### Separate review before implementation

A second pass found that the old hook already scopes options after matching
a rule. Move the boundary earlier and exercise the ordinary default stores.
A strict list of destinations must exclude a writer's unconfigured aliases
and numeric fields. Treat a missing root differently from a malformed one.
Use another schema in tests, including renaming every revision field, so
that surviving application defaults cannot make the candidate tests pass.
Retain the real committed transaction test and measure cache writes with
and without the hook for both implementations. Rebuild the frozen image,
repeat the independent scan and all HTTP walks, and sample only the serving
process during writes naming an absent reference. Keep the node-only check
separate from building a browser manifest.

### Review of the configured writer

Bind a published chain to the signer and the exact admission rule. A
second policy on the same node could otherwise supply different edit
semantics for the same key. Explicit initial conditions prevent a deleted
state or an edit-only kind from being admitted as a root. This changes
the private metadata format. Start with an empty writable tail and
replay signed roots and revisions in order when changing the rule.
An additional test damages a signed reference in an isolated local
store. The signer field survives but the verified reference must fail.

A mixed-encoding check caught a real difference from the old projection.
An integer creation time and the same decimal tag compared unequal.
Canonicalize decimal sources of the three numeric columns before binding
and comparing versions. The guard first reproduced the rejected edit.
It now checks both acceptance of an equivalent decimal and rejection of
an actual timestamp change. The [evidence](../docs/search-parity.md#configured-hook)
uses the corrected build. Native signed facets and the exact request
contract are described in the [device guide](../docs/search-index.md).
