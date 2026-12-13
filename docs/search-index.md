# Store-backed search candidate

The opt-in Forge device `search-index@1.0` runs in a stock node. Its
reader and cache-write handler only use ordinary store operations. The
[decision](../decisions/search-engine.md) records the survey, design review
and targets. The [results](search-index-results.md) include the 44M runs
and the prototype comparison. See the [measurement guide](../scripts/search/README.md) for
the real-data loader, generator, offline builder, independent oracle and
local ARLMDB rehearsal.

## Wiring a node

Start from a node whose signed cache writes are **public and eligible
for indexing**. Installing this hook indiscriminately on a production
account node would expose terms from unrelated messages and could surface
superseded uploads. The production app still uses its verified projection
and Meilisearch.

Build an image in a fresh directory. Stop the builder, then configure the
frozen image below the same node's writable tail. Include the ordinary
source store in the node configuration and preserve any required existing
hooks. In a stock JSON configuration the store module needs its atom type.

```json
{
  "search-index-segments": [
    {
      "store-module": "hb_store_lmdb",
      "ao-types": "atom=(\"store-module\")",
      "name": "/path/to/closed-image",
      "read-only": true
    }
  ],
  "search-index-store": {
    "store-module": "hb_store_lmdb",
    "ao-types": "atom=(\"store-module\")",
    "name": "/path/to/writable-tail"
  },
  "on": {
    "cache-write": [{"device": "search-index@1.0", "path": "index"}]
  }
}
```

Use one writer store and up to 16 disjoint frozen segments. The device
queries them explicitly. Passing them as a single fallback list would
lose hits in later stores. A missing write store disables the hook.
Only the kernel-marked cache hook can call `index`. Each signed locator
gets its own posting keys and then one document vector. Repeat writes
to an immutable ID are idempotent. The committer on its selected
commitment supplies the signer filter. Search is discovery only.
Hydrate and verify each immutable object in returned order.

## Request and ordering

```text
GET /~search-index@1.0/query?q=green+tea&tag=drinks&limit=20
GET /~search-index@1.0/query?channel=CaseSensitive&sort=newest
```

All words and all supplied fields must match. Supply at most one
`channel`, `tag`, `type` and `signer`. Channel and signer preserve case.
Tag and type use compatibility normalization and case folding. Tags match
whole values. Top-level `channel-id` and `tags` also produce the channel
and tag predicates. The generic device has no knowledge of claim types,
uploader identity policies, exclusion lists or channel groups.

An empty `q` with filters lists newest first. A query without words or
filters has no hits. Punctuation alone also has no hits. Text defaults to
`sort=relevance`. With `sort=newest` scores are zero. The stable tie-break
is descending Unix seconds, then ascending locator bytes. Missing or
invalid `timestamp` sorts as zero. The timestamp is caller-supplied. Only
use a trusted source projection if chronology matters.

The answer contains parallel `ids` and integer `scores`. Scores make
ordering inspectable within a query. A physical segment label would have
no authority and would become stale on rotation. For a full page, pass
`cursor` unchanged on the next request, preserving the same predicates
and sort. The last full page can be followed by an empty page. The
base64url cursor binds the ordering key, predicates and frozen generation
IDs. It grants no authority. New live rows can appear after
the cut. There is no snapshot across requests.

## Analysis and scoring

Index public binary keys and text values, including nested maps and lists.
Skip protocol commitments, private keys, common credential fields, typed
numbers and malformed text. Binary numbers and dates in prose contribute
tokens, including years. Typed timestamps control order. NFKC precedes
Unicode case folding. Runs contain letters, numbers and marks, with
hyphen and underscore split after whole-run identifier detection. Tokens
are 2–64 UTF-8 bytes. A contiguous CJK or other unsegmented run is one
term. There is no dictionary segmentation or substring matching. A
43-byte URL-safe run or a URL-safe run of at least 32 bytes with a
16-character alphanumeric stretch is omitted. This catches ordinary
digest and ID forms and can discard long natural slugs. It is no secret
detector.

