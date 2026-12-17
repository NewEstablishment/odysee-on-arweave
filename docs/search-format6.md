# Search at 44 million on format 6

**The image fits. Quoted search still refuses first pages.** The single
build took 1 h 27 min 1.210 s and closed at 45.425 GB. Each shuffled
pass refused 132 of 1,024 quoted pairs by relevance and 42 in each
date order. A deep relevance walk of `to be` stopped after 5,140
results. All 102,192 search-bar requests answered. Both heavy amount
sorts still failed. The unfiltered `in go` request at 100 now answered.

The [method](#what-ran) covers the generator, the independent scan and
the budget counters. The [default write measurements](#a-signed-write-with-the-generic-defaults)
used the walk without node policy, before the generic projection.

## Quoted pairs

I used the round 7 sample (`scripts/search/pairs.py:13–29`, removed
after `05cdd16`) of 1,024 distinct ordered pairs drawn from 58 common words without
self-pairs, using Python 3.9 and seed `20261213`.
Each pass covered all three sorts with `mode=phrase`, `limit=20`, no
filter and no cursor. I shuffled the combined requests in place with
seeds 77113, 77114 and 77115. Every pass gave
identical status, IDs, scores and cursors. The input scan agreed on all
169,437 returned IDs and scores across the 9,216 requests. Load ranged
from 3.13 to 5.27, including a concurrent call-count replay during part
of the first pass.

| Sort | 422 per pass | Rate | Short with cursor per pass | Calls p50 | HTTP p50 / p99 ms |
|---|---:|---:|---:|---:|---:|
| Relevance | 132 / 1,024 | 12.89% | 0 | 5,716.5 | 67.44 / 194.41 |
| Newest | 42 / 1,024 | 4.10% | 37 | 418 | 7.92 / 166.78 |
| Oldest | 42 / 1,024 | 4.10% | 38 | 477 | 8.01 / 164.96 |

All 648 refusals were `query-budget-exceeded` on call 16,385. No
sampled first page exceeded 69,074,825 returned bytes or 7,134,336
candidate slots. HTTP times include errors. The [exact pairs](#exact-first-page-refusals-in-the-1024-pair-sample)
split into 42 empty sets refused in every order and 90 nonempty sets
refused only in relevance order. For example, `are if` has 1,899
matches. Newest and oldest each returned results.

### Named walks

Of the 19 originally refused pairs, eight failed on the first relevance
page and seven more on pages 2–17. Only `my with` failed by date.
The four natural controls and `in go` reached page 20 in every sort.
The table shows **results / successful pages**. “end” means the walk exhausted
the set. “422” means the very next page was refused. Unmarked walks
stopped at the requested 20 pages. I checked all 20,558 returned
locators and scores against the input scan, including seven short
continuations in each date order. The two date orders have identical
counts in every row. The single-byte `i` drops out of `i am`, so that
control tests one analyzed word.

| Request | Matches in scan | Relevance | Newest | Oldest |
|---|---:|---:|---:|---:|
| `not you` | 10,639 | 400 / 20 | 400 / 20 | 400 / 20 |
| `if from` | 339 | 0 / 0 → 422 | 339 / 17 end | 339 / 17 end |
| `their of` | 68 | 0 / 0 → 422 | 68 / 4 end | 68 / 4 end |
| `by but` | 677 | 0 / 0 → 422 | 400 / 20 | 400 / 20 |
| `for get` | 1,218 | 180 / 9 → 422 | 400 / 20 | 400 / 20 |
| `by in` | 3,113 | 220 / 11 → 422 | 400 / 20 | 400 / 20 |
| `of is` | 3,525 | 400 / 20 | 400 / 20 | 400 / 20 |
| `in are` | 744 | 20 / 1 → 422 | 400 / 20 | 400 / 20 |
| `from has` | 202 | 140 / 7 → 422 | 202 / 11 end | 202 / 11 end |
| `how more` | 747 | 400 / 20 | 400 / 20 | 400 / 20 |
| `they that` | 1,358 | 400 / 20 | 400 / 20 | 400 / 20 |
| `by do` | 203 | 0 / 0 → 422 | 203 / 11 end | 203 / 11 end |
| `we of` | 542 | 140 / 7 → 422 | 400 / 20 | 400 / 20 |
| `no be` | 202 | 0 / 0 → 422 | 202 / 11 end | 202 / 11 end |
| `we and` | 884 | 320 / 16 → 422 | 400 / 20 | 400 / 20 |
| `or up` | 813 | 300 / 15 → 422 | 400 / 20 | 400 / 20 |
| `an about` | 135 | 0 / 0 → 422 | 135 / 8 end | 135 / 8 end |
| `not can` | 270 | 0 / 0 → 422 | 270 / 14 end | 270 / 14 end |
| `my with` | 0 | 0 / 0 → 422 | 0 / 0 → 422 | 0 / 0 → 422 |
| `of the` | 7,559,775 | 400 / 20 | 400 / 20 | 400 / 20 |
| `to be` | 2,078,743 | 400 / 20 | 400 / 20 | 400 / 20 |
| `how to` | 1,948,268 | 400 / 20 | 400 / 20 | 400 / 20 |
| `i am` | 1,418,146 | 400 / 20 | 400 / 20 | 400 / 20 |
| `in go` | 6,647 | 400 / 20 | 400 / 20 | 400 / 20 |

### Depth by relevance

I followed each cursor at 20 per page with no filter until the first
422. The 29,100 IDs at two million and the 24,060 at 44 million all
agreed with the sorted input scan. No repeated IDs. Every failing
page exhausted calls and returned no IDs.

| Rows | Phrase | Results | Pages returned | First 422 page | Calls first / last successful | Last successful reads of positions / locators / posting leaves |
|---|---|---:|---:|---:|---:|---:|
| 2M | `of the` | 10,840 | 542 | 543 | 110 / 16,363 | 9,578 / 6,589 / 118 |
| 44M | `of the` | 10,840 | 542 | 543 | 110 / 16,363 | 9,578 / 6,589 / 118 |
| 2M | `to be` | 9,400 | 470 | 471 | 271 / 16,378 | 8,817 / 7,190 / 280 |
| 44M | `to be` | 5,140 | 257 | 258 | 271 / 16,324 | 5,212 / 5,154 / 5,852 |
| 2M | `how to` | 8,860 | 443 | 444 | 173 / 16,352 | 8,514 / 7,500 / 279 |
| 44M | `how to` | 8,080 | 404 | 405 | 173 / 16,354 | 8,006 / 7,640 / 611 |

The call mix differs. For `of the` at 44M, page 272 used 8,297
calls and page 542 used 16,363, almost all on positions and locators.
For `to be`, reaching page 257 at 44M already needed 5,852 reads of
posting leaves, compared with 280 at page 470 on the smaller image.
The smaller and larger images share the initial template sequence.
These depths describe these specific corpora and request parameters.

### Why relevance gets more expensive

Each page starts with [a fresh allowance](../src/dev_search_index_query.erl#L28-L45)
of 16,384 store calls, 96 MiB returned and 16 million candidate slots.
[The cursor](../src/dev_search_index_query.erl#L123-L148) carries a plan
and generation digest plus the last score, date and locator. It has no
posting position or top results from the previous search. Date order
can [narrow the range](../src/dev_search_index_select.erl#L64-L79).
For these unfiltered relevance walks it starts again at ordinal zero.

The reader must [check positions](../src/dev_search_index_column.erl#L95-L110)
and [read the locator](../src/dev_search_index_select.erl#L329-L355)
before [discarding a hit at or before the cursor](../src/dev_search_index_plan.erl#L185).
A deeper page can therefore spend most of its budget on earlier hits.
[Score pruning](../src/dev_search_index_select.erl#L128-L133) needs a
full page of eligible winners, and a lower winning score can leave
more candidates to check. Only date order can safely return a
[short prefix](../src/dev_search_index_select.erl#L110-L126) on exhaustion.
The failing ranked request returns 422 without IDs or a continuation.

### A separate restart boundary

On the same two-million-row image, I replayed the original page-one
cursor for each of the three phrases across restarts on the same port.
All three original cursors returned **400** `invalid-query` after
restart. Three further launches accepted each other's cursors but
rejected all three originals. In every fresh walk the first two pages
agreed on IDs, scores and cursor positions. Only the 32-byte digest
changed. This is distinct from the within-process 422 at depth.

[The digest](../src/dev_search_index_query.erl#L42) hashes the external
term encoding of the plan map and generation list. With different
module load orders on OTP 28.5, two fresh VMs encoded the same plan
keys in different orders, with different hashes. Encoding the same
term with the deterministic flag as a diagnostic gave identical
hashes. No cursor was rewritten in a walk. The HTTP and call-count
walks each followed their own server's cursors from page one.

## How often the 512 threshold matters

All 58 sample words were frequent globally, from 2,052,582 to
22,467,060 documents. I checked every stored block count for those
words against the pre-inversion input scan. The
[cutoff](../src/dev_search_index_pairs.erl#L10-L18) counts **documents
containing each word separately**. The
[read check](../src/dev_search_index_pairs.erl#L61-L70) tests both
block lengths. The constructed 511 example made both words occur in
exactly the same 511 rows.

* In the 2,685 full windows of 16,384 rows the smallest word count was
  696. **Zero full windows** fell below 512. No sample word landed on
  exactly 511 in any window.
* The last 8,960 rows had four words below 512, `his` (419), `go`
  (433), `now` (482) and `when` (484). That affects **122 of 2,750,464**
  pair/window combinations (0.0044%), all in that one window. Seven
  have both words below the threshold. Across these 122 combinations,
  24,326 rows held both words and 369 had the adjacent pair, counting
  each request separately. None of the original 19 pairs or three
  two-word natural controls fell below 512. The separate `in go`
  probe did in the last window, where 314 rows contained both words.
* Where both individual counts qualified, **825,618** combinations
  had fewer than 512 rows carrying both words, including **2,330**
  with exactly 511. All still qualified for pruning. Counting literal
  adjacency instead, **2,734,582** qualifying combinations had fewer
  than 512 occurrences by document, including 28 with exactly 511.

Each cell below gives **median store calls / number refused** on the
first page. Every refusal used all 16,384 calls. Rows describing
co-occurrence overlap the other groups.

| Pair group | Pairs | Relevance | Newest | Oldest |
|---|---:|---:|---:|---:|
| Both words qualify everywhere | 902 | 5,790 / 122 | 438 / 37 | 507.5 / 37 |
| At least one word below 512 in final window | 122 | 4,007 / 10 | 304 / 5 | 316 / 5 |
| Both qualify and co-occur in fewer than 512 rows somewhere | 633 | 5,841 / 109 | 720 / 38 | 755 / 38 |
| Both qualify and co-occur in exactly 511 rows somewhere | 103 | 5,886 / 17 | 691 / 4 | 785 / 4 |

The 122 requests with a sparse last window cost 233–16,384 calls for
relevance, 66–16,384 newest and 94–16,384 oldest. A request may stop
or prune the window before taking the fallback. Tracing
`dev_search_index_pairs:narrow/4` isolates those that actually used it.

| Order | Requests using fallback | Minimum / median / maximum calls | Refused |
|---|---:|---:|---:|
| Relevance | 94 | 1,856 / 4,058 / 16,258 | 0 |
| Newest | 1 | 16,258 / 16,258 / 16,258 | 0 |
| Oldest | 17 | 2,212 / 15,577 / 16,384 | 5 |

The five were `his can`, `his if`, `his our`, `his when` and `when be`.
All five also failed in the other orders before reaching that window.
This does not establish the fallback as their cause.

### Why empty pairs can be expensive

[Rows with more than 128 distinct qualifying pairs](../src/dev_search_index_pairs.erl#L34-L40)
share an overflow posting. I read 146,991 such ordinals from the
closed image. An empty pair can still require a position check for
each overflow row carrying both words. For example, `my with` qualified
in every window and had no phrase hits. Among overflow rows 135,268
contained both words in 132,000 different groups of 16. Relevance
entered the position check 16,121 times before exhausting its call
allowance. Across the 42 sampled empty pairs refused in all orders,
even the smallest count of such groups in qualifying windows was
17,578. For those requests the overflow candidates alone exceed the
call budget. This is separate from the 511 case.

## Search bar

The round 6 replay (`scripts/search/suggestions.py`, removed after
`05cdd16`) uses a fixed
title-frequency sample of 400 words. Take prefixes from two to eight
letters where long enough and the whole word. Including repeat draws
gives 2,129 cases and 1,340 distinct strings. For each case ask for
5, 10, 15 and 20 hits by relevance with no filter, `nsfw=0`,
`type=channel`, and both. Shuffle these 34,064 requests three times.
The [selection rule](search-index.md#prefix-suggestions) limits broad
stems to frequent completions plus the exact word. This replay measures
responses and repeatability. It does not measure recall for rare completions.

All **102,192** requests returned HTTP 200. I checked the request
sequence against the round 6 log. Status, count and ordered ID digest
were stable across the three new passes. One-minute load was 2.92–5.04.
The HTTP p50 / p99 values per pass were 5.76 / 115.98, 5.75 / 116.06
and 5.76 / 116.10 ms.

| Letters | Draws | Requests | Refused | Median ms | p99 ms | Max ms |
|---|---:|---:|---:|---:|---:|---:|
| 2 | 400 | 19,200 | 0 | 5.48 | 63.16 | 98.60 |
| 3 | 400 | 19,200 | 0 | 5.29 | 79.84 | 209.92 |
| 4 | 324 | 15,552 | 0 | 6.04 | 92.86 | 175.76 |
| 5 | 244 | 11,712 | 0 | 6.99 | 125.39 | 175.43 |
| 6 | 168 | 8,064 | 0 | 7.70 | 148.57 | 192.28 |
| 7 | 121 | 5,808 | 0 | 7.75 | 145.94 | 183.19 |
| 8 | 72 | 3,456 | 0 | 8.04 | 135.81 | 164.21 |
| whole | 400 | 19,200 | 0 | 5.85 | 131.69 | 196.84 |
| total | 2,129 | 102,192 | 0 | 5.75 | 116.08 | 209.92 |

Channel filtering accounted for most of the latency in the upper tail.
Each cell is median / p99 in milliseconds over all stem lengths.

| Filters | 5 | 10 | 15 | 20 |
|---|---:|---:|---:|---:|
| None | 4.1 / 8.0 | 4.3 / 12.1 | 4.6 / 16.0 | 4.8 / 21.0 |
| `nsfw=0` | 4.3 / 8.2 | 4.6 / 12.4 | 4.8 / 17.1 | 5.0 / 20.9 |
| `type=channel` | 22.8 / 132.6 | 23.7 / 133.4 | 25.9 / 133.5 | 27.8 / 133.4 |
| Both | 26.7 / 146.3 | 28.1 / 147.3 | 30.9 / 146.6 | 32.8 / 147.2 |

One response exceeded 200 ms, `enx` with both filters and limit 5
on pass three. Three additional direct replays agreed on 2,482 calls,
including 2,229 posting leaves and 13,784,100 total bytes returned.
The same stem and limit without filters needed 264 calls and one
posting leaf. The trace measures the difference in work. It cannot
attribute the full elapsed time of an individual HTTP request.

## Previous heavy requests

I replayed the [three unchanged requests](search-index.md#reproducing-remaining-refusals)
three times each in shuffled order. HTTP status and store calls agreed
across runs. Both refused queries returned `query-budget-exceeded` with
no IDs. The 100 IDs and scores for `in go` matched the independent scan.

| Request | Format 4 | Format 6 | Calls per request |
|---|---|---|---:|
| `music`, one channel, video, safe, duration 5–180, release since 1763279736, amount descending, limit 24 | 422 | 422 | 16,384 |
| All streams, amount descending, limit 24 | 422 | 422 | 16,384 |
| `in go`, unfiltered phrase by relevance, limit 100 | 422 | 200 | 3,691 |

Amount order and duration ranges have since been removed from the device.

## Build and size

The single full build used 12 workers, `ANALYZE=1` and the
[bulk builder](../scripts/search/search_build.erl). **5,221.210 s**
wall time included 68.857 s loading the source and 5,152.353 s from
store start through close. That includes the final 23.472 s prefix
pass. Acquisition, fitting the population and post-build checks are
outside this timer. The smaller image used pre-analyzed input vectors
for the depth comparison. There is no repeated 44M build or run-to-run
spread for this format.

| Closed image | Bytes | Bytes per record |
|---|---:|---:|
| Logical keys and values | 27,101,606,676 | 615.946 |
| Active LMDB pages | 45,425,147,904 | 1,032.390 |
| File including metadata and reusable pages | 45,425,377,280 | 1,032.395 |

I traversed all 81,158,024 main-tree entries after close. Keys used
4,777,915,349 bytes and values used 22,323,691,327 bytes. The active
tree had 13,822 branch pages, 2,758,709 leaves and no overflow pages at
16 KiB per page. The builder counted 75,265,744 term roots and
4,454,480,620 postings. Prefix summaries occupied 14,224,059 logical
bytes across 85,230 keys.

Peak resident memory from the build process's `wait4` record was
**37,203,804,160 bytes**. The largest of 2,609 two-second BEAM allocator
samples was 19,136,307,117 bytes. Those samples exclude mapped files
and can miss peaks. One-minute load ranged from 3.65 to 24.19 on
the shared 18-core host. Sampling the entire benchmark directory every
one to five seconds gave a high of 46,189,674,496 bytes, including
temporary runs. The smallest free-space sample was 70,646,226,944 bytes.

## A signed write with the generic defaults

This section describes the walk at `8919877`. Since the generic
projection, key names contribute no words, one walk serves every ID of
a message, and a document keeps at most 1,000 words, 128 exact terms
from any depth, the signer and the listing term. See the current
[bounds](search-index.md#bounds-and-failures).

The walk limits apply **per signed ID**. The search device places no
overall time, byte or operation limit on a cache write. With a writable
search store and the hook configured, the node resets private data and
converts the whole hook body from TABM before entering the loop over
signed IDs. Each admitted ID starts a fresh walk. The cache may also
split commitments over different sets of keys into separate writes and
write children before their parent. See the live writer
(`src/dev_search_index_live.erl:15–38` at `8919877`) and
`hb_cache.erl:318–340,378–428,437–464` in v0.11.1.

* The walk (`src/dev_search_index_text.erl:149–217` at `8919877`)
  starts at depth zero and stops above 12. Map entries and list items spend
  the same 1,024 visits, including skipped fields. It skips an entire
  map with more than 1,024 keys. A public key up to 128 bytes can
  itself contribute words. That gives up to 131,072 key bytes outside
  the value allowance. The map still has to be ordered. The walk can
  spend up to 32 link attempts on local values. A linked object can
  be large before any walk limit applies to its contents.
* A scalar larger than the remaining 65,536 bytes is skipped whole.
  Accepted valid UTF-8 values spend their original size before NFKC
  and case folding. Unicode normalization can expand the text.
  Malformed values can require validation of almost every byte without
  spending the allowance. With 1,023 fields plus commitments the test
  supplied 67,043,328 such bytes. The hook kept only key words and the
  signer. The cache still processed the signed message.
* The key and value maps each keep up to 1,000 distinct words of 2–64
  bytes. Frequency saturates at eight. The tokenizer keeps scanning
  after filling a map. Up to 128 top-level exact values and
  one signer give a maximum of 2,129 terms. With defaults each word
  has two postings and each exact pair has one. That is at most
  **4,129 posting keys plus one vector per ID** in two store writes
  (`src/dev_search_index_live.erl:102–146` at `8919877`).
  The read budget for queries does not apply here.

### Measured time per signed message

Stock `hb_cache:write/2`, packaged search hook, no field or admission
options, no match index. Separate local LMDB stores for the cache and
tail in each arm. Fresh keys, signing outside the timer, four warm-up
writes, then three runs with randomized case order and alternating arm
order. Each case had 12 writes per run except the two largest, which
had one per run. The 44M build was running. One-minute load at the
starts and ends ranged from 16.38 to 17.97.

The signed hook column times `hb_hook:on` on the parent from the
monotonic trace event at `hb_cache.erl:704` to the next call at line
715. Whole-write times also include cache preparation, signature
handling, store writes and any child hooks. The off arm installed no
handler. The reported medians pool individual writes. I read back each
signed vector and checked its absence in the off arm. Exact counts below
include the signer. No measured maximum bounds other inputs or store latencies.

| Input | Words / exact per ID | Signed hook median ms | Hook max ms | Whole write on / off median ms |
|---|---:|---:|---:|---:|
| Three short fields | 8 / 4 | 0.117 | 0.171 | 0.462 / 0.350 |
| 65,536 bytes with a repeated two-letter word | 3 / 1 | 10.322 | 15.659 | 10.956 / 0.616 |
| 65,537 bytes in one value | 1 / 1 | 0.059 | 0.080 | 0.583 / 0.572 |
| 8,900 distinct terms padded to 65,536 bytes | 1,001 / 1 | 8.306 | 24.630 | 8.803 / 0.599 |
| Same field with four signatures | 1,001 / 1 | 32.643 | 42.425 | 33.977 / 1.430 |
| 1,023 keys of 128 bytes, 65,536 value bytes | 2,000 / 129 | 35.958 | 42.947 | 60.609 / 24.281 |
| 1,024 public keys plus commitments | 0 / 1 | 0.520 | 3.678 | 25.157 / 24.649 |
| 33 local children with distinct words, 32 reached | 67 / 1 | 2.143 | 8.031 | 4.156 / 1.855 |
| 33 local children, 65,537 bytes in each leaf | 34 / 1 | 3.625 | 7.488 | 11.829 / 7.982 |
| 14 nested maps offloaded by the cache, six levels of scalar values reached | 21 / 2 | 2.845 | 9.485 | 3.912 / 0.991 |
| 65,536 bytes including 16,381 copies of U+FDFA with spaces | 7 / 1 | 76.617 | 89.750 | 77.219 / 0.642 |
| 32 × 65,536 bytes, invalid final byte | 32 / 1 | 2.873 | 3.382 | 10.691 / 8.196 |
| 1,023 × 65,536 bytes, invalid final byte | 1,000 / 1 | 85.801 | 96.100 | 380.000 / 332.599 |
| One value containing one million copies of a six-letter word and spaces | 1 / 1 | 0.092 | 0.111 | 26.360 / 26.710 |

## What ran

* One 44,000,000-row build on `8919877d`, the candidate options in its
  `config.json`, stock HyperBEAM v0.11.1 and OTP 28.5. The generator
  (`scripts/search/search_generate.erl`, removed after `05cdd16`) resampled 649,090
  locally exported legacy records. It rotates templates, draws dates by
  quantile, renames singletons and assigns unique 66-byte locators. The
  same frequent phrases recur across cycles. The results describe this
  distribution. They do not predict phrase frequencies in an unseen
  archive. The smaller run used two million rows from the same profile.
* One frozen LMDB and an empty writable tail per node. Each request
  went to a loopback candidate at `/~search-index@1.0/query` with
  `cache-control: no-cache, no-store`. The launcher used local stores
  and a loopback stand-in bundler. There was no browser, hydration or
  concurrent live ingestion. HTTP times include reading the reply.
  Percentiles use nearest rank, medians use the middle observations,
  and load is the host's one-minute average.
* A separate scan used the **input** template terms, impacts, token
  boundaries and dates. It reconstructed ordinals using the generator's
  permutation, checked ordered adjacency, recomputed document frequency
  and relevance from the inputs, and sorted by the requested order and
  locator. It checked the full generated ID, scores, order and continuity
  of returned phrase pages. This checks the inversion and query path
  independently of stored postings. It shares the input analyzer.
* To count work, I also replayed the device directly and read all three
  budget counters by tracing, checking calls against
  `hb_store_lmdb:read/3` and `list/3`. Each walk started with its own
  first request. I compared HTTP status, IDs, scores and continuation
  position. Calls include misses and exclude AO-Core dispatch.
  [Charging precedes the backend call](../src/dev_search_index_query.erl#L161-L193),
  so on call exhaustion the backend saw 16,384 operations and the
  device refused attempt 16,385.

## Exact first-page refusals in the 1,024-pair sample

Read each second word after the word on the left. All
requests were unfiltered `mode=phrase`, `limit=20`. The middle
column contains 42 phrases with zero matching documents, each refused
in all three sorts. The last contains 90 phrases with matches, each
refused only in relevance order. The other 892 pairs answered in all
three orders, including one empty result for `when now`.

| First word | Second word, all three sorts refused | Second word, relevance alone refused |
|---|---|---|
| about | — | have |
| an | just, like | make, what, who |
| are | — | have, if |
| as | — | be, but |
| be | — | are |
| but | — | up |
| by | — | be, but, can, do, out |
| can | who | — |
| for | — | be |
| from | — | be, will |
| get | — | have, not, will |
| has | do, make, they | we |
| have | — | can, has, will |
| his | can, if, our, when | have, it, of, that |
| how | — | be, me |
| if | — | as, be, from, has |
| in | — | be |
| just | — | are, or |
| like | — | are |
| make | — | go, have, they |
| my | has, who | about, can, from, get, it, out |
| no | — | are, be, out |
| not | — | can, will |
| or | — | but |
| our | about, an, be, do, is, like, not, or, out, was, who | and, from, get, my, no, they, we, your |
| out | — | me |
| some | your | about, be |
| their | about, if, me, out, with, your | of |
| they | an, of | by, out, with, you, your |
| was | have | get |
| we | my, their | it, our, some, you |
| what | — | but, by, me |
| when | be | — |
| who | — | by, me, some |
| will | has | about, from, if, me |
| your | as, by, if, we, who | but, do, or, our |
