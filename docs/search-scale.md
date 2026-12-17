# Candidate search measurements

The [full measurements](search-format4.md) compare format 4 with
round 1. The [HTTP checks](search-suggestions.md) cover suggestions,
quoted text and the refusal rates by request shape. All of these predate
the generic projection. The runs below sent exclusions inside `where`,
before `not` existed.

## Selection limits

Keep **2,048 values total** across `where`, `not` and `signer`, and
**128 KiB of JSON** in each of `where` and `not`. Exclusions and
duplicates count. A list with 23 exclusions leaves 2,025 channel slots.
Each further exact value uses one of those slots. Neither the device nor
a caller should truncate the selection. Text terms have a separate limit.

### With prefix summaries

On the current 649,090-record image I repeated the same selection
sequence with the reader, a writable tail and one-minute loads of
12.32–12.83. Each of the eight successful walks returned 288 distinct
IDs in the same order on all three passes. The columns count bytes in
`where`, reader time per page and LMDB reads and lists, including misses.

| Shape | Where bytes | Pages | p50 / p95 ms | Store attempts | Status |
| --- | ---: | ---: | ---: | ---: | ---: |
| 500 channels | 21,513 | 36 | 5.92 / 8.22 | 1,042–1,065 | 200 |
| 1,024 channels | 44,045 | 36 | 10.74 / 13.64 | 2,082–2,106 | 200 |
| 2,048 channels | 88,077 | 36 | 20.70 / 28.08 | 4,125–4,146 | 200 |
| 500 channels and 23 exclusions | 21,746 | 36 | 5.83 / 8.26 | 1,068–1,082 | 200 |
| 2,025 channels and 23 exclusions | 87,321 | 36 | 21.00 / 29.49 | 4,104–4,127 | 200 |
| 2,048 channels and 23 exclusions | 88,310 | 3 | 0.15 / 0.17 | 0 | 400 |
| Music tag excluding 2,047 channels | 88,052 | 36 | 7.38 / 9.40 | 2,098–2,115 | 200 |
| Either text word inside 2,048 channels | 88,077 | 36 | 104.74 / 124.34 | 4,404–4,589 | 200 |
| All streams by decreasing amount | 17 | 36 | 169.19 / 229.01 | 10,497–10,776 | 200 |

The 2,048-channel request leaves no room for excluded tags. The 400
is intentional. For a music-tag list, excluding 2,047 channels fits.
The text request ranks either music or video. Ordering all streams by
decreasing amount worked on this image because the reader
skipped locators that could not win. It still hit the
call ceiling at 44 million. Amount order has since been removed.
See [suggestions and five-page text
requests](search-suggestions.md) for the HTTP runs.

A second check read the 245,792,768-byte first real 100k image through
stock ARLMDB. All 15 cases, including the broad prefix, matched ordinary
LMDB. It used the local offset responder and a populated chunk store.
Nothing was published.

### Before the review fixes

Rebuilt from 649,090 imported records on stock v0.11.1 at the format of
`763555b`, with candidate policy, withdrawals and an empty writable
store. `scripts/search/selections.py` and `search_selections:run/0`,
both removed after `05cdd16`, read the snapshot and the closed `legacy`
image. Sample 2,048 distinct nonempty channel IDs without replacement from
the sorted population, seed 59033. Cycle through the requests once per
cursor depth, 12 pages of 24 hits, one warm-up walk and three measured
walks. Count actual LMDB read/list calls during the device reader.
Repeat the three walks via JSON POST on loopback, comparing every
ordered ID and status with the local reader. One-minute loads were
6.13–6.14 locally and 5.60–5.65 during HTTP. Times are milliseconds
per page, pooled nearest-rank p95. Errors were repeated three times.

| Selection | JSON bytes | Reader median / p95 | LMDB calls | HTTP median / p95 | Status |
| --- | ---: | ---: | ---: | ---: | ---: |
| 500 channels | 21,513 | 4.34 / 6.16 | 1,043–1,065 | 8.47 / 13.58 | 200 |
| 1,024 channels | 44,045 | 8.13 / 12.41 | 2,083–2,107 | 12.43 / 19.48 | 200 |
| 2,048 channels | 88,077 | 16.41 / 29.98 | 4,125–4,146 | 20.52 / 31.78 | 200 |
| 500 channels and 23 exclusions | 21,746 | 4.37 / 8.02 | 1,069–1,083 | 8.58 / 12.24 | 200 |
| 2,025 channels and 23 exclusions | 87,321 | 15.96 / 23.30 | 4,104–4,128 | 21.34 / 32.53 | 200 |
| 2,048 channels and 23 exclusions | 88,310 | 0.14 / 0.15 | 0 | 1.80 / 1.84 | 400 |
| Tag music excluding 2,047 channels | 88,052 | 5.69 / 7.74 | 2,098–2,116 | 10.33 / 11.99 | 200 |
| Any of music or video in 2,048 channels | 88,077 | 93.37 / 113.58 | 4,404–4,589 | 103.18 / 139.22 | 200 |
| All streams by decreasing amount | 17 | 209.63 / 297.67 | 16,384 | 183.69 / 186.94 | 422 |

Each successful walk returned 288 distinct IDs. Channel unions pay a
term root read plus a live list per channel. The exclusion on the tag
list only scans one live list. The last request forced the reader to
visit numeric columns, since removed, throughout a dense result. All three attempts
stopped at the existing call cap with no IDs. The new parser limits
do not buy a larger work budget.

### After the review fixes, before prefix summaries

The rebuilt store admitted **649,090 records**, with 2,685,552 terms,
55,874,788 postings, 753,369,088 bytes of live pages and 1,074,495,488
bytes in the closed file. Repeated the reader measurements above with
the same seed and page schedule. One-minute load was 13.76–14.08 while
a separate bulk merge ran. Every successful selection returned the same
288 distinct IDs across the three walks.

| Request | Reader p50 ms | p95 ms | LMDB calls | Status |
| --- | ---: | ---: | ---: | ---: |
| 500 channels | 13.34 | 19.37 | 1043–1065 | 200 |
| 1,024 channels | 27.31 | 37.23 | 2083–2107 | 200 |
| 2,048 channels | 52.45 | 68.92 | 4125–4146 | 200 |
| 500 channels and 23 exclusions | 13.75 | 18.24 | 1069–1083 | 200 |
| 2,025 channels and 23 exclusions | 53.83 | 63.77 | 4104–4128 | 200 |
| 2,048 channels and 23 exclusions | 1.21 | 1.37 | 0 | 400 |
| Music tag excluding 2,047 channels | 9.20 | 11.72 | 2098–2116 | 200 |
| Either text word inside 2,048 channels | 166.71 | 183.81 | 4404–4589 | 200 |
| All streams by decreasing amount | 288.37 | 293.97 | 16384 | 422 |

The candidate node served 45 ordered comparisons four times, including
a two-word final-prefix request. All 180 matched a raw JSON scan.
The 24 complete list walks matched **1,499,056 locators** in order
including repeated membership across lists. No duplicates within a walk.
During the walks 84 socket samples of the node found no connection to
the build source. The test used the launcher through its image check,
without building the frontend or loading the homepage.

The first 100k real image also matched the stock read-only ARLMDB store
on all 12 core cases, a phrase and a prefix, including cursors and scores.
The image was 230,113,280 bytes. The local offset responder and populated
chunk store used no public transaction. A port-zero HTTP test inserted
a signed record between a frozen read and a mixed two-page walk.
See [review checks and removal audit](search-verification.md).