Public field names contribute matches at impact zero. Text occurrences
count one, title occurrences two, and frequency saturates at eight.
For at least four distinct value words, impact is
`floor(384 × tf / (96 × tf + 96 + max(96, distinct)))`. Otherwise it is
zero, even for repeated words. This limits the advantage of short planted
messages. It cannot establish quality, authorship or freshness. Filters
contribute no points. Each matching query word contributes
`(impact + 1) × max(1, round(256 × ln((N + 1) / (df + 0.5))))`.
The frozen segments supply both population and frequencies, shared with
the live tail. A live-only node therefore weights all words equally.
Refresh the frozen corpus to recalibrate.

## Bounds and failures

* Per message, visit at most 1,024 fields or list items, 12 levels and
  32 local linked values. Skip maps above 1,024 keys, fields above 128
  bytes and individual values that exceed the remaining 64 KiB text
  allowance. A large body can be skipped while a small title survives.
  Keep up to 1,000 distinct value words, 1,000 key words, 128 exact
  fields and the signer. For tag and type, the 128-byte maximum also
  applies after normalization.
* The query accepts 2,048 text bytes, 16 words before deduplication,
  four exact fields, a 192-byte cursor and a limit of 1–100 (default 20).
  Malformed scalars, unsupported sort, `offset`, `filter` and invalid
  continuations give 400. The device does not dereference parameters.
* All stores share 16,384 read or list attempts, 96 MiB of returned data
  and 16 million candidate slots. A sparse driver charges its entry
  count and a competitive nonempty bitmap lane charges 64. Decoding
  and rejecting empty lanes is bounded by the byte and call caps.
  Each live list requests at most 128 rows. The node can lower
  `search-index-max-calls`. Exhaustion returns 422
  `query-budget-exceeded` without a partial page. An incomplete configured
  segment or missing required leaf or locator returns 503
  `index-unavailable`. A missing term root means no matches. The format
  assumes trusted, intact stores. The bounds do not include work inside a
  backend, storage I/O latency or AO-Core request decoding.
* Ranked live queries can read every matching vector. Rotate before a
  popular term can exhaust the shared budget. Date scans stop after the
  requested page. A signed write does not look up frozen segments.

## Building, recovery and rotation

Call `dev_search_index_build:build(Store, Scratch, N, Source, Workers)`
on a started, empty store with a fresh scratch path. One owner controls
the build. The callback takes a zero-based offset and count and returns
that many `{-UnixSeconds, Locator, Terms}` tuples in strictly increasing
time-key and locator order. Supply each immutable locator once. Locators
are 1–96 bytes. Terms are the output of
`dev_search_index_text:document(PublicMessage, #{})` with any verified
signer added separately, or distinct equivalent term and impact pairs.
Resolve any source links at the importer. The input producer owns sorting
and can serve windows concurrently.

At most 16 workers invert windows of 16,384 rows. A term's entire spelling
survives the hash into one of 256 disposable merge runs. At most four
reducers read one partition each. Exceeding 256 MiB in one partition
aborts the generation. Erlang heap overhead is additional.
Split unusually skewed inputs into more segments. Temporary files exist
only in the offline builder. The serving image needs no auxiliary files
beyond the chosen store.

A building marker precedes data. Flush all data before publishing a
generation and flush again before switching readers. A crash leaves a
disposable incomplete generation or a complete closed image. Never open
a live LMDB environment as a read-only image concurrently. LMDB batch
writes can span transactions. Live posting keys precede a publication
record. Unpublished candidates are ignored and each hit is checked against
its record. A crash or failure between source writes, hook execution and
durable flush requires replay from the authoritative source. No
cross-store atomicity or automatic recovery worker is assumed.

