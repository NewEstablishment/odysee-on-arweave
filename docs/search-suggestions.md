# Search bar and paged text measurements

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
those seeds. In the tables, “Above 128” counts stems in that raw
vocabulary. Sampling order depends on Python's set order, so percentages
can vary from an unseeded run.

POST every stem on loopback, with the same JSON shape as the page,
using a persistent connection, reconnecting after long pacing pauses. Use relevance, no cursor and a limit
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
