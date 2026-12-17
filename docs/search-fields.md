# Field policy and quoted pairs on format 6

The [node](../config.json) gives the title its weight. A stock instance
of the device counts each public key and value once. The candidate keeps
the existing [page requests](search-index.md#page-request-contract).
Rebuild the image and replay the live writes into an empty store. See
the [decision](../decisions/search-fields.md) and
[reproduction instructions](../scripts/search/README.md#two-million-rows-and-quoted-pairs).

## Bytes per record

The offline generator drew two million rows from the same 649,090 legacy
records for each version. Each build used ten workers and the measured
input vectors for that version. The live comparison used the same 500
newly signed root messages in each trial, each time writing through the
stock cache hook into a new tail above a separate two-million-row image.
Titles, descriptions and tags came from the export. The source cache is
excluded. All figures are medians of three independent stores.

| Store | Logical bytes | Active LMDB bytes | File bytes |
|---|---:|---:|---:|
| Frozen at `b850022e` | 660.236 | 1,098.457 | 1,283.170 |
| Frozen with fields and Unicode fix at `c4f7fcf3` | 664.930 | 1,104.249 | 1,295.401 |
| Frozen with quoted pairs at `5b8224e3` | 699.981 | 1,161.945 | 1,334.174 |
| Live at `b850022e` | 13,178.740 | 22,151.168 | 54,099.968 |
| Live at `5b8224e3` | 13,250.628 | 22,118.400 | 54,099.968 |

Logical size sums key and value bytes including paths. Active size counts
branch, leaf and overflow pages. The closed file includes reusable pages,
so differences of a few pages do not measure the encoded row size.
The four special prefixes gave way to the same length-delimited key as
every other exact field. The first step costs **4.694 bytes** per frozen
row. It includes the normalization change and the different encoding of
numeric slots. Quoted pairs add **35.051 bytes** per frozen row, including
55,002 more terms and 29,286,381 more postings. The live increase is
**71.888 bytes** per signed root. There are no extra pair keys in the tail.

## Quoted pairs

First I replayed the reported phrases on the untouched `b850022e`.
On the generated two million rows, newest refused `their of` and
`my with`. Oldest also refused `by do`. Relevance refused `not you` and
all 18 of the reported random pairs. These were first pages of 20 with
no filters. At 100, `not you` returned 80 with a cursor by newest and
422 by relevance. This generated corpus has 478 occurrences by document,
different from the reported 157. The closed 649,090-row legacy image
gave 18 relevance refusals at 20, excluding `not you`, and two refusals
under either date order. It also refused `not you` at 100 by relevance.

On format 6 all 24 named requests, including the four natural controls
and `in go`, answered in all three orders. Both requests for 100
`not you` hits returned 100. I walked all 19 originally failing pairs to
exhaustion in all three orders at 20 per page. All 3,474 returned IDs
and scores matched the scan, including all 478 for `not you` in each
order. That took 204 requests across 57 walks. The tokenizer drops the
single-byte `i` in `i am`, so that HTTP control only exercises `am`.

### Sample

[The sampler](../scripts/search/pairs.py) draws 1,024 distinct ordered
pairs without repeated words from 58 English words using Python 3.9 and
seed 20261213. At two million rows the word frequencies ranged from
93,287 to 1,021,177 documents.
Each HTTP request asks for the first 20, mode `phrase`, with no filters.
Three shuffled passes gave the same outcomes. The table counts each
pair once per sort. Every refusal was 422 `query-budget-exceeded`.

| Rows and format | Relevance | Newest | Oldest |
|---|---:|---:|---:|
| 2M, format 4 | 447/1,024 (43.65%) | 51/1,024 (4.98%) | 90/1,024 (8.79%) |
| 2M, format 6 | 0/1,024 | 0/1,024 | 0/1,024 |
| [44M, format 6](search-format6.md#quoted-pairs) | 132/1,024 (12.89%) | 42/1,024 (4.10%) | 42/1,024 (4.10%) |

Loopback HTTP milliseconds per request, median / p99 over three
interleaved passes. One-minute load ranges are from the shared host.
The first row includes refusals, so the timings describe observed
responses and do not estimate a speedup for an identical workload.

| Image and pass | Load | Relevance | Newest | Oldest |
|---|---:|---:|---:|---:|
| 2M format 4 | 6.3–26.6 | 105.5 / 232.1 | 57.8 / 212.2 | 57.1 / 209.2 |
| 2M format 6 | 13.3–33.6 | 20.5 / 130.7 | 11.5 / 108.5 | 12.4 / 95.3 |
| 2M format 6 repeat | 5.4–9.4 | 13.4 / 61.4 | 7.6 / 59.4 | 8.2 / 59.8 |

On format 4, another 295 newest and 257 oldest responses were short
pages with a cursor. At two million rows format 6 needed no short
continuations in the sample.
The [independent scorer](../scripts/search/search_pairs.erl) scans
adjacent tokens within each input value and computes scores from word
frequencies. It reads no postings. All 9,216 sampled responses and
216 additional control responses matched it, including the empty sets.

At 44 million the [format 6 measurement](search-format6.md) repeated
the same sample, checked the per-window cutoff and walked three common
phrases to the first relevance refusal. The
[earlier matrix](search-suggestions.md#text-pages-and-whole-word-examples-at-scale)
only exercised six common phrases with filters on format 4.

### Where the budget still runs out

One [additional ordered pair posting](search-index.md#quoted-pairs)
can rule out a co-occurrence only in a window where both words are
frequent. Sparse windows and overflow rows still need positions. A large
number of scattered candidates can consume the 16,384 calls, 96 MiB
or 16 million candidate slots. A relevance page must prove its top
results. A date page can yield a shorter proven prefix only when there
is one to return.

The reproducible boundary case puts the two words in reverse order
once per 32 rows across two million synthetic rows. The second pair
is omitted on the first such row of each 16,384-row window. Neither
requested phrase occurs. These are LMDB reads and lists in the device,
excluding AO-Core dispatch. Three interleaved runs agreed.

| Phrase | Co-occurrences per full window | Relevance | Newest | Oldest |
|---|---:|---:|---:|---:|
| `blue sea` | 512 | Empty in 83 calls | Empty in 83 | Empty in 85 |
| `oak ash` | 511 | 422 at 16,384 | 422 at 16,384 | 422 at 16,384 |

## Checks

* Stock v0.11.1 passed all 567 tests. The search device alone passed
  78 packaged tests with no application modules or configuration in
  its source directory. The seven application tests now run under
  `hb_odysee_search_test`. All six Forge archives verified.
* Removing key counts or default filters separately failed
  `unfamiliar_fields_test`. Ignoring weights failed `field_weights_test`.
  Ignoring the configured date failed `date_field_test`. Binding only
  the number of numeric columns failed `named_columns_test` on reordered
  fields. Disabling configured folding failed `filters_test`.
* `quoted_pairs_test_` exhausted 64 calls before the change. Omitting the
  overflow list or trusting the pair mask on a sparse window also failed
  it. The test checks repeated words, boundaries, three orders, a cursor
  and refusal at three calls.
* Removing Unicode character properties failed both
  `link_no_break_space_test` (U+00A0) and `link_line_separator_test`
  (U+2028). Comparing all legacy token streams found 123 changed records.
  HTTP checks by claim ID confirmed 125 added word memberships including
  15 for `music`, and one removed fragment where the old ASCII boundary
  split a word at a non-ASCII letter before a domain. The independent
  Python tokenizer agreed on all 126 differences.
* A rebuilt legacy image matched all 47 sampled requests in four passes
  and all 1,499,056 locators over 24 full walks. A fresh signed root,
  edit and deletion were visible in order over HTTP. Restart preserved
  the edit, then the deletion. On two million rows, six other complete
  walks matched 337 locators. Another 25 tie-heavy walks covered five
  page sizes and five sorts over two images and a tail.
