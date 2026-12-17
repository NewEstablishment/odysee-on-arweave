# Store-backed search candidate

The opt-in Forge device `search-index@1.0` runs in a stock node. It
indexes every committed message with one fixed projection. No key is
named in code or configuration. Its reader and cache-write handler only
use ordinary store operations. The
[decision](../decisions/search-engine.md) records the survey, design review
and targets. Format 6 at [44 million](search-format6.md) and
[two million](search-fields.md), the [earlier 44M builds](search-format4.md),
[HTTP requests](search-suggestions.md) and the [original prototype
comparison](search-index-results.md#prototype-comparison-at-100k) were
measured before the generic projection. See the
[measurement guide](../scripts/search/README.md) for the real-data loader,
offline builder, independent oracle and local ARLMDB rehearsal.

## Wiring a node

The launcher serves `search-index@1.0` for discovery. Use the
[page contract](#page-request-contract) for new callers. See the [caller inventory](search-requests.md) and the
[historical comparison](search-parity.md). The [wiring decision](../decisions/search-wiring.md)
records the cutover.

Build the image and start the candidate as in the
[measurement guide](../scripts/search/README.md). Supply an absolute
`CANDIDATE_SEARCH_IMAGE` directory. The checked-in configuration
installs both index hooks and a writable tail, so a direct node start
can search new writes without an image. The launcher adds the read-only
legacy segment. A fresh `search-tail` belongs to the node's own runtime
directory. A test can set `CANDIDATE_LOCAL_STORES=1` to use local source
and match stores too. This excludes remote hydration. The normal
configuration retains the stock source stores.

The hook indexes every committed message the node caches, from any
committer. Install it only on a node whose cache holds public messages.
The following is the complete store wiring. Keep the ordinary source
stores and other hooks. The store module needs its atom type in a stock
JSON configuration.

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
lose hits in later stores. A missing or remote write store disables the hook.
A segment marked remote is still read by queries. The hook's local
scope applies to indexing only. Use local segments for a node that
must never fetch during a query.

Only the kernel-marked cache hook can call `index`. It names a message
by its signed commitment IDs, or by its other commitment IDs if no
commitment names a committer. Each ID is a document with the same terms
plus the committer of that commitment as `signer`. The message is
projected once for all of its IDs. A value the cache writes separately,
such as a nested map or list, has no commitment and is not a document.
The tail orders a document by the Unix second it was first indexed.
Writing an indexed ID again changes nothing. Search is discovery only.
Hydrate and verify each immutable object in returned order.

Leave `http-extra-opts` → `cache-control` at the stock default `[]`.
Forcing `["always"]` serves stale results after writes. It overrides the
client header and can satisfy a request before this device runs. The stock
default returned the new result on the same request after a write.

### Operator policy

There is none. The node chooses stores, not analysis. The device reads
three search options: `search-index-store` for the writable tail,
`search-index-segments` for frozen images and `search-index-max-calls`
to lower the read budget. The [checked-in configuration](../config.json)
sets only the first. The hook and the offline builder apply the same
[projection](#analysis-and-scoring) on every node. No option selects
text fields, weights, exact fields, a date field, numeric columns,
folding, admission, revisions or withdrawals. The device does not read
the earlier keys `search-index-admit`, `search-index-fields`,
`search-index-weights`, `search-index-date`, `search-index-numbers`,
`search-index-fold`, `search-index-flat`, `search-index-filters` or
`search-index-withdrawals`. Keys in a request or an indexed message
cannot choose a path or a store.

### What the page writes

The device reads no particular key. The page's
[filters](search-requests.md) name keys that its own uploads sign. Each
version of an upload is a signed ANS-110 item with its metadata as text
tags. A stock `reference@1.0` init names the first item; an edit sets the
reference to a new item. Every version is a hit. The page resolves each
hit to its reference's head, shows it once and applies the request's
filters to the head. A delete sets the reference to a tombstone, and a
reference whose head is a tombstone is not shown. Sign these two fields
on every item.

| Field | Value |
| --- | --- |
| `media` | The lowercase MIME major type before the slash, such as `video`, `audio`, `image` or `text`. |
| `nsfw` | `1` if any tag after trimming and case folding equals `nsfw` or `mature`, otherwise `0`. |

Each tag is a `Topic:<tag>` key and each language a `Language:<code>`
key, URI-encoded with `.` as `%2E`, whose value is the tag or code; no
field holds a list. The page excludes `nsfw` `1` and the media types a
caller did not select. An integer and a text tag with the same digits
are the same exact value. Each signed message is its own document. The
index keeps no revision chain, root filter or deletion state.

## Page request contract

Call `/~search-index@1.0/query`. Send `where`, `any` and `not` as JSON
**strings** so AO-Core never interprets a list as links or node options.
A structured body may send them as maps. Use POST for long selections.
URL-encode the values for GET. Send `Accept: application/json`,
`Accept-Bundle: true` and `Cache-Control: no-cache, no-store`. For POST
set `Content-Type: application/json`. Without bundling the response can
contain AO links in place of the arrays. A successful bundled response
has ordered `ids`, parallel `scores` and an optional `cursor`. Ignore
transport commitments when decoding those fields.

```json
{
  "q": "tea",
  "where": "{\"signing-channel-id\":[\"5398cff749ced5cfdea824dfbff0387ded22261b\",\"4ee9cc3161a008336aca63df9c70d36b557d7f54\"]}",
  "any": "[{\"languages\":\"en\",\"language:en\":\"en\"}]",
  "not": "{\"tags\":[\"mature\",\"nsfw\"],\"stream_type\":[\"audio\",\"image\",\"document\"]}",
  "sort": "newest",
  "until": 1781234567,
  "limit": 24
}
```

| Argument | Meaning |
| --- | --- |
| q | Text, up to 2,048 UTF-8 bytes and 16 parsed words. Omit for a listing. Text without a word finds nothing. |
| mode | All words by default. `any` scores the matching subset. `phrase` requires adjacent words in order within one value. `prefix` completes the last word and requires the preceding words. Use unquoted text with phrase mode. Every mode except `all` needs a word. |
| where | A JSON object of at most 64 keys and 128 KiB. Each key is any public key a message holds. Its value is one value or a nonempty array of alternatives. Every key must match one of its values. |
| any | One object of the `where` shape, or an array of at most 64. Each object needs one of its key and value pairs, whatever the key. Every object must match. |
| not | The `where` shape. A document holding any listed value is excluded. |
| signer | One committer address, top level only. `signer` inside `where` or `any` gives 400. Inside `not` it excludes that committer. |
| since and until | Integer Unix seconds, inclusive, on the [order time](#analysis-and-scoring). Either bound excludes documents with time zero. Convert >t to since=t+1, <t to until=t−1, equality to both. |
| sort | `relevance` by default with words, `newest` without. Also `oldest`. Relevance breaks ties by newest time, then ascending ID. |
| limit and cursor | 1–100 results, default 20. Repeat the same selection, including the original time bounds, with the opaque cursor. Reset on change. Use `ids` for ordered hydration and `scores` for diagnostics. A full page may be followed by an empty one. |

A value is a string, a number or a boolean. A number or boolean matches
its text, such as `4` or `true`. A string matches a whole value after
the NFKC normalization and case folding of words, so `Music` matches
`music`, but with no trimming. A key matches the key that
directly holds a value, at any depth. A list member, and a value under a
decimal key such as a list position or an output index, takes the key
above it. So `tags` matches `value/tags/1` and `claim-id` matches
`outputs/0/claim-id`. A key that looks like a parameter, such as `since`
or `not-blue`, is an ordinary key. Keys may be up to 128 bytes and
values up to 64 bytes, the longest value indexed. `where`, `any`, `not`
and `signer` share 2,048 values, counted before duplicates are removed.

Unknown parameters are ignored, including former ones such as `type`,
`channel`, `offset` and `min-duration`. There are no numeric ranges, no
order by a value and no prefix or substring match on a value. To require
two values of one key, send each as its own `any` object. Claim type,
duration, LBC fee and amount order have no message key. The page hides
those controls.

A 400 means invalid input: a malformed `where`, `any` or `not`, an empty
key or one the projection skips, an empty array, object or string,
`null`, a nested object, an unsupported sort or mode, or an invalid
cursor. A 422 means the exact result
exceeded a budget. Narrow the request. A 503 means unavailable index
data. None is an empty page. A caller must surface failures and never
retry without a constraint. A request without a word, `where`, `any`,
`not`, `signer`, `since` or `until` returns no results.

## Analysis and scoring

The hook and the offline builder project every message the same way, in
[the vocabulary module](../src/dev_search_index_text.erl). Walk every key
at every depth, including nested maps, lists and local links. Skip the
keys `commitments`, `ao-types`, `authorization`, `cookie`, `set-cookie`
and `token`, private keys and everything under them. Key names are never
words.

Human-readable text is a string value that is valid UTF-8 with no
control character other than tab, line feed and carriage return, that is
not a decimal number, and that is not opaque. An opaque value is one run
without whitespace of 16 or more hex digits, or of 32 or more characters
of the base64, base64url and hex alphabets with a digit among them. IDs,
hashes, keys and encoded blobs are opaque. Typed numbers, atoms and
booleans are not text.

Words come from text only. URIs are dropped first: a scheme, `www.` or
a domain followed by a path, up to the next Unicode whitespace,
including no-break spaces and line separators. NFKC precedes Unicode
case folding. Runs contain letters, numbers, marks, `_` and `-`. A run
that looks like an identifier is dropped: 32 or more characters of
`[a-z0-9_-]` that are 43 long or hold 16 letters or digits in a row, or
16 or more hex digits with a digit among them. The rest split at `-` and
`_` into words of 2–64 UTF-8 bytes. A contiguous CJK or other
unsegmented run is one word. There is no dictionary segmentation,
stemming or substring matching. The identifier rule can discard long
natural slugs. It is no secret detector.

Every scalar of at most 64 bytes is the exact term `<key>=<value>`. That
includes valid UTF-8 strings without control characters, opaque values
and decimal numbers, and numbers, atoms and booleans as text. An empty
string is not a term. `<key>` is the key that holds the value. A list
member, and a value under a decimal key, takes the key above it. The
value is compared after the normalization of words, and only if that
leaves at most 64 bytes. A `signer` key in a message makes no term. The
committer of the document's commitment is the term `signer=<address>`.
Every document also holds one term that matches any listing.

A frozen row's order time comes from the builder. The live tail uses the
Unix second at which it first indexed the message. No key of the message
sets the order. Zero means undated.

A word's frequency counts its occurrences and saturates at eight.
For at least four distinct words in the document, impact is
`floor(384 × tf / (96 × tf + 96 + max(96, distinct)))`. Otherwise it is
zero, even for repeated words. This limits the advantage of short planted
messages. It cannot establish quality, authorship or freshness. Exact
terms contribute no points. Each matching query word contributes
`(impact + 1) × max(1, round(256 × ln((N + 1) / (df + 0.5))))`.
The frozen segments supply both population and frequencies, shared with
the live tail. A live-only node therefore weights all words equally.
Refresh the frozen corpus to recalibrate.

### Quoted pairs

The reader checks adjacency within one value. In each frozen window of
16,384 records, a word present in at least 512 records qualifies for
an additional posting with each frequent word immediately following it.
Order matters. A repeated pair contributes one posting per record.
Every qualifying pair is indexed, including on long rows. The builder
spills a window's pair postings after 524,288 entries or a row with
more than 4,096 distinct qualifying pairs. Each of 32 temporary
partitions has an 8 MiB limit. A failed spill or merge leaves the
generation unpublished.

The reader checks both word frequencies in the window. If both qualify,
the ordered pair posting proves adjacency and a missing posting proves
absence. The original word frequencies determine relevance. Sparse
windows, the live tail and longer phrases still need position checks.

For relevance, the reader intersects the two words’ impact levels.
There are at most 16 combinations. It removes scores already consumed
by the cursor or unable to improve the page before charging a surviving
lane 64 slots. At the cursor score only later ordinals can win. Lower
scores remain eligible on both sides. The reader tries later ordinals
first to finish long ties quickly. Neither order discards a possible
winner from the other side.

Many possible matches outside the accelerated windows can exhaust the
same budget. A ranked page then gives 422. A date scan can stop only if
it can return a nonempty proven prefix. See the
[two-million sample](search-fields.md#quoted-pairs) and
[44-million walks and refusals](search-format6.md#quoted-pairs).

### Prefix suggestions

Tokenize first. Require every earlier word and at least one selected
completion of the last word. Select independently in each store before
applying any filter. Count distinct dictionary words starting with the
normalized stem, including the literal if present.

* At most 128 words in that store means use them all.
* Above 128, keep the literal when present. In a frozen image add the
  eight strictly longer words with the highest document frequency in
  that image. Break ties by ascending normalized UTF-8 bytes. In the
  live dictionary add the first eight strictly longer words in that
  byte order.
* Search the union of the selections in **every** store. A document
  matching only a rare, unselected completion of a broad stem cannot
  appear, even when the filter excludes all selected completions.
  Within that selection the results are exact.

For relevance count the alternatives once. Multiply the largest
matching impact plus one by the smallest inverse document weight among
the selected terms, using combined frozen frequencies. Add the ordinary
score of each distinct preceding term outside that selection. A preceding
term inside the selection is still required. Break ties by newest time,
then ascending ID. A live write can change selection without invalidating
an existing cursor. Continuations are positions, not snapshots.

## Bounds and failures

* Per message, visit at most 1,024 map entries or list items, 12 levels
  and 32 local linked values. Only `ao:` and `ni:///sha-256;` links to
  an ID are read. Skip maps above 1,024 keys, keys above 128 bytes,
  strings above 64 KiB and text that exceeds the remaining 64 KiB text
  allowance. A large body can be skipped while a small title survives.
  Keep up to 1,000 distinct words, 128 exact terms, the signer and the
  listing term. One walk serves every ID of the message. See the
  [measured costs of a signed write](search-format6.md#a-signed-write-with-the-generic-defaults)
  with the earlier walk.
* The query accepts 2,048 text bytes, 16 words before deduplication,
  64 keys in each object, 128 KiB in each of `where`, `any` and `not`,
  64 `any` objects, 2,048 values across `where`, `any`, `not` and
  `signer`, keys of 128 bytes, values of 64 bytes, a 192-byte
  cursor and a limit of 1–100 (default 20). Malformed values, an
  unsupported sort or mode, a cursor without a selection and invalid
  continuations give 400. The device does not dereference parameters.
* All stores share 16,384 read or list attempts, 96 MiB of returned data
  and 16 million candidate slots. A sparse driver charges its entry
  count and a competitive nonempty bitmap lane charges 64. Decoding
  and rejecting empty lanes is bounded by the byte and call caps.
  Each posting list requests 128 rows. Prefix expansion reads one extra
  key to detect overflow. The node can lower
  `search-index-max-calls`. A date-ordered phrase can yield a short
  page with a cursor when the final frozen store runs out of work.
  The reader keeps only hits from fully visited windows. In reverse
  order it drops the boundary date unless the entire tie is known.
  The proven count caps the merged page. Follow the cursor even when
  the page is shorter than the requested limit. If no such page can
  be proved, exhaustion returns 422 `query-budget-exceeded` without
  any IDs. An incomplete configured
  segment or missing required leaf or locator returns 503
  `index-unavailable`. A missing term root means no matches. The format
  assumes trusted, intact stores. The bounds do not include work inside a
  backend, storage I/O latency or AO-Core request decoding.
* Live words have a second impact-ordered posting key. The maximum
  possible remaining score, date and locator determine when to stop.
  One high-frequency word can finish in one list and K vector reads
  before visibility checks. Deep cursors, long intersections and
  excluded hits can still exhaust the budget. Dictionary breadth alone
  never triggers a refusal. No additional cache is used.

### Reproducing remaining refusals

Amount order and duration ranges no longer exist. The amount requests
that exhausted the budget on [format 4](search-format4.md) and
[format 6](search-format6.md#previous-heavy-requests) cannot be sent.
On format 6 the remaining first-page refusals were quoted pairs by
relevance: 132 of 1,024 sampled pairs returned 422, and 42 in each date
order. The [named walks](search-format6.md#named-walks) list examples
such as `if from`. The unfiltered phrase `in go` at **100 by relevance**
returned 422 on format 4 and 100 results in 3,691 calls on format 6.
Format 8 has not been measured at 44 million. A caller must show a
refusal and retain the requested filters.

```json
{"q":"if from","mode":"phrase","sort":"relevance","limit":20}
```

```json
{"q":"in go","mode":"phrase","sort":"relevance","limit":100}
```

## The legacy image

`scripts/search/search_legacy.erl` builds the frozen image from the
operator's Chainquery export. Each row becomes the message of the LBRY
transaction that holds its claim, with the claim under `outputs/<nout>`
and the node decoder's keys and value shapes for every field the export
has: `claim-id`, `claim-op`, `claim-name`, `claim-type` (`stream`,
`channel`, or `collection` for Chainquery's `claimlist`),
`signing-channel-id` and `value` with `title`, `description`,
`thumbnail/url`, `tags` and `languages`, and for streams `release_time`,
`stream_type`, `source` (`name`, `media_type`) and `image`, `video` or
`audio`. The export lacks the raw transaction, the claim's signature and
public key and some value fields (`author`, `license`, `license_url`,
`locations`, the source's `size`, `url` and hashes, a channel's `cover`,
`email` and `website_url`, a collection's `claims`); its `language` is
the first language subtag only (`pt` for `pt-BR`) and its `tags` are
split at commas, trimmed and merged by Chainquery's collation, as a
comparison of 70 claims' rows with their transactions from the SDK showed
(16 December). The document ID is the transaction
ID, `hb_util:human_id` of the display-order transaction hash. No two of
the 31,381,412 rows exported by 16 December share a transaction, and the
sort refuses a repeated ID. The order
time is the claim's release time, or else its transaction time. The
projection is the hook's. The rows carry no `signer`, so filter them by
`signing-channel-id`.

The first 100 export pages gave 97,274 documents, 715,834 terms and a
187,662,336-byte image. A 1,483,097-document rehearsal before exact
values were case-folded gave 1,631,911,936 bytes, about 1,100 bytes per
document.

## Building, recovery and rotation

All frozen and live keys belong under `~search-index@1.0/`. Rebuild
frozen images for format 8. Readers reject any other format with 503.
Format 8 has no numeric columns and no policy layout. Start a fresh tail
too, since an older tail holds terms of the earlier analysis.

Call `dev_search_index_build:build(Store, Scratch, N, Source, Workers)`
on a started, empty store with a fresh scratch path. One owner controls
the build. The callback takes a zero-based offset and count and returns
that many `{-UnixSeconds, Locator, Terms, Text}` tuples in strictly
increasing `{-UnixSeconds, Locator}` order. Supply each immutable
locator once. Locators are 1–96 bytes. `{Terms, Text}` is the output of
`dev_search_index_text:project(PublicMessage, #{})`, with any verified
signer added by `dev_search_index_text:signer/2`. Terms may instead be
distinct term and impact pairs. Resolve any source links at the
importer. The input producer owns sorting and can serve windows
concurrently. A final ordered pass over word roots writes frequent
completions under `~search-index@1.0/s4/top` before publishing the
marker. The analysis is fixed in code. Build an image with the device
version that serves it.

Most exact values occur in few documents. An exact term whose root has
no leaves and fits in 64 bytes shares a bucket
`s3/u/<partition>/<bucket>` with other such roots. `<partition>` is the
term's merge partition, so no two reducers write one bucket. `<bucket>`
is 12 bits of the term's SHA-256 digest, and 12 further bytes of it mark
the root within the bucket. Hex values of 24 or more characters, which
folding lowercases, are stored as bytes.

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

### Replacements, withdrawals and maintenance

The index has no replacements or withdrawals. Each committed message
stays a document under each of its IDs. A later message never hides an
earlier one: an edit and its root are both found, and a delete is found
by its own values. Select current state after hydration where a product
needs it. Exact immutable reads remain available. The index supplies
discovery, never deletion of the underlying evidence.

Ordered word keys, chronological keys and the dictionary precede the
vector. A seen marker follows it. Replay the same signed writes from the
local source after interrupted delivery. A replay after the seen marker
changes nothing. A crash between the vector and the marker lets a replay
index the message again at a later time. Do not publish an active tail
as a frozen image.

No delete or compaction is required per change. Old keys still occupy
space. Monitor disk, refused queries and common filtered intersections.
To reclaim space or drop documents, build replacement stores offline
from verified sources, pause writes or coordinate an external cut,
replay the gap in order and switch stores together. No automated
rotation, distributed transaction or background worker is supplied.

The window format and static reads are reusable for a sharded corpus.
One builder accepts at most 50 million rows. The present 16-segment reader,
query budget and local DF calculation do not cover billions of objects.
That would require hierarchical routing and pruning, coordinated document
frequencies, generation-aware cursors and a way to bound remote page reads
across shards. This candidate has no distributed coordinator.

## Browser integration

Keep immutable hydration and explicit ID resolution separate from discovery.
Reset cursors when a request changes. Apply filters before paging and use
server-side exclusions for related items. Keep the current and previous
hour Lua selection independent of search.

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
  testing. A prefix lookup needs a bounded dictionary listing in each
  store in addition to point reads.
* `core/resolver/hb_link.erl:104` needs a documented literal-string
  representation for public data beginning with a link prefix. The
  prototype replay encountered two such strings in the first 100k.
* `core/lib/ar_wallet.erl:103–149` starts a pool that spawns background
  key generators. Investigate draining outstanding workers at shutdown.
  The raw 10M HTTP VM faulted in OpenSSL RSA generation after the final
  response. The trace alone does not establish a pool lifecycle bug.
