# Search bar and paged text measurements

Compare the [legacy export](#legacy-image) and [44 million generated
records](#44-million-generated-records). Both use the same sample.

## Legacy image

**No refusals in 102,192 suggestion requests.** The image contains
649,090 records and 1,227,511 indexed words. The new summaries use
5,275 keys, 171,741 key bytes and 463,126 value bytes. The LMDB leaf
pages attributed to the summaries occupied 1,327,104 to 1,343,488 bytes.
The three final dictionary passes took 1.960, 2.409 and 2.283 seconds
at one-minute loads of 4.5–13.2. The median whole image used 757,612,544
bytes of active tree pages in a closed file of 1,155,940,352 bytes.
File growth alone also counts space awaiting reuse.

Read the [selection rule](search-index.md#prefix-suggestions) before
interpreting recall. A broad prefix with a filter can miss a rare
completion even when the filtered result would be small. The selection
is local to each dictionary, independent of filters. The literal always
participates when present. Results can change when dictionaries change.

### Method

[Draw 400 title words](../scripts/search/README.md#search-bar-and-five-page-requests)
with replacement, weighted by distinct title occurrences. Retain ASCII
letters of length at least three. The reference scan found 360,355
distinct title words and 1,227,653 distinct words before indexing caps.
Use seed 20261213 and fix the Python hash seed at zero. All 2,129 stems
and counts matched a separate run of the original probe's sampler with
those seeds. In the legacy table, “Above 128” counts stems in that raw
vocabulary. Sampling order depends on Python's set order, so percentages
can vary from an unseeded run.

POST every stem on loopback, with the same JSON shape as the page,
using a persistent connection, reconnecting after long pacing pauses.
Use relevance, no cursor and a limit
of 5, 10, 15 or 20. Send no filter, just `nsfw=0`, just
`type=channel`, or both. Shuffle the combinations in each of three
rounds. Compare status, count and ordered ID digest across repeats.
Measure from sending the request through reading the body, excluding
parsing, browser debounce and hydration. Use median and nearest-rank
p99 in milliseconds. Include errors in latency and count them by HTTP
code and body. A zero covers all reasons.

102,192 requests at one-minute loads of 4.0–7.0. 0 exceeded 200 ms. Maximum 57.2 ms.

| Typed | Stems | Above 128 | Requests | Refusals | p50 / p99 ms | Over 200 ms | Maximum ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 400 | 396 (99.0%) | 19,200 | 0 | 5.1 / 8.1 | 0 | 18.5 |
| 3 | 400 | 357 (89.2%) | 19,200 | 0 | 4.5 / 7.3 | 0 | 57.2 |
| 4 | 324 | 156 (48.1%) | 15,552 | 0 | 4.7 / 8.2 | 0 | 14.4 |
| 5 | 244 | 56 (23.0%) | 11,712 | 0 | 4.6 / 8.1 | 0 | 26.2 |
| 6 | 168 | 22 (13.1%) | 8,064 | 0 | 4.3 / 7.6 | 0 | 15.7 |
| 7 | 121 | 9 (7.4%) | 5,808 | 0 | 4.1 / 7.0 | 0 | 10.9 |
| 8 | 72 | 3 (4.2%) | 3,456 | 0 | 4.0 / 6.9 | 0 | 9.4 |
| whole | 400 | 126 (31.5%) | 19,200 | 0 | 4.4 / 7.9 | 0 | 13.1 |

### No filter

| Typed | 5 | 10 | 15 | 20 | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 | 4.0 / 5.9 | 4.1 / 6.5 | 4.3 / 6.8 | 4.5 / 7.5 | 0 |
| 3 | 3.9 / 5.9 | 4.1 / 6.1 | 4.2 / 6.7 | 4.4 / 7.0 | 0 |
| 4 | 4.1 / 6.4 | 4.3 / 6.8 | 4.5 / 7.4 | 4.8 / 7.9 | 0 |
| 5 | 4.1 / 6.7 | 4.3 / 6.5 | 4.5 / 7.7 | 4.7 / 7.8 | 0 |
| 6 | 4.0 / 6.2 | 4.2 / 6.7 | 4.3 / 7.6 | 4.5 / 6.9 | 0 |
| 7 | 3.9 / 5.9 | 4.1 / 6.1 | 4.2 / 6.3 | 4.4 / 8.0 | 0 |
| 8 | 3.8 / 7.1 | 4.0 / 6.5 | 4.2 / 6.8 | 4.3 / 6.5 | 0 |
| whole | 3.9 / 6.2 | 4.1 / 6.5 | 4.2 / 6.8 | 4.4 / 7.4 | 0 |

### nsfw = 0

| Typed | 5 | 10 | 15 | 20 | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 | 3.9 / 6.0 | 4.0 / 6.5 | 4.2 / 7.0 | 4.3 / 7.7 | 0 |
| 3 | 3.8 / 5.7 | 4.0 / 6.2 | 4.2 / 6.5 | 4.3 / 7.1 | 0 |
| 4 | 4.0 / 6.6 | 4.2 / 6.9 | 4.5 / 7.7 | 4.6 / 7.7 | 0 |
| 5 | 4.0 / 7.1 | 4.3 / 7.7 | 4.5 / 7.9 | 4.7 / 8.3 | 0 |
| 6 | 4.0 / 6.2 | 4.1 / 7.6 | 4.3 / 7.7 | 4.5 / 7.3 | 0 |
| 7 | 3.9 / 6.2 | 4.1 / 6.4 | 4.1 / 6.2 | 4.4 / 7.0 | 0 |
| 8 | 3.8 / 5.7 | 4.0 / 7.0 | 4.1 / 6.1 | 4.3 / 6.8 | 0 |
| whole | 3.9 / 6.1 | 4.0 / 6.6 | 4.2 / 6.8 | 4.4 / 7.5 | 0 |

### type = channel

| Typed | 5 | 10 | 15 | 20 | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 | 5.8 / 8.6 | 5.9 / 8.6 | 6.0 / 8.4 | 6.1 / 8.8 | 0 |
| 3 | 4.7 / 7.2 | 4.8 / 7.3 | 4.9 / 7.4 | 5.0 / 7.7 | 0 |
| 4 | 4.6 / 8.0 | 4.8 / 8.1 | 4.9 / 8.9 | 4.9 / 8.7 | 0 |
| 5 | 4.5 / 8.2 | 4.6 / 8.2 | 4.7 / 8.2 | 4.7 / 8.3 | 0 |
| 6 | 4.2 / 7.7 | 4.3 / 7.5 | 4.4 / 7.7 | 4.4 / 7.7 | 0 |
| 7 | 3.9 / 6.6 | 4.0 / 6.9 | 4.1 / 7.0 | 4.2 / 7.3 | 0 |
| 8 | 3.9 / 6.4 | 3.9 / 6.9 | 3.8 / 6.7 | 3.9 / 7.1 | 0 |
| whole | 4.5 / 7.9 | 4.5 / 8.1 | 4.6 / 8.4 | 4.7 / 8.2 | 0 |

### type = channel and nsfw = 0

| Typed | 5 | 10 | 15 | 20 | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 | 6.0 / 8.5 | 6.1 / 8.2 | 6.2 / 8.5 | 6.3 / 8.8 | 0 |
| 3 | 4.9 / 7.3 | 5.0 / 7.5 | 5.1 / 8.1 | 5.3 / 7.6 | 0 |
| 4 | 4.9 / 8.8 | 4.9 / 8.4 | 5.0 / 8.5 | 5.1 / 8.6 | 0 |
| 5 | 4.7 / 7.9 | 4.8 / 8.4 | 4.8 / 8.7 | 4.9 / 8.5 | 0 |
| 6 | 4.4 / 7.4 | 4.5 / 8.0 | 4.6 / 8.0 | 4.6 / 7.8 | 0 |
| 7 | 4.2 / 7.1 | 4.2 / 7.6 | 4.2 / 7.6 | 4.2 / 7.0 | 0 |
| 8 | 4.0 / 7.4 | 4.1 / 7.1 | 4.1 / 7.1 | 4.1 / 7.3 | 0 |
| whole | 4.6 / 8.1 | 4.7 / 8.5 | 4.8 / 8.6 | 4.9 / 8.5 | 0 |

### Slow suggestions

No request in this final legacy run exceeded 200 ms. A run with the
earlier reader and a higher system load (7.9–32.2) had 100 over that
threshold. Of those, 76 included the type filter and 96 ran at a
one-minute load of at least 15. The slowest was `othe`, limit 10 with
both filters, at 14.800, 598.759 and 17.036 ms. It had 36 completions.
These observations cannot isolate the effect of scheduling.

The final reader constructs sparse masks one lane at a time and
discards low impacts before fetching filters for a full ranked page.
Every ordered result matched the earlier reader across the 102,192
requests. An intervening run lost the connection during the first
rate-limit pause after 8,900 responses. It was discarded in full.
The client now closes before long pauses and still aborts on a failed
POST.

### Text pages and whole-word examples

Request 20 at a time through page five, stopping on end or error. Repeat
all 243 starts three times. Each cell gives refusals divided by actual
page requests, including the first. Use channel
`9ea16359beea98e6b69a1e61893c46f04e8c5d9f` for the channel restriction,
and `until=1797173915` on newest. The second table gives p50 / p99
across four suggestion limits for each of the original examples.

| Mode | Frequent inputs | Less frequent inputs |
| --- | --- | --- |
| All | the, the and, music video, how to, in go, in the | photosynthesis, the photosynthesis, quokka |
| Phrase | how to, of the, in the, what is, in go, music video | and photosynthesis, of photosynthesis, the quokka |
| Prefix | th, in, ne, game, music, the | photosynthesi, the photosynthesi, quokk |

2,565 requests at one-minute loads of 11.2–11.4. 0 exceeded 200 ms. Maximum 122.6 ms.

| Mode | Sort | Words | nsfw = 0 | One channel | Both | Refused | p50 / p99 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| all | relevance | common | 0/90 | 0/90 | 0/90 | 0 | 5.9 / 8.1 |
| all | relevance | rare | 0/15 | 0/9 | 0/9 | 0 | 4.2 / 5.2 |
| all | newest | common | 0/90 | 0/90 | 0/90 | 0 | 4.7 / 6.4 |
| all | newest | rare | 0/15 | 0/9 | 0/9 | 0 | 4.6 / 5.3 |
| all | oldest | common | 0/90 | 0/90 | 0/90 | 0 | 4.6 / 5.1 |
| all | oldest | rare | 0/15 | 0/9 | 0/9 | 0 | 4.6 / 5.6 |
| phrase | relevance | common | 0/90 | 0/66 | 0/66 | 0 | 7.0 / 118.3 |
| phrase | relevance | rare | 0/9 | 0/9 | 0/9 | 0 | 4.7 / 5.4 |
| phrase | newest | common | 0/90 | 0/66 | 0/66 | 0 | 5.0 / 49.7 |
| phrase | newest | rare | 0/9 | 0/9 | 0/9 | 0 | 4.7 / 5.2 |
| phrase | oldest | common | 0/90 | 0/66 | 0/66 | 0 | 4.9 / 50.8 |
| phrase | oldest | rare | 0/9 | 0/9 | 0/9 | 0 | 4.6 / 5.9 |
| prefix | relevance | common | 0/90 | 0/90 | 0/90 | 0 | 6.6 / 8.4 |
| prefix | relevance | rare | 0/15 | 0/9 | 0/9 | 0 | 4.9 / 6.5 |
| prefix | newest | common | 0/90 | 0/90 | 0/90 | 0 | 5.0 / 6.9 |
| prefix | newest | rare | 0/15 | 0/9 | 0/9 | 0 | 4.7 / 5.7 |
| prefix | oldest | common | 0/90 | 0/90 | 0/90 | 0 | 4.8 / 6.0 |
| prefix | oldest | rare | 0/15 | 0/9 | 0/9 | 0 | 4.7 / 5.9 |

720 requests at one-minute loads of 11.3–11.3. 0 exceeded 200 ms. Maximum 8.8 ms.

| Word | No filter | nsfw = 0 | Channel | Both | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| bitcoin | 4.9 / 5.5 | 5.2 / 5.9 | 5.5 / 5.8 | 5.7 / 7.7 | 0 |
| crypto | 4.9 / 5.6 | 5.1 / 5.4 | 5.9 / 6.4 | 6.0 / 6.3 | 0 |
| game | 4.8 / 5.5 | 4.9 / 5.3 | 6.6 / 7.2 | 7.0 / 8.2 | 0 |
| how | 4.9 / 5.7 | 5.0 / 5.5 | 5.8 / 6.3 | 6.2 / 7.6 | 0 |
| linux | 5.1 / 5.4 | 4.9 / 5.2 | 5.5 / 6.1 | 5.7 / 6.1 | 0 |
| live | 5.1 / 6.5 | 5.1 / 5.3 | 6.2 / 6.5 | 6.4 / 6.8 | 0 |
| minecraft | 5.0 / 5.3 | 4.8 / 5.3 | 5.2 / 6.1 | 5.2 / 5.7 | 0 |
| music | 4.9 / 5.4 | 4.9 / 5.5 | 6.1 / 6.5 | 6.2 / 6.6 | 0 |
| new | 5.1 / 5.5 | 5.2 / 6.6 | 6.6 / 7.8 | 6.8 / 7.5 | 0 |
| news | 5.0 / 5.7 | 5.0 / 5.9 | 6.1 / 6.3 | 6.2 / 6.9 | 0 |
| odysee | 6.5 / 7.5 | 6.5 / 7.2 | 6.7 / 7.1 | 6.7 / 7.5 | 0 |
| review | 5.8 / 6.6 | 5.8 / 6.4 | 7.7 / 8.3 | 7.7 / 8.8 | 0 |
| the | 4.8 / 5.3 | 4.8 / 6.1 | 7.3 / 8.2 | 7.5 / 8.2 | 0 |
| trump | 4.9 / 5.3 | 5.0 / 6.3 | 5.3 / 5.9 | 5.5 / 5.9 | 0 |
| tutorial | 5.9 / 6.6 | 5.9 / 6.8 | 6.3 / 7.1 | 6.6 / 7.0 | 0 |

### Independent checks

The unfiltered `in go` phrase, newest first at 100, used to give 422.
Of 21,828 records containing both words, 98 had the phrase. The changed
reader returned all 98 in one page and all 98 oldest first at seven
per page in 15 pages. At load 11.48–11.52 the final interleaved newest-first
reader runs took 137.638, 134.083 and 142.651 ms with 15,363 calls each.
A separate HTTP replay at load 11.52–11.74 took 155.730, 154.096 and
150.973 ms at 100 per page.
The reader now checks adjacency once per compressed group before
loading any winning locators. A separate change lets an oldest-first
walk enter a long initial date tie in ID order. The 2,565 text pages
had the same IDs and statuses before and after that change.

All **44 complete walks** matched the independent scan in order, with
no omissions or duplicates. These include 32 phrase walks and 12 prefix
walks. Six broad stems used a separate document-frequency count and
sort in a busy channel. They were `th`, `the`, `in`, `new`, `music`
and `li`. The general page replay also matched 47 requests four times
and the 24 full list walks matched all 1,499,056 locators.

### Guards

The original reader failed the eleven breadth tests below before the
change and again when put back. With the change they passed in both
source and package. The cutoff control `prefix_128_test` requires the
last low-frequency completion to survive. The first three tests use
exact dictionary sizes, including the literal when present.

| Guard | What would break |
| --- | --- |
| `prefix_129_test`, `prefix_1000_test`, `prefix_50000_test_` | A large dictionary causes a refusal. |
| `prefix_exact_test`, `prefix_selection_test` | A rare literal is lost, or winners differ from a separate frequency and byte sort. |
| `prefix_filtered_test` | Type or mature-content constraints change expansion or leak other hits. |
| `prefix_images_test`, `prefix_tail_test` | A disjoint segment or a tail completion disappears. |
| `prefix_live_selection_test`, `expansion_test` | A broad live dictionary refuses or chooses the wrong byte range. |
| `prefix_after_write_test` | A cursor fails or repeats an earlier ID after a write. |

`prefix_overlap_test` separately failed with the overlapping-term
scoring change removed. `phrase_group_test` failed on the old verifier
and passed at exactly 21 calls, still refusing at 20. Removing the
initial-tie seek failed `oldest_budget_test_` with 16,993 tied records.
`configured_search_test` failed on the old standalone configuration.
Three separate removals of the word, prefix and amount pruning
rules each broke `ranked_columns_test_`. Dropping the minimum phrase
impacts broke `phrase_score_test_`. Removing the date checkpoint,
retaining its incomplete reverse tie, or disabling the seek after an
unmatched date each broke `phrase_checkpoint_test_`. The full module
run on the final candidate passed **560 of 560**. Six self-contained
device archives passed package verification.

## 44 million generated records

**No refusals in 102,192 requests.** This run used the final reader
with the second full-size image, a clean writable tail and the same
16 combinations per stem. The first image also answered all 102,192
requests. HTTP status, result count and ordered ID digest agreed for
every request between runs. The first used the same prefix reader
before the final date and phrase changes.

“Above 128” here counts indexed words in the generated dictionary.
For each of the 1,340 distinct sampled stems I listed up to 129 words
from the stem, counted those with that prefix, and checked that exactly
the broad cases had an eight-word summary. All 400 two-letter samples
were broad. So were 275 whole words. The tables below use HTTP p50 /
p99 in milliseconds, with repeat draws included. They measure how
often the request can be served. Recall over omitted completions was
not measured.

102,192 requests at one-minute loads of 3.6–9.6. 7 exceeded 200 ms. Maximum 221.5 ms.

| Typed | Stems | Above 128 | Requests | Refusals | p50 / p99 ms | Over 200 ms | Maximum ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 400 | 400 (100.0%) | 19,200 | 0 | 5.9 / 64.9 | 0 | 99.6 |
| 3 | 400 | 395 (98.8%) | 19,200 | 0 | 5.8 / 82.1 | 1 | 206.4 |
| 4 | 324 | 307 (94.8%) | 15,552 | 0 | 6.6 / 96.3 | 3 | 221.5 |
| 5 | 244 | 195 (79.9%) | 11,712 | 0 | 7.5 / 129.3 | 0 | 199.2 |
| 6 | 168 | 104 (61.9%) | 8,064 | 0 | 8.2 / 151.7 | 0 | 187.9 |
| 7 | 121 | 58 (47.9%) | 5,808 | 0 | 8.2 / 150.0 | 0 | 186.9 |
| 8 | 72 | 30 (41.7%) | 3,456 | 0 | 8.6 / 140.4 | 0 | 178.3 |
| whole | 400 | 275 (68.8%) | 19,200 | 0 | 6.4 / 137.5 | 3 | 213.9 |

### No filter

| Typed | 5 | 10 | 15 | 20 | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 | 4.7 / 6.8 | 5.1 / 8.0 | 5.4 / 9.1 | 5.7 / 10.1 | 0 |
| 3 | 4.3 / 6.8 | 4.6 / 7.6 | 4.8 / 9.4 | 5.0 / 12.6 | 0 |
| 4 | 4.2 / 7.4 | 4.5 / 8.9 | 4.7 / 10.6 | 4.9 / 13.5 | 0 |
| 5 | 4.2 / 8.2 | 4.5 / 11.6 | 4.7 / 15.4 | 5.0 / 20.6 | 0 |
| 6 | 4.2 / 10.5 | 4.5 / 17.1 | 4.7 / 24.0 | 5.0 / 31.2 | 0 |
| 7 | 4.2 / 10.6 | 4.5 / 18.1 | 4.8 / 24.4 | 5.2 / 31.0 | 0 |
| 8 | 4.2 / 10.9 | 4.5 / 17.5 | 4.8 / 24.9 | 5.0 / 34.2 | 0 |
| whole | 4.3 / 9.3 | 4.5 / 13.7 | 4.8 / 17.7 | 5.0 / 23.2 | 0 |

### nsfw = 0

| Typed | 5 | 10 | 15 | 20 | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 | 5.0 / 7.8 | 5.3 / 8.5 | 5.7 / 9.3 | 6.0 / 9.8 | 0 |
| 3 | 4.5 / 7.2 | 4.8 / 8.0 | 5.0 / 10.0 | 5.3 / 13.9 | 0 |
| 4 | 4.4 / 7.6 | 4.7 / 8.9 | 4.9 / 11.0 | 5.2 / 13.8 | 0 |
| 5 | 4.4 / 8.5 | 4.7 / 12.3 | 5.0 / 16.7 | 5.2 / 21.9 | 0 |
| 6 | 4.4 / 11.0 | 4.7 / 17.9 | 5.0 / 24.7 | 5.3 / 32.1 | 0 |
| 7 | 4.4 / 11.1 | 4.8 / 18.7 | 5.1 / 26.5 | 5.5 / 31.9 | 0 |
| 8 | 4.4 / 11.7 | 4.9 / 18.8 | 5.1 / 26.0 | 5.4 / 33.0 | 0 |
| whole | 4.5 / 8.8 | 4.8 / 13.8 | 5.1 / 18.2 | 5.3 / 24.6 | 0 |

### type = channel

| Typed | 5 | 10 | 15 | 20 | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 | 5.5 / 63.7 | 6.8 / 62.4 | 8.2 / 65.5 | 9.6 / 65.7 | 0 |
| 3 | 7.3 / 78.3 | 11.2 / 81.7 | 15.6 / 81.5 | 19.9 / 74.2 | 0 |
| 4 | 43.1 / 108.6 | 44.0 / 102.1 | 44.3 / 106.8 | 45.6 / 105.5 | 0 |
| 5 | 45.6 / 138.3 | 46.4 / 140.3 | 46.8 / 138.3 | 47.6 / 136.9 | 0 |
| 6 | 42.8 / 150.6 | 43.8 / 151.7 | 45.3 / 150.5 | 46.3 / 149.9 | 0 |
| 7 | 40.8 / 151.3 | 41.0 / 151.0 | 42.3 / 155.3 | 43.1 / 149.6 | 0 |
| 8 | 36.2 / 134.3 | 37.0 / 135.3 | 37.9 / 133.5 | 39.2 / 150.9 | 0 |
| whole | 35.5 / 141.4 | 36.3 / 150.6 | 36.8 / 151.0 | 38.4 / 150.5 | 0 |

### type = channel and nsfw = 0

| Typed | 5 | 10 | 15 | 20 | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 | 5.9 / 72.9 | 7.5 / 76.7 | 9.1 / 74.7 | 10.6 / 75.1 | 0 |
| 3 | 8.3 / 92.9 | 13.4 / 90.5 | 18.4 / 94.9 | 23.9 / 96.4 | 0 |
| 4 | 49.9 / 109.6 | 51.2 / 115.8 | 52.5 / 119.5 | 54.3 / 117.4 | 0 |
| 5 | 53.4 / 151.9 | 54.1 / 158.6 | 55.3 / 160.5 | 56.4 / 152.3 | 0 |
| 6 | 50.1 / 163.8 | 51.6 / 163.5 | 52.7 / 167.6 | 54.2 / 166.4 | 0 |
| 7 | 52.2 / 164.0 | 51.7 / 166.2 | 51.9 / 166.0 | 53.5 / 167.7 | 0 |
| 8 | 41.3 / 149.4 | 42.8 / 155.3 | 42.9 / 149.7 | 46.4 / 147.7 | 0 |
| whole | 45.2 / 156.1 | 45.6 / 158.9 | 46.0 / 165.1 | 47.4 / 166.5 | 0 |

### Requests over 200 ms

All seven used `type=channel`. Six also used `nsfw=0`. They spanned
three stems with 92, 115 and 119 completions. All were below the
summary threshold, so the reader had to consider every completion.
A selective filter can leave the winning score low for many windows.
Until that score rises the reader must keep merging alternative word
streams and testing their filter masks, even if few candidates survive.

* With 15 requested, `fica` had a median of 6.9 ms without filters,
  7.6 with the mature-content exclusion, 166.0 with channel type and
  177.7 with both. Its maximum with both was 221.5. In three separate
  reader replays with both filters it spent 3,160 calls, 18,140,843
  returned bytes and 1,152 candidate slots per request.
* With 10 requested, `enx` took 12.0 ms without filters and 180.7 with
  channel type. Replaying the latter spent 607 calls, 2,219,219 bytes
  and 640 candidate slots. Each window still has 119 alternative
  streams to consider. The reader replays used one-minute loads of
  5.5–6.0 and recorded the three counters in the request process.
* The first image had 14 over 200 ms at loads of 3.9–10.2. All had
  channel type. The slowest was `all`, limit 10, both filters, at
  400.9 ms. Its other eight HTTP observations took 63.9–74.8 ms.
  Three direct replays took 60.0–61.2 ms at loads of 5.2–5.4, using
  6,278 calls and 38,360,135 bytes. The isolated extra delay remains
  unexplained.

### Text pages and whole-word examples at scale

The [same 243 starts](#text-pages-and-whole-word-examples) used 20
results per page through page five, with three shuffled repetitions.
This table counts refusals over requests in each cell, including cases
where the first page was empty. “One channel” restricts the creator.
In the second table “Channel” filters on the type of the result.

2,889 requests at one-minute loads of 7.4–9.1. 0 exceeded 200 ms. Maximum 138.0 ms.

| Mode | Sort | Words | nsfw = 0 | One channel | Both | Refused | p50 / p99 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| all | relevance | common | 0/90 | 0/90 | 0/90 | 0 | 7.6 / 122.4 |
| all | relevance | rare | 0/45 | 0/9 | 0/9 | 0 | 7.2 / 18.1 |
| all | newest | common | 0/90 | 0/90 | 0/90 | 0 | 4.8 / 6.7 |
| all | newest | rare | 0/45 | 0/9 | 0/9 | 0 | 6.6 / 59.8 |
| all | oldest | common | 0/90 | 0/90 | 0/90 | 0 | 5.0 / 6.4 |
| all | oldest | rare | 0/45 | 0/9 | 0/9 | 0 | 6.2 / 62.1 |
| phrase | relevance | common | 0/90 | 0/78 | 0/78 | 0 | 8.8 / 118.5 |
| phrase | relevance | rare | 0/33 | 0/9 | 0/9 | 0 | 37.9 / 64.7 |
| phrase | newest | common | 0/90 | 0/78 | 0/78 | 0 | 5.7 / 110.9 |
| phrase | newest | rare | 0/33 | 0/9 | 0/9 | 0 | 11.6 / 59.9 |
| phrase | oldest | common | 0/90 | 0/78 | 0/78 | 0 | 5.6 / 121.0 |
| phrase | oldest | rare | 0/33 | 0/9 | 0/9 | 0 | 11.9 / 59.7 |
| prefix | relevance | common | 0/90 | 0/90 | 0/90 | 0 | 7.0 / 18.0 |
| prefix | relevance | rare | 0/45 | 0/9 | 0/9 | 0 | 35.2 / 90.6 |
| prefix | newest | common | 0/90 | 0/90 | 0/90 | 0 | 5.3 / 6.9 |
| prefix | newest | rare | 0/45 | 0/9 | 0/9 | 0 | 10.4 / 80.2 |
| prefix | oldest | common | 0/90 | 0/90 | 0/90 | 0 | 5.4 / 7.2 |
| prefix | oldest | rare | 0/45 | 0/9 | 0/9 | 0 | 11.1 / 84.6 |

720 requests at one-minute loads of 8.8–9.1. 0 exceeded 200 ms. Maximum 98.5 ms.

| Word | No filter | nsfw = 0 | Channel | Both | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| bitcoin | 4.8 / 5.7 | 4.8 / 7.7 | 13.9 / 22.5 | 16.5 / 29.6 | 0 |
| crypto | 4.9 / 6.9 | 4.8 / 6.2 | 6.2 / 8.9 | 6.5 / 8.3 | 0 |
| game | 4.7 / 6.6 | 5.3 / 6.8 | 6.0 / 8.1 | 5.7 / 9.3 | 0 |
| how | 5.1 / 7.1 | 5.3 / 6.5 | 11.6 / 15.6 | 12.2 / 21.0 | 0 |
| linux | 4.3 / 5.8 | 4.6 / 5.7 | 6.9 / 10.7 | 8.4 / 11.8 | 0 |
| live | 5.2 / 6.5 | 5.3 / 6.8 | 10.3 / 16.5 | 11.2 / 16.9 | 0 |
| minecraft | 4.5 / 6.0 | 4.7 / 6.0 | 15.6 / 25.1 | 16.7 / 29.0 | 0 |
| music | 5.0 / 6.4 | 5.3 / 7.3 | 5.3 / 7.0 | 5.6 / 7.6 | 0 |
| new | 5.1 / 6.3 | 5.3 / 6.8 | 6.1 / 7.6 | 6.5 / 8.6 | 0 |
| news | 4.8 / 6.7 | 4.9 / 6.1 | 5.4 / 8.5 | 5.8 / 8.3 | 0 |
| odysee | 5.1 / 6.0 | 5.1 / 7.6 | 61.8 / 66.2 | 69.3 / 77.0 | 0 |
| review | 4.7 / 6.7 | 4.7 / 6.1 | 10.4 / 14.1 | 11.7 / 17.9 | 0 |
| the | 5.1 / 6.0 | 5.3 / 6.7 | 5.3 / 7.2 | 5.3 / 6.0 | 0 |
| trump | 5.0 / 5.8 | 4.6 / 6.4 | 72.5 / 84.2 | 85.7 / 98.5 | 0 |
| tutorial | 4.7 / 5.3 | 4.9 / 6.1 | 12.0 / 18.8 | 15.7 / 21.7 | 0 |

### Full-size controls

The [independent scan](../scripts/search/search_page_reference.erl)
found and sorted all 6,647 documents containing the phrase `in go`.
On two independently built images the node returned all
6,647 in each date order at limit 100, in 74 pages newest first and
76 oldest first. The first pages held 92 and 93. The second image
also matched every ID and integer score in the first ten relevance
pages at 20 with `nsfw=0`. At 100 by relevance without filters the
reader still hit the call budget. There is no safe date checkpoint
for a partially ranked page.

With the first reader, the T2 related request exhausted 16 million
candidate slots and the T3 Shorts request exhausted 16,384 store
calls. On the same image, screening the necessary word and scoring
before opening the numeric groups reduced T2 to 207,560 slots and
8,694 calls, T3 to 149,260 slots and 5,731 calls. The new top 20 and
top 50 both agreed with the exhaustive scan. These are device charges.
AO-Core can perform additional calls around a request.

The [remaining 422 requests](search-index.md#reproducing-remaining-refusals)
include T4 ordered by amount. On the first full image I sent that
request three times over HTTP, together with the narrower date range
and the three alternative orders. All three original requests returned
`query-budget-exceeded`, and each variant returned 24 hits on all
three trials. The independent scan found 16,980 numeric groups to
inspect before allowing for the other reads in the request.