There is no delete. To merge or withdraw records, cut over writes to a
fresh tail, retain the old data until its replacement is ready, replay
the authorized rows up to the cut into a new frozen generation, catch up
new writes and switch readers. Coordinate the cut outside the device
or pause writes during it. Reissue searches after generation changes.
A revision is a different immutable ID. Only a verified projection can
choose which versions belong in a serving generation.

The window format and static reads are reusable for a sharded corpus.
One builder accepts at most 50 million rows. The present 16-segment reader,
query budget and local DF calculation do not cover billions of objects.
That would require hierarchical routing and pruning, coordinated document
frequencies, generation-aware cursors and a way to bound remote page reads
across shards. This candidate has no distributed coordinator.

## What a frontend migration requires

Line references are relative to `odysee-frontend/ui/` at the candidate's
base commit. No frontend code or production routing changed.

| Call site | Change required |
| --- | --- |
| `util/hyperbeam.ts:150,3115–3143` | Change the device target for eligible calls, preserve the exact claim-ID shortcut and homepage projection, carry a cursor per predicate set in place of page offsets and use the returned continuation. Keep ordered immutable hydration. |
| `util/hyperbeam.ts:3406–3436` | Return continuation metadata alongside IDs. Allow blank text with fields, send scalar sort and exact predicates, cap the requested size at 100 and retain outpoint canonicalization. The current decoder already understands `ids`. Treat 400, 422 and 503 distinctly from an empty page. |
| `util/hyperbeamSearch.ts:1,19,53,81` | Replace filter expressions, offset and sort arrays with the new request type. Map exact channel, tag, type and signer, plus descending time. |
| `redux/actions/search.ts:173–181` | Key continuation state by normalized search and options, clear it on changes, and remove reliance on quoted phrase syntax until the engine supports phrases. |
| `page/claim/internal/claimPageComponent/internal/channelPage/tabs/contentTab/internal/searchResults.tsx:137–139` | Pass the selected channel and the previous continuation to the integration layer. |
| `effects/use-search.ts:21` and `page/claim/internal/claimPageComponent/internal/channelPage/tabs/homeTab/internal/homeTabSection/view.tsx:180` | Adapt first-page ID consumers to the new response shape. |

A direct production switch would drop behavior. Multi-channel Following,
OR groups, language, price, mature-content policy, media type, date and
duration ranges, exclusions, alternative sorts, unrestricted empty
listings and typo/phrase semantics require server-side equivalents. The
verified current-upload projection must also be preserved. Never silently
discard constraints or post-filter a ranked page in React.

## Upstream requests against v0.11.1

* `core/store/hb_store.erl:370–401` and
  `core/store/hb_store_lmdb.erl:171–216` could expose exact point reads
  without subtree fallback and ordered multi-get with per-key misses.
  A top-20 page currently issues up to twenty final locator reads per
  segment even when several winners share a group.
* `core/store/hb_store_lmdb.erl:131–146,388–405` and
  `elmdb/native/elmdb_nif/src/lib.rs:1350–1384` need a documented
  visibility and commit-order contract for multi-key publication. A
  stock compact-copy operation for a closed snapshot would avoid
  publishing LMDB free pages.
* `core/resolver/hb_cache.erl:696–715` could expose an explicit replay
  position and retry result for cache-write hooks. The source can be
  accepted before the index hook runs.
* `core/store/hb_store_arlmdb.erl:271–276,687–704` could push the list
  range into tree traversal and accept an offline image origin for
  testing. The frozen reader only needs point reads.
* `core/resolver/hb_link.erl:104` needs a documented literal-string
  representation for public data beginning with a link prefix. The
  prototype replay encountered two such strings in the first 100k.
* `core/lib/ar_wallet.erl:103–149` starts a pool that spawns background
  key generators. Investigate draining outstanding workers at shutdown.
  The raw 10M HTTP VM faulted in OpenSSL RSA generation after the final
  response. The trace alone does not establish a pool lifecycle bug.
