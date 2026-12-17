# Store-backed search candidate

The opt-in Forge device `search-index@1.0` runs in a stock node. Its
reader and cache-write handler only use ordinary store operations. The
[decision](../decisions/search-engine.md) records the survey, design review
and targets. See format 6 at [44 million](search-format6.md) and
[two million](search-fields.md), the [earlier 44M builds](search-format4.md),
[HTTP requests](search-suggestions.md) and [original prototype
comparison](search-index-results.md#prototype-comparison-at-100k).
See the [measurement guide](../scripts/search/README.md) for
the real-data loader, generator, offline builder, independent oracle and
local ARLMDB rehearsal.

## Wiring a node

The launcher serves `search-index@1.0` for discovery. Use the
[page contract](#page-request-contract) for new callers. See the [caller inventory](search-requests.md) and the
[historical comparison](search-parity.md). The [wiring decision](../decisions/search-wiring.md)
explains the policy boundary.

Build the image and start the candidate as in the
[measurement guide](../scripts/search/README.md). Supply an absolute
`CANDIDATE_SEARCH_IMAGE` directory. The launcher checks a read before
building the manifest. The checked-in configuration installs both index
hooks and a writable tail, so a direct node start can search new writes
without an image. The launcher adds the read-only legacy segment.
A fresh `search-tail` belongs to the node's own runtime directory.
A test can set `CANDIDATE_LOCAL_STORES=1` to use local source and match
stores too. This excludes remote hydration. The normal configuration
retains the stock source stores.

For another node, without admission rules the default is all signed
public messages and both keys and values. Only use this default on a
public-only feed. The following is the generic store wiring. The candidate
sets [its policy](../config.json) in the same options.
Keep the ordinary source stores and other hooks. The store module needs
its atom type in a stock JSON configuration.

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

Only the kernel-marked cache hook can call `index`. One message with
two signatures has two locators in the default index. Each signed locator
gets its own posting keys and then one document vector. Repeat writes
to an immutable ID are idempotent. The committer on its selected
commitment supplies the signer filter. Search is discovery only.
Hydrate and verify each immutable object in returned order.

Leave `http-extra-opts` → `cache-control` at the stock default `[]`.
Forcing `["always"]` serves stale results after writes. It overrides the
client header and can satisfy a request before this device runs. The stock
default returned the new result on the same request after a write.

### Operator policy

The [complete candidate configuration](../config.json)
is an example. Only the node supplies these options. Keys in a request
or an indexed message cannot choose a path, a policy or a store.

* `search-index-admit` is a list of alternatives. An empty list denies
  everything. Each rule can require a signer with `signed: true`,
  match public `fields` and match selected commitment fields with
  `proof`. A list of allowed literals means any one of them. All keys
  must match on the same commitment. The hook checks the proof before
  projection, relying on the kernel's cryptographic verification at
  `core/resolver/hb_cache.erl:438–461,692–716`. Only fields committed
  by that ID can contribute. The first matching rule wins. Unsigned
  IDs are considered only with explicit rules.
* `search-index-fields` chooses public top-level values of the **output**
  document for text. Field names contribute no words. The tokenizer
  removes scheme URLs, www addresses and bare domain paths. It leaves
  ordinary words in the selected values, including “amount” in a title.
* `search-index-weights` maps value field names to integers from 1 to 8.
  Every occurrence defaults to one. This node explicitly assigns two to
  `title`. Removing the option restores unit weights.
* `search-index-filters` selects exact fields. Without any field lists,
  public top-level scalar values and scalar list members are exact.
  With selected text fields, list the exact fields independently. The
  selected committer always supplies `signer`. All exact terms use the
  field name, its byte length and the value. Use literal UTF-8 or numbers.
  The node folds and trims only the keys listed in `search-index-fold`
  (`tag` and `type` here). Other identifiers retain their bytes.
* Use `where` for exact fields. Each accepts a scalar or an array of
  alternatives. Prefix any field with `all-` for a conjunction or `not-`
  for an exclusion. Prefix with `is-` to match a literal field name
  such as `since` or `not-blue`. Only `signer` and the scalar shortcuts
  named by `search-index-flat` can appear outside `where`. The candidate
  allows `channel`, `tag` and `type` there.
* `search-index-date` names the ordering field for newest, oldest,
  `since` and `until`. This node uses `timestamp`. Without a binding
  live records are undated. Bulk input supplies the time separately.
* `search-index-numbers` gives up to 16 distinct public fields in column
  order. Each supports `min-<name>` and `max-<name>` inclusive predicates
  and sorts `<name>-asc` and `<name>-desc`. Values are integers from 0
  through 281474976710654 or their decimal text. A missing or invalid
  value fails a range and sorts as zero. The candidate names `duration`
  and `amount`, preserving the page's existing requests.

#### Mapped rules

Use `map` with a field list to name each output's source. A list of
source names picks the first present field. Only mapped values, constants
in `values` and the immutable ID under `root-filter` reach the analyzer.
The latter two override any conflicting source. Numeric columns compare
decimal tags and integer values equally across versions. Declare additional
numeric source fields in `numbers` for the same comparison. The candidate
uses it for `revision-timestamp` and `nsfw`. Identifiers retain their bytes.
`required` names nonempty
binary inputs. `lists` names sources that can arrive as arrays, numbered
fields or JSON arrays in signed tags. Numbered fields use positive
decimal keys in numeric order and may have gaps. Only local immutable links are read.

An optional `reference` names a source `field` containing an immutable
ID. Its exact commitment must verify locally under the same signer and
cover the required `fields`. A miss or mismatch strips the reference
and its `dependent` sources before mapping. The document remains
discoverable. If a reference becomes available later, replay the write.

An optional `versions` map names the `root`, `previous`, `number` and
optional predecessor `alias` keys. Apply `defaults` to missing markers.
An initial record has no root, number or previous key and must match
`initial`. A child must match exactly one of `edit` or `delete`, have
the next number and point to a published predecessor under the same
signer and rule. `fixed` fields must be identical, including absence.
Only `replace` fields may update the effective document. `compare`
adds fields to the comparison of otherwise equivalent changes. In the
candidate these include the thumbnail and licence fields. Their changes
distinguish competing edits but do not populate search columns. The
`root-filter` value stays fixed when the result locator advances.
See [publication and replay](#replacements-withdrawals-and-maintenance).

#### Projected rules

For a nested source, `projection` names a trusted AO-Core path. The hook
resolves it in raw mode, supplying the selected fields as `body`. The
device must be installed locally and return a flat document with a
`locator` of 1–96 bytes, without NUL or slash. The projection must be
local and free of side effects. A point read in each frozen image
prevents a second hit when a locator warms. Use local images for this
hook. It declines to publish a projected record if it cannot check
membership locally. Reading a remote frozen segment for queries is
independent of this restriction.

The candidate requires an `lbry@1.0` outpoint proof of a claim or channel.
A signed claim-name alone never qualifies. The existing
`~odysee-store@1.0/search-document` key builds the outpoint locator and
flattens the decoded fields. It cannot infer missing fee, language or
channel metadata. The offline loader checks that the immutable ID and
outpoint agree in the trusted legacy export. It does not reverify
transaction bytes or authorize playback.

### What the page writes

Each version of an upload is a signed ANS-110 item with its metadata
as text tags. A stock `reference@1.0` init names the first item; an
edit sets the reference to a new item. The index admits items by
`type` and `title`, so every version is a hit. The page resolves each
hit to its reference's head, shows it once and applies the request's
filters to the head. A delete sets the reference to a tombstone, which
the index does not admit. Sign these two fields on every item.

| Field | Value |
| --- | --- |
| `media` | The lowercase MIME major type before the slash, such as `video`, `audio`, `image` or `text`. |
| `nsfw` | `1` if any tag after trimming and case folding equals `nsfw` or `mature`, otherwise `0`. |

The node supplies stream type and zero fee. A missing facet does not
match a positive filter, including `nsfw=0`. The flag is a publisher
assertion. Keep the page's explicit tag exclusions.

### Current behavior for callers

No page requests change with the [field policy](../decisions/search-fields.md).
The next section preserves the frozen wire contract at `1f50ba5`.
The [prefix selection rule](#prefix-suggestions) supersedes its T5
and 422 notes about excessive prefix expansion. **Breadth alone never
causes a refusal.** A date-ordered phrase can return a short page with
a cursor. See [bounds and failures](#bounds-and-failures) for when to
continue. L18 describes an optional caller on the earlier page. The
[migrated inventory](search-requests.md) records its current source.

## Page request contract

The [request inventory](search-requests.md) is the baseline. Call
`/~search-index@1.0/query` with text parameters. Send `where` as a JSON
**string** so AO-Core never interprets a channel list as links or node
options. Use POST for long selections. URL-encode the values for GET.
Send `Accept: application/json`, `Accept-Bundle: true` and
`Cache-Control: no-cache, no-store`. For POST set
`Content-Type: application/json`. Without bundling the response can
contain AO links in place of the arrays. A successful bundled response
has ordered `ids`, parallel `scores` and an optional `cursor`. Ignore
transport commitments when decoding those fields.

```json
{
  "q": "tea",
  "mode": "all",
  "where": "{\"channel\":[\"channel-A\",\"channel-B\"],\"not-tag\":[\"mature\"],\"nsfw\":0,\"since\":1720000000}",
  "sort": "newest",
  "limit": 24
}
```

| Argument | Meaning |
| --- | --- |
| q | Text, up to 2,048 UTF-8 bytes and 16 parsed words. Omit for a listing. |
| mode | All words by default. `any` scores the matching subset. `phrase` requires adjacent words in one selected field value. `prefix` completes the last word and requires the preceding words. Use unquoted text with phrase mode. |
| where | At most 128 KiB. Each exact field accepts one value or a nonempty array of alternatives. All fields must pass. Prefix a field with `not-` to exclude any of its values. `all-tag` requires every listed tag. A maximum of 2,048 field values applies across all groups. |
| Exact fields | `channel`, `signer`, `type`, `tag` and the extra configured names. The candidate adds `language`, `media`, `claim-id`, `nsfw` and `fee`. Send integers for numeric flags, and strings for identifiers. One flat channel, tag, type or signer remains valid. |
| Ranges | Integer `since` and `until` are inclusive release seconds. Convert >t to since=t+1, <t to until=t−1, equality to both. Combine multiple lower or upper bounds before sending. `min-duration` and `max-duration` are inclusive seconds. Missing values fail a range. |
| sort | `relevance` for text by default. `newest` for lists. Also `oldest`, `amount-desc` and `amount-asc`. Explicit numeric orders take priority over text score, with date and immutable ID resolving ties. |
| limit and cursor | 1–100 results. Repeat the same selection, including the original time cutoffs, with the opaque cursor. Reset on change. Use `ids` for ordered hydration and `scores` for diagnostics. A full page may be followed by an empty one. |

A 400 means invalid input, including unsupported predicates inside
`where`, old filter expressions or offsets. A 422 means the exact result
exceeded a budget, including excessive prefix expansion. Narrow the
request. A 503 means unavailable index data. None is an empty page.
A caller must surface failures and never retry without a constraint.
All time comparisons use integer seconds. Unfiltered blank requests
return no results. Use an explicit predicate for lists.

### Coverage by inventory row

Exact describes the requested predicate and explicit order on the selected
corpus, with cursor paging. Rows with a different text interpretation,
tie rule or missing product control are called out. A comparison with a
looser backend is a separate measurement. Nothing below changes the page.

| Row | Status | How to request it and what changes |
| --- | --- | --- |
| T1 | Different | Use all or phrase, type/media alternatives, nsfw, fee, language and ranges. Relevance uses the bounded word scorer. There is no implicit typo correction, word dropping, mixed quote grammar or automatic final prefix. |
| T2 | Different | Any words with type, media, fee, nsfw, language and not-claim-id. A partial match can score even when the first tag is absent. |
| T3 | Different | Same with stream and max-duration 180. No aspect or creator deboost reached the old index. |
| T4 | Different | Channel plus media, nsfw, duration and release bounds. Numeric sorts are primary. Relevance uses the new scorer. |
| T5 | Different | Prefix mode, 5 or 20. No typo fallback. Excessively broad prefixes are refused. |
| T6 | Different | Prefix mode, 10, with the same restrictions. |
| T7 | Different | Prefix mode, 15. Add type=channel if the caller wants only channels. |
| T8 | Different | Text and channel, 20. Filtering before selection can recover hits the global picker missed. |
| L1 | Exact | Type, channel, language, media, tag, all-tag, not-tag, nsfw, date bounds and either time direction. |
| L2 | Exact | Same with channel alternatives and optional not-channel, including Following and groups. |
| L3 | Exact | Any tag plus excluded tags, optional language and time. |
| L4 | Exact | Channel type, exclusions and optional language. |
| L5 | Exact | One channel, types, media, tags and time. The route can now also send duration bounds. |
| L6 | Exact | Channel alternatives, stream or repost, until and limit 10. One-per-channel was never transmitted. |
| L7 | Exact | Two separate schedules, tag, not-tag, channel, since, oldest and 50. |
| L8 | Exact | Channel, type, media, excluded tags, 1 or 12. The old collection option becomes no type predicate. |
| L9 | Exact | Channel and video, limit 1. This alone cannot establish aspect ratio. |
| L10 | Exact | Channel and stream, limit 50. |
| L11 | Exact | Channel groups, stream, tag alternatives and optional since. Fee amount on legacy paid was absent. |
| L12 | Exact | Stream with unlisted or scheduled tags, optional since. |
| L13 | Exact | Stream with tags, optional channel group, first 100. |
| L14 | Exact | Own channels, nsfw and up to three pages of 50. This does not establish name availability. |
| L15 | Exact | nsfw and optional media, limit 20. Resolve the channel URI separately to actually scope the request. |
| L16 | Exact | One channel and stream, limit 20. Establishing source absence would require authoritative data. |
| L17 | Exact | Type, languages, channels, media, tags and optional nsfw. |
| L18 | Exact | Stream and nsfw=0, newest. Lua would have to use the new path and unwrap ids if this optional branch is selected. |

No user control requires a wholly unavailable request shape. Features
outside the old wire contract such as per-channel quotas, source
presence, aspect ratios and genuine trending require explicit new
predicates or ranking data. Spell correction would require a bounded
candidate dictionary and a specified edit-distance policy.

## Analysis and scoring

By default, index public keys and values, including nested maps and lists.
Numbers and booleans contribute their textual form. Skip protocol
commitments, private keys, common credential fields and malformed text.
In selected text, Unicode whitespace ends a link, including no-break
spaces and line separators. NFKC precedes
Unicode case folding. Runs contain letters, numbers and marks, with
hyphen and underscore split after whole-run identifier detection. Tokens
are 2–64 UTF-8 bytes. A contiguous CJK or other unsegmented run is one
term. There is no dictionary segmentation or substring matching. A
43-byte URL-safe run or a URL-safe run of at least 32 bytes with a
16-character alphanumeric stretch is omitted. This catches ordinary
digest and ID forms and can discard long natural slugs. It is no secret
detector.

In the default mode, a public key and a value each count once. Their
counts add if the same word occurs in both. Value weights come only
from the operator. Frequency saturates at eight.
For at least four distinct indexed words, impact is
`floor(384 × tf / (96 × tf + 96 + max(96, distinct)))`. Otherwise it is
zero, even for repeated words. This limits the advantage of short planted
messages. It cannot establish quality, authorship or freshness. Filters
contribute no points. Each matching query word contributes
`(impact + 1) × max(1, round(256 × ln((N + 1) / (df + 0.5))))`.
The frozen segments supply both population and frequencies, shared with
the live tail. A live-only node therefore weights all words equally.
Refresh the frozen corpus to recalibrate.

### Descending numeric order

A frozen window stores one directory per configured numeric column.
Each group of 64 rows contributes its maximum, its lower median and a
bitmap of values strictly above that median (20 bytes total). Missing
values sort as zero. Once the page fills, a later group can win only
by exceeding the last retained value. At a tie, forward traversal
already gives date and ID order. Intersecting the bitmap with the
matching rows also skips groups whose largest values belong to
unrelated records. The reader still checks every range on a surviving
row. The directories do not affect ascending order or live writes.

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
first to finish long ties quickly, except with numeric ranges, where
earlier winners can save detail reads. Neither order discards a possible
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
  byte order. Live posting keys include superseded versions.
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

* Per message, visit at most 1,024 fields or list items, 12 levels and
  32 local linked values. Skip maps above 1,024 keys, fields above 128
  bytes and individual values that exceed the remaining 64 KiB text
  allowance. A large body can be skipped while a small title survives.
  Keep up to 1,000 distinct value words, 1,000 key words, 128 distinct
  exact field/value pairs and the signer. Exact names and values are
  at most 128 bytes each, including after any configured normalization.
  The default walk starts over for each signed ID. See the
  [measured costs and limits of a signed write](search-format6.md#a-signed-write-with-the-generic-defaults).
* The query accepts 2,048 text bytes, 16 words before deduplication,
  2,048 filter values, a 192-byte cursor and a limit of 1–100 (default 20).
  Malformed scalars, unsupported sort, `offset`, `filter` and invalid
  continuations give 400. The device does not dereference parameters.
* All stores share 16,384 read or list attempts, 96 MiB of returned data
  and 16 million candidate slots. A sparse driver charges its entry
  count and a competitive nonempty bitmap lane charges 64. Decoding
  and rejecting empty lanes is bounded by the byte and call caps.
  Each posting list requests 128 rows. Prefix expansion and version
  selection read one extra key to detect overflow. The node can lower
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
  before visibility checks. Deep cursors, long intersections, excluded
  hits and competing versions can still exhaust the budget. Dictionary
  breadth alone never triggers a refusal. No additional cache is used.

### Reproducing remaining refusals

On [format 6 at 44 million](search-format6.md#previous-heavy-requests)
both amount sorts below still failed. The `in go` request returned
100 results in 3,691 calls.

On the earlier format 4 image of 44 million generated rows with an
empty live store, these requests returned 422 `query-budget-exceeded`. Each needs more than
16,384 reads to establish the first page. The device returns no IDs.
A caller must show the failure and retain the requested filters.

* The [T4 channel search](search-requests.md) below needs duration
  and amount values spread over 16,980 groups of 64 rows in the
  independent scan. A later group might still change the winners. With the same filters, newest,
  oldest and relevance each returned 24. Amount order also returned 24
  after setting `since` to 1792223736.
* Amount ordering across all streams with no date range is a deliberate
  stress case. The smaller legacy image answered all 12 pages after
  the reader began skipping locator reads for losing amounts and ties.
* The unfiltered phrase `in go` at **100 by relevance** needs too many
  position groups to fill the ranked page. With 20 and `nsfw=0`, ten
  relevance pages answered. Both date orders at 100 walked to the end
  using short pages. A date checkpoint cannot establish relevance.

```json
{"q":"music","mode":"all","limit":24,"sort":"amount-desc","where":"{\"channel\":\"4ee9cc3161a008336aca63df9c70d36b557d7f54\",\"media\":\"video\",\"nsfw\":0,\"min-duration\":5,\"max-duration\":180,\"since\":1763279736}"}
```

```json
{"limit":24,"where":"{\"type\":\"stream\"}","sort":"amount-desc"}
```

```json
{"q":"in go","mode":"phrase","sort":"relevance","limit":100}
```

## Building, recovery and rotation

All frozen and live keys belong under `~search-index@1.0/`. Rebuild
frozen images for format 7. Readers reject older frozen images because
their ordered pair postings may be incomplete. The live format is
unchanged from format 6.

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

With selected fields or numeric columns, pass the node policy as the
sixth argument to `build/6`. The fourth element of each row is
`{Numbers, Text}` from `dev_search_index_text:project/2`. Numbers follow
the configured column order. Missing entries use −1. Store six bytes
per entry, encoding missing as zero. Release times are nonnegative Unix
seconds with zero for undated rows. A final ordered pass over word roots
writes frequent completions under `~search-index@1.0/s4/top` before
publishing the marker. The reader checks the layout and numeric column
order. Operators must keep all other analysis and mapping options
identical on the builder and serving nodes.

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

Use a fresh tail for this format. Replay roots and revisions into a new
tail when changing the admission rule or migrating from `9748f08`.
Ordered word keys, chronological keys
and the dictionary precede the vector. The upload hook writes a bounded
metadata record and publishes the version entry last. No read-modify-write
head or periodic reconciler exists. A crash before the last write leaves
the prior version eligible. Replay the same signed writes from the local
source in ancestry order after interrupted or out-of-order delivery.
An edit arriving before its root or previous version is ignored until
replay. Receiving the missing parent later does not apply that edit.
Replaying a signed item is idempotent. Do not publish an active tail as
a frozen image.

A revision must repeat the creation name and timestamp, media ID and
channel binding and have the same committer, a published predecessor,
the next revision number and a legal operation and state. A previous
locator or historical version reference can name the predecessor.
Sparse edits merge defined metadata and explicit clears win. Equivalent
versions share a semantic hash. Choose the smallest equivalent signed ID
for a stable locator. On two different children, including a late fork,
stop at their parent. A valid deleted tip hides the chain. Exact immutable
reads remain available. The index supplies discovery, never deletion of
the underlying evidence.

With `search-index-withdrawals` enabled, an operator can call
`dev_search_index_versions:withdraw(Tail, ID)` locally on the running
store. This is a one-way marker for one exact locator, including a frozen
outpoint. It has no public HTTP route. Use the owner's signed delete
revision for a whole native chain. Check the marker **before** truncating
a page. Each competitive frozen hit costs one extra point lookup and the
fast reader also fetches its locator to perform that check. Each live
candidate needs a vector read. A competitive native hit also needs one
version list and, if current, one marker read. The directory holds at
most 128 entries per root including aliases and the root. Reading a
129th returns 422. Every such lookup shares the query budget. Reads
during concurrent publication are eventually consistent. A cursor is
a position, not a cross-store snapshot.

No delete or compaction is required per change. Old keys still occupy
space. Monitor disk, revision counts, refused queries and common filtered
intersections. To reclaim space, build replacement stores offline from
verified sources, preserve withdrawals, pause writes or coordinate an
external cut, replay the gap in order and switch stores together. Keep
native version directories and their vectors together. No automated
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
