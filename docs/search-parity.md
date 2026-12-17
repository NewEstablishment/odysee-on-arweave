# Historical comparison before and during the search migration

This report measured the removed node policy: admission, mapped and
projected fields, revisions, withdrawals and numeric columns. Its
configuration keys, such as `search-index-admit` and
`search-index-withdrawals`, and `odysee-store@1.0/search-document` no
longer exist. The device now indexes every committed message with one
[generic projection](search-index.md#analysis-and-scoring). The scripts
named below were removed after `05cdd16`.

The measurements below record the original comparison on stock
v0.11.1. The serving path now uses [the store-backed device](search-index.md)
alone. The [measurement guide](../scripts/search/README.md) compares the
current node directly with a scan of the same offline snapshot.


The [inventory](search-requests.md) names the 26 request shapes at
`9eaf4fa`. The independent scan reproduced all **44 ordered HTTP results**
including text ranking, both schedule requests, paging and extra controls.
Across 24 full cursor walks there were **1,499,056 returned locators**
including repeated membership across searches. There were zero missing,
extra, duplicated within a walk or incorrectly ordered locators against
the eligible source sets sorted by the requested time and locator.
Meilisearch itself returned a different order on many requests.

## Configured hook

The operator policy from `763555b` then lived in the node configuration
and the store device's `search-document` key. The [page request
contract](search-index.md#page-request-contract) was byte-identical to
`9748f08` (6,430 bytes). For the new signed fields see
[What the page writes](search-index.md#what-the-page-writes).

The fresh GET export contained 651,657 records in the claims index and
9 in the messages index. Of these, 649,090 were distinct legacy outpoints.
The rebuilt image held 2,685,552 terms and 55,874,788 postings in a
1,947,992,064-byte LMDB data file. `scan.py` evaluated the raw export.
`parity.py check` found all 44 ordered cases exact in the warmup and
three replays. `lists.py` walked 24 results to the end. All 1,499,056
locators were in order, with zero missing, extra or duplicate IDs within
a walk. The original comparison with Meilisearch below still describes
the differences in relevance and matching.

### Added cost of the cache-write hook

The [harness](../scripts/search/README.md#isolate-the-hooks-cost) loaded
separate Forge preloads for `9748f08` and `47fadc8`. Each cell gives
**off / on / difference** in microseconds per `hb_cache:write`. Each
arm warmed 64 writes, then timed 1,024 writes in alternating batches of
16. The order of the versions was old first, new first, old first.
Six schedulers, one-minute load 6.20–7.04, five-minute 7.51–7.75,
fifteen-minute 6.84–6.91.

| Case | Run 1 | Run 2 | Run 3 | Median added |
| --- | ---: | ---: | ---: | ---: |
| Native before | 166.32 / 315.80 / 149.48 | 164.28 / 297.47 / 133.19 | 168.18 / 306.03 / 137.85 | 137.85 |
| Native after | 178.63 / 325.07 / 146.43 | 196.26 / 406.94 / 210.67 | 174.08 / 302.54 / 128.46 | 146.43 |
| Legacy before | 588.51 / 793.65 / 205.14 | 727.87 / 1005.55 / 277.67 | 787.01 / 955.27 / 168.26 | 205.14 |
| Legacy after | 593.68 / 862.83 / 269.16 | 586.65 / 821.07 / 234.42 | 584.37 / 786.78 / 202.41 | 234.42 |

The deltas use unrounded times. Ranges overlap. Native inputs were
distinct signed ANS-104 items naming absent channels. Legacy writes
replayed one real committed transaction output. The latter now includes
one AO-Core resolution. No frozen image, HTTP transport, signing, or
shutdown flush was timed. A warmed outpoint also costs one local lookup
per image until a match. The measurements do not isolate resolution time
or predict the cost of a corpus of distinct claims.

### Locality on default stores

The check ran the launcher through its node startup and search health
check, skipping the browser build and publication. No local-store override
was set. On PID 30015, the effective source stack contained LMDB, FS
and Arweave. The match stack contained LMDB and ARLMDB. Stock startup
performed seven public Arweave GETs for offset data before the first
HTTP health check. The same seven startup reads occurred on each of
the three launches. No legacy service was contacted.

* Sent 96 fresh signed items, each naming a different unknown channel,
  to the stock local `/~ans104@1.0/deserialize&cache-control=no-cache,store/id&committers=all`
  path on 19416. All receipts matched. All 96 hit the tag query and
  none hit the claimed channel name. There were 96 calls to the packaged
  reference check and 200 cache reads. Across 44 process-specific
  `lsof -nP -a -p 30015 -iTCP` samples there was no outbound socket.
  BEAM call counters recorded zero HTTP requests, TCP or TLS connects,
  Arweave store reads and ARLMDB reads. The node log had zero peer
  requests in the interval. The counters cover short-lived calls too.
* In another 46 samples over a signed root, edit and delete, the same
  counters stayed at zero. The old title disappeared, the new title
  found the edit with its root filter intact, and deletion hid it.
  In a separate same-key check both signers' documents matched the
  common title. Only the owner's item matched the channel or its name.
* Repeated the lifecycle on the page's actual
  `/~arweave@2.9/tx?cache-control=no-cache,store` route. The receipt
  transport made exactly three POSTs to the held stand-in on 127.0.0.1
  port 19401. No remote store reads or external connections appeared
  in this check.
* Wrote a real verified transaction output absent from the image to the
  running node cache. The HTTP query for its claim ID and video media
  returned its exact outpoint. Projection made no outbound request.

### Regression checks

The candidate module list plus `dev_search_index` passed **520 tests**
on the pinned kernel. Ten new tests ran both as source and packaged
devices. The packaged search suite has 45 tests. Compile, package,
verify and the seven-archive self-containment check passed. Running
`grep -niE 'odysee|lbry|claim|outpoint|upload' src/dev_search_index*.erl`
finds 25 lines in the candidate configuration tests and “claiming” in
a comment on time ties. The packaged search BEAM atoms, strings and
literals contain none of the five patterns.

During implementation 45 one-change copies of the devices were exercised
with Forge EUnit. Every copy produced assertion failures, including
repeat checks after hardening. The numeric binding test also failed on
the pre-fix writer. No original assertion was removed or relaxed.

| Guard | What broke it |
| --- | --- |
| default_hook | Omit signed IDs in the unconfigured hook. |
| mapped_fields | Skip required inputs, initial markers, list parsing, the time fallback, renamed fields, amount, constants, or root validation. |
| mapped_versions | Ignore bindings, predecessor, step, edit markers, replacement list, root filter, alias or semantic comparison. |
| mapped_reference, verify_reference | Trust a foreign key, wrong kind or damaged signature, or retain dependent text. |
| local_reference | Restore the full store list or permit a remote tail. |
| simple_map | Expose a credential through an alias or omit a mapping without revisions. |
| admission, signed_facets | Accept the wrong category or lose the signed flag. |
| claim_admission | Skip proof selection, resolve another path, or ignore frozen membership or image locality. |
| revisions, numeric_binding | Drop default markers or the deleted flag, or compare a decimal timestamp tag literally with an integer. |
| search_document | Lose the channel classification, mature tag or nested duration. |

The following sections record the original cutover at `9748f08`.

## Evidence and scope

* Read-only snapshot on 2026-12-13 with unchanged index metadata during
  capture. Of 651,306 records, 649,090 were distinct Chainquery outpoints.
  No remote historical retrieval. The selected-fields image has 2,685,552
  terms, 55,874,788 postings and a 1,978,073,088-byte data file. Its raw
  data source is an operator export, with no assertion that the evidence
  bytes for each import were locally verified. The extended format has
  not been measured at 44M.
* The shared service changed after capture. Its updated time went from
  08:51:58 to 11:43:45 UTC and remained stable around the final search
  replay. Keep the service's actual first page for comparison. For complete
  sets, read all matching IDs, source and release times via filtered
  `GET /documents` and drop nonlegacy sources. Four native hits each
  occurred in L15 and L18. The search endpoint caps paging at 1,000.
* Sample selection (`scripts/search/sample.py`) uses Python 3.9, seed
  59033 and export order. It samples short free English videos from
  active channels, channels with 141–349 dated uploads, common topics and
  channels with unlisted records. The first video is “Music Motion”,
  69 seconds, release 1794815736, claim
  `424bf7caf5f63d7f09363fbfdffc579a4cbd5740`. The time controls use
  that sampled minute or hour. Suggestions use title fragments from the
  four draws. T2 uses three tags followed by the title. T8 tests the
  proposed scoped request against the same scoped Meilisearch query and
  separately checks today's global picker.
* Exact parameters (`scripts/search/parity.py`) send the same predicates,
  text and requested order to both search endpoints. The node receives
  cursor positions, Meilisearch receives offsets. Independent Python
  analysis (`scripts/search/scan.py`) reads raw JSON, calculates term
  counts, population weights and scores, tests the predicates and sorts
  exhaustively. It reads no index bytes or Erlang tokens. The complete
  walks (`scripts/search/lists.py`) separately compare membership and
  order through the last cursor, 100 at a time.
* All timed comparisons use a warm-up and three interleaved runs on the
  shared machine. The HTTP numbers include loopback transport, AO-Core,
  bundling and Python JSON decoding. One-minute load was 9.19–9.34.
  The ordered response was identical in all runs. These samples do not
  estimate a latency percentile.

## Results by request

“Matches” counts all qualifying raw legacy rows. “Common” counts shared
IDs on the requested page or pages, regardless of order. “Same” compares
the exact ID sequence with Meilisearch. Each node row matched the
independent order. L14 aggregates three pages. The 20 list rows, including
the empty control, account for 1,432,705 results across the full walks.
All were checked for membership and order beyond the illustrated pages.

| Row | Sample | Matches | Returned | Common | Same | Median HTTP ms |
| --- | --- | ---: | ---: | ---: | --- | ---: |
| T1 | music, free, English, 5–180 s | 6,558 | 20 | 6 | no | 6.40 |
| T2 | tags and title, exclude claim | 182,761 | 20 | 6 | no | 76.86 |
| T3 | Music Motion, ≤180 s | 9,792 | 50 | 35 | no | 42.47 |
| T4 | music, channel, descending amount | 419 | 24 | 15 | no | 10.40 |
| T5 | motio | 2,455 | 20 | 6 | no | 8.08 |
| T6 | infinity | 712 | 10 | 0 | no | 5.63 |
| T7 | philadelp | 310 | 15 | 3 | no | 5.33 |
| T8 | music within channel | 423 | 20 | 17 | no | 4.47 |
| L1 | three topics, English, media and exclusions | 30,326 | 24 | 20 | no | 4.88 |
| L2 | five channels with exclusions | 1,348 | 36 | 35 | no | 4.93 |
| L3 | three followed topics | 44,746 | 24 | 24 | yes | 4.57 |
| L4 | channels | 15,473 | 24 | 0 | no | 5.89 |
| L5 | one video channel before the minute | 355 | 24 | 24 | yes | 4.86 |
| L6 | five channels before the minute | 1,348 | 10 | 10 | no | 4.00 |
| L7-live | upcoming live, oldest | 265 | 50 | 0 | no | 4.86 |
| L7-show | scheduled show, oldest | 1,414 | 50 | 0 | no | 4.73 |
| L8 | channel home videos | 423 | 12 | 12 | yes | 4.50 |
| L9 | first video | 423 | 1 | 1 | yes | 3.79 |
| L10 | channel streams | 423 | 50 | 50 | yes | 4.60 |
| L11 | unlisted in two sampled channels | 73 | 20 | 6 | no | 4.26 |
| L11-empty | unlisted in original five | 0 | 0 | 0 | yes | 4.83 |
| L12 | scheduled after the hour | 6,082 | 20 | 20 | no | 4.21 |
| L13 | unlisted or scheduled | 51,569 | 100 | 92 | no | 5.40 |
| L14 | five channels, three pages | 1,526 | 150 | 148 | no | 14.20 |
| L15 | audio or video | 613,187 | 20 | 19 | no | 4.26 |
| L16 | channel streams | 423 | 20 | 20 | yes | 4.19 |
| L17 | English topics | 33,671 | 8 | 0 | no | 4.22 |
| L18 | Lua stream pool | 629,630 | 100 | 92 | no | 6.14 |

## What a user would see differently

* Relevance overlap at 20 was 6 for T1, 6 for T2, 10 for T3, 6 for T5,
  3 for T6, 4 for T7 and 17 for scoped T8. T6 and T7 had separate
  20-result probes in addition to the shorter page sizes above. T4
  explicitly sorted by amount and shared 12 of the first 20. The
  existing global picker query shared zero of 20. On T1, 11 node
  hits and 18 Meilisearch hits contained the word in the title.
  A repeated word in a description can beat one in a title once the
  frequencies saturate. On T2, six versus 14 contained every distinct
  requested word. Any-word scoring rewards rarer terms independently.
* On T6, all ten suggestions in each engine contained a matching prefix.
  Eight of the node's ten had the exact token. All ten Meilisearch hits
  had it in the title. The node can reward multiple expansions in one
  record, including unusual compounds such as `infinityplusone`. That
  can be gamed. It has no separate exactness or popularity prior.
  Prefix mode is explicit, expansions over 128 are refused and the
  device has no typo correction. For `musci`, the only exact match was
  shared with a 20-result backend page. The phrase “music video” matched
  9,143 records with zero shared top 20. The node requires adjacency
  within one field value, then ranks by term scores.
* The local Meilisearch ranking order was words, typo, thumbnail, channel,
  attribute, exactness, release presence, search rank, proximity, then
  **sort**. Even a blank search can rank later dates ahead of earlier
  ones in an ascending list. In L7 the first live and show times were
  1794840600 and 1794816000 on the node, both 1797103800 in Meilisearch.
  L1 had an adjacent date inversion on the backend. L4's compared first
  20 hits were undated and L11 and L17 tied at 2147483647. The node
  resolves ties by immutable ID. It preserves implausible imported dates,
  including 251090950260 in L12, L13, L15 and L18. Supply an upper time
  bound when future records should be excluded.
* The first complete walks found six missing L1 records, 41 in L3, nine
  in L17 and seven on the extra exclusion query. The export contained
  tags like ` comedy`. Trimming whitespace on both sides and rebuilding
  removed the differences. One bare host path in a description also
  escaped the initial URI filter. On the rebuilt image, `odycdn` has
  **zero** hits and `amount` has **2,011** from the selected text.
  The earlier all-field run in the review used a different population.
* Complete extra walks checked two channels (742), mature and unlisted
  exclusions on two tags (61,090), every requested tag with an excluded
  channel (4,096), and ascending time in one channel (423). All four
  were exact. Explicit oldest, newest, both amount directions, phrase,
  typo, prefix and global-picker probes are in the replay script.

## Live tail

The harness (`scripts/search/search_tail.erl`) fed the same selected
vectors in real export order to the original reader at `9eaf4fa` and
this branch. No frozen image participated. It interleaved top-20 `the`
with `music`, using the direct Erlang query path and counting actual LMDB
read/list calls. An independent incremental sort by impact, date and
locator checked each successful `the` page. These are ordinary live
postings with operator withdrawal checks enabled on the candidate.
Signed upload chains add their directory check. This experiment measures
query cost, not signing or HTTP ingestion throughput.

| Live rows | Matches | Previous µs, three runs | Calls | New µs, three runs | Calls |
| ---: | ---: | --- | ---: | --- | ---: |
| 2,517 | 1,000 | 11703 / 11723 / 11453 | 1,009 | 687 / 695 / 519 | 41 |
| 28,246 | 10,000 | 150699 / 158743 / 151787 | 10,080 | 345 / 451 / 421 | 41 |
| 41,977 | 16,256 | 238573 / 271880 / 240144 | 16,384 | 757 / 413 / 382 | 41 |
| 41,987 | 16,257 | 236213 / 233840 / 238302, 422 | 16,384 | 631 / 749 / 646 | 41 |
| 75,000 | 28,369 | 206570 / 213846 / 208285, 422 | 16,384 | 282 / 307 / 239 | 41 |

One-minute load was 8.04–10.01 on the previous reader and 9.31–10.22
on the new reader. The 75k data files occupied 1,253,261,312 and
3,077,849,088 bytes respectively. This comparison includes both the
second word order and the configured dictionary, vector and phrase data.
The previous path needed one vector per match plus pages of 128.
Its first refusal is specific to this order and query. The new path
needed one list, 20 vectors and 20 marker checks. It has no fixed
rotation point for this query. Budget refusals are still possible on
many excluded, unpublished or superseded hits, deep continuations and
multiword searches. Monitor these and storage, replay a new generation
before resource exhaustion and keep native histories together. See
[maintenance](search-index.md#replacements-withdrawals-and-maintenance).

## Cost of controls

Direct reader, final image and empty configured writable overlay.
Each run interleaved the cases once, after warming. One-minute load was
10.22. Counts include absent reads and visibility checks. Different
selectivities and the fast path for a single field affect these numbers.

| Request | Three runs in µs | LMDB calls |
| --- | --- | ---: |
| One channel | 145 / 148 / 145 | 63 |
| Two channels | 152 / 141 / 144 | 34 |
| Five channels | 235 / 180 / 212 | 52 |
| One technology tag | 256 / 195 / 185 | 64 |
| Any of three tags | 194 / 268 / 190 | 42 |
| Same three with 23 exclusions | 479 / 450 / 424 | 69 |
| Five channels with L2 restrictions | 562 / 522 / 529 | 141 |
| T1 with ranges | 2371 / 2276 / 2475 | 623 |
| T2 related videos | 64545 / 61798 / 62946 | 569 |
| T3 Shorts | 33747 / 33791 / 34648 | 9,750 |

T3 initially returned 422 because it fetched both numeric and locator
columns for nearly every matching lane. Delaying locator reads until a
duration and score can qualify fixed the same request under the same cap.

## Launcher evidence

`scripts/candidate.sh` on 19416 served the 553-file manifest and search
image. The node's configured cache hooks were match and search-index.
Curl returned 20 hits each for music, the sampled channel, technology,
the first two channels together, and music or gaming excluding odysync
and unlisted with nsfw=0. The single and grouped channel queries led with
`2eaa240b9f2a5325ea8abcc20a48c4b0f8377e8edb8ea11a28db414b585a6f20:0`.
The full walks checked their membership and order.

Four signed ANS-104 metadata items made with a fresh wallet went through
`POST /~arweave@2.9/tx?cache-control=no-cache,store`. The held stock
bundler on 19401 acknowledged each exact computed ID. No media was
uploaded or hydrated. The data ID was generated locally for the binding
test. The signed comment bearing claim-name had no hit.

| Curl query | Before | Root | Edit | Delete |
| --- | --- | --- | --- | --- |
| winteririsoriginal | empty | root | empty | — |
| winteririsedited | — | — | edit | empty |
| tag=irischeck | — | root | edit | empty |

Root was `5hR86Q-_8tDDBDEhXpTtUQQ6fCEbmCNhzPO--RTd2U8` and edit was
`hQTXeSv2Fs2P4RY4-uKy82bWOUSHNEzUU_K6BB_UQvQ`. The tombstone was
`7lBQ6SXHG_LkY7IPlrfaZ8dgveX2G9fCkwICII5j5I4`. A restart of the
19415 run preserved the empty tag. A POST with 512 channels worked,
513 returned 400. A changed selection with a previous cursor returned
400, a 500-word query returned 400 and prefix `te` returned 422.
An absent long prefix produced a successful empty page.

On 19416, nine process-specific `lsof` samples during the curl checks
and 31 during comparison found zero TCP sockets to 7700. The only
outbound peers in the node log were four requests to 19401. The
comparison client separately read 7700. Sampling alone cannot exclude
a connection between samples. The initial 19414 run inherited stock
ARLMDB source defaults and logged 27 GETs and four HEADs to public
Arweave peers. It was stopped. Runs on 19415 and 19416 used local
source and match stores. No public POSTs or legacy service calls were
made. No host networking was changed.

## Verification and guards

Compiled and verified the device packages on stock v0.11.1. The archive
checker found seven self-contained archives. The final search-only run
reported 36 passing tests. The supplied module list plus
`dev_search_index` reported **500 passing tests**, versus 476 on the
merge. The 12 additions ran as source and archive tests. No candidate
test was relaxed or removed. Some intermediate VMs exited abnormally
after printing EUnit summaries. The final result uses the summary line.

In isolated copies, 43 targeted changes to the rules produced failing
tests. Each of the changes grouped below was exercised separately. The
last two cursor mutations exercise the same guard at different stages.

| Guard | Change that caused a failure |
| --- | --- |
| selection | Intersect alternatives, ignore excluded terms, change required tags to any, make either date or duration endpoint exclusive, reverse amount or oldest, bypass phrase verification, take only literal completions, or require all words in any mode |
| selection_bounds | Raise the input count or permit nonintegral bounds |
| paging and expansion | Remove groups and exclusions from the cursor digest, including changing just one alternative |
| expansion | Permit the 129th completion |
| admission | Replace admission with all signatures, remove ANS-110 video, admit another owner's channel, omit URI stripping, admit bare host paths, or omit whitespace trimming |
| claim_admission | Remove the unsigned hook path or omit proof matching |
| signed_rule | Drop the signer requirement on the generic rule |
| field_list | Index every value or remove exact columns |
| revisions | Ignore owner, binding, consecutive number or operation, lose alias equivalence or version references, take a fork, keep a deleted parent, or bypass live version selection |
| publication_order | Accept a truncated version directory |
| withdraw | Ignore the marker on the fast or grouped reader |
| impact | Weaken the stopping bound by one point or reverse the impact key |
| duration_budget | Read a locator block eagerly on every duration lane |

The first mutation pass exposed insensitive checks on the upper date,
combined size, fractional range, whitelist and signer. The final tests
isolate those controls with a frozen boundary, repeated values across
groups, an otherwise valid selector, a generic extra field and an actual
unsigned commitment. A separate HTTP check exercised oversized groups.

This round did not migrate or drive the browser, execute a cold homepage
hour, verify remote hydration, publish an image, remeasure ARLMDB, rebuild
the extended format at 44M or test power-loss durability. The repeated
legacy scans and the small signed lifecycle are separate evidence. They
do not establish a large adversarial native-tail service level.
