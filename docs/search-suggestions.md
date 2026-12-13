# Search bar and paged text measurements

## Legacy image

**No refusals in 102,192 suggestion requests.** The image contains
649,090 records and 1,227,511 indexed words. The new summaries use
5,275 keys, 171,741 key bytes and 463,126 value bytes. The LMDB leaf
pages attributed to the summaries occupied 1,327,104 bytes. The whole
image used 753,582,080 bytes of active tree pages in a closed file of
1,188,724,736 bytes. File growth alone also counts space awaiting reuse.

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
using one persistent connection. Use relevance, no cursor and a limit
of 5, 10, 15 or 20. Send no filter, just `nsfw=0`, just
`type=channel`, or both. Shuffle the combinations in each of three
rounds. Compare status, count and ordered ID digest across repeats.
Measure from sending the request through reading the body, excluding
parsing, browser debounce and hydration. Use median and nearest-rank
p99 in milliseconds. Include errors in latency and count them by HTTP
code and body. A zero covers all reasons.

102,192 requests at one-minute loads of 7.9–32.2. 100 exceeded 200 ms. Maximum 598.8 ms.

| Typed | Stems | Above 128 | Requests | Refusals | p50 / p99 ms | Over 200 ms | Maximum ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 400 | 396 (99.0%) | 19,200 | 0 | 13.6 / 105.5 | 50 | 519.6 |
| 3 | 400 | 357 (89.2%) | 19,200 | 0 | 9.4 / 67.5 | 14 | 331.9 |
| 4 | 324 | 156 (48.1%) | 15,552 | 0 | 8.8 / 66.3 | 7 | 598.8 |
| 5 | 244 | 56 (23.0%) | 11,712 | 0 | 8.0 / 59.6 | 9 | 431.8 |
| 6 | 168 | 22 (13.1%) | 8,064 | 0 | 7.3 / 50.0 | 3 | 365.5 |
| 7 | 121 | 9 (7.4%) | 5,808 | 0 | 6.8 / 43.2 | 1 | 283.7 |
| 8 | 72 | 3 (4.2%) | 3,456 | 0 | 6.4 / 36.3 | 2 | 296.9 |
| whole | 400 | 126 (31.5%) | 19,200 | 0 | 7.6 / 60.7 | 14 | 467.7 |

### No filter

| Typed | 5 | 10 | 15 | 20 | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 | 6.6 / 29.2 | 7.4 / 30.1 | 8.4 / 45.4 | 9.2 / 52.2 | 0 |
| 3 | 6.6 / 30.2 | 7.6 / 44.4 | 8.5 / 48.2 | 9.4 / 58.4 | 0 |
| 4 | 7.3 / 42.2 | 8.4 / 81.2 | 8.9 / 100.3 | 9.6 / 83.7 | 0 |
| 5 | 7.0 / 46.7 | 7.7 / 50.6 | 8.5 / 84.9 | 9.1 / 73.8 | 0 |
| 6 | 6.8 / 25.2 | 7.5 / 71.7 | 7.8 / 56.0 | 8.0 / 38.4 | 0 |
| 7 | 6.5 / 36.2 | 7.0 / 48.5 | 7.0 / 42.3 | 7.6 / 41.9 | 0 |
| 8 | 6.3 / 22.6 | 6.5 / 81.6 | 6.6 / 39.1 | 7.4 / 29.6 | 0 |
| whole | 6.4 / 38.6 | 7.0 / 41.1 | 7.7 / 49.5 | 8.2 / 73.2 | 0 |

### nsfw = 0

| Typed | 5 | 10 | 15 | 20 | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 | 6.6 / 36.1 | 7.4 / 40.3 | 8.3 / 39.6 | 9.2 / 50.5 | 0 |
| 3 | 6.7 / 32.1 | 7.7 / 43.5 | 8.5 / 62.6 | 9.6 / 57.2 | 0 |
| 4 | 7.3 / 36.8 | 8.2 / 46.5 | 9.1 / 90.1 | 9.8 / 79.4 | 0 |
| 5 | 7.2 / 27.8 | 8.3 / 62.8 | 9.0 / 105.5 | 9.4 / 67.2 | 0 |
| 6 | 6.8 / 46.4 | 7.6 / 49.9 | 8.2 / 60.8 | 8.3 / 61.7 | 0 |
| 7 | 6.7 / 25.0 | 7.0 / 44.9 | 7.3 / 92.2 | 7.7 / 65.4 | 0 |
| 8 | 6.1 / 20.9 | 6.8 / 42.5 | 7.1 / 107.9 | 7.4 / 37.7 | 0 |
| whole | 6.6 / 30.9 | 7.1 / 46.0 | 7.8 / 54.2 | 8.4 / 68.0 | 0 |

### type = channel

| Typed | 5 | 10 | 15 | 20 | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 | 26.4 / 150.1 | 26.7 / 127.8 | 27.5 / 159.8 | 27.4 / 140.9 | 0 |
| 3 | 11.2 / 68.0 | 11.4 / 73.2 | 11.7 / 78.3 | 12.1 / 69.8 | 0 |
| 4 | 8.9 / 71.9 | 9.0 / 44.0 | 8.7 / 52.9 | 9.3 / 67.0 | 0 |
| 5 | 7.6 / 40.6 | 7.6 / 32.4 | 7.7 / 70.3 | 7.8 / 46.7 | 0 |
| 6 | 6.7 / 39.3 | 6.9 / 52.9 | 7.1 / 38.2 | 6.8 / 33.2 | 0 |
| 7 | 6.5 / 33.3 | 6.5 / 35.0 | 6.6 / 40.7 | 6.4 / 45.0 | 0 |
| 8 | 6.0 / 20.9 | 5.9 / 32.7 | 6.0 / 23.3 | 6.1 / 22.6 | 0 |
| whole | 7.9 / 59.1 | 7.9 / 57.7 | 8.1 / 60.7 | 8.1 / 73.7 | 0 |

### type = channel and nsfw = 0

| Typed | 5 | 10 | 15 | 20 | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 | 26.9 / 121.0 | 27.0 / 112.2 | 27.8 / 133.3 | 27.9 / 132.4 | 0 |
| 3 | 11.5 / 74.2 | 11.9 / 97.4 | 12.5 / 83.1 | 12.6 / 92.1 | 0 |
| 4 | 9.0 / 83.3 | 9.1 / 87.5 | 9.2 / 53.1 | 9.3 / 56.5 | 0 |
| 5 | 7.8 / 61.5 | 8.1 / 56.5 | 8.1 / 70.3 | 8.1 / 60.1 | 0 |
| 6 | 7.3 / 52.3 | 7.1 / 75.1 | 7.0 / 26.2 | 7.5 / 67.6 | 0 |
| 7 | 6.5 / 41.3 | 6.7 / 27.6 | 6.6 / 38.6 | 6.7 / 34.1 | 0 |
| 8 | 6.2 / 23.4 | 6.2 / 27.6 | 6.4 / 53.5 | 6.2 / 26.9 | 0 |
| whole | 8.0 / 56.4 | 8.0 / 58.8 | 8.4 / 68.4 | 8.4 / 73.9 | 0 |

### Slow suggestions

The type restriction was the most expensive. A sparse matching subset
can require many more posting blocks to find five competitive scores.
Of the 100 requests above 200 ms, 76 included that restriction and 96
ran at a one-minute load of at least 15. No request shape had a median
above 151 ms. These are shared-host observations, without a scheduler
trace to attribute each stall.

The slowest request was `othe`, limit 10 with both filters. It had just
36 completions. The three HTTP times were 14.800, 598.759 and 17.036 ms.
Reader-only replay at load 8.24–8.35 spent 188 store calls, 500,646 returned bytes and
25,920 candidate slots on each pass. Its three times were 8.407, 7.227
and 7.666 ms. This outlier did not require an unusually broad expansion.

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

2,565 requests at one-minute loads of 13.0–13.3. 0 exceeded 200 ms. Maximum 174.1 ms.

| Mode | Sort | Words | nsfw = 0 | One channel | Both | Refused | p50 / p99 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| all | relevance | common | 0/90 | 0/90 | 0/90 | 0 | 8.3 / 12.0 |
| all | relevance | rare | 0/15 | 0/9 | 0/9 | 0 | 5.7 / 7.4 |
| all | newest | common | 0/90 | 0/90 | 0/90 | 0 | 6.5 / 11.7 |
| all | newest | rare | 0/15 | 0/9 | 0/9 | 0 | 6.5 / 8.5 |
| all | oldest | common | 0/90 | 0/90 | 0/90 | 0 | 6.2 / 8.7 |
| all | oldest | rare | 0/15 | 0/9 | 0/9 | 0 | 6.5 / 8.8 |
| phrase | relevance | common | 0/90 | 0/66 | 0/66 | 0 | 14.1 / 136.2 |
| phrase | relevance | rare | 0/9 | 0/9 | 0/9 | 0 | 6.8 / 9.4 |
| phrase | newest | common | 0/90 | 0/66 | 0/66 | 0 | 6.9 / 60.7 |
| phrase | newest | rare | 0/9 | 0/9 | 0/9 | 0 | 6.7 / 9.4 |
| phrase | oldest | common | 0/90 | 0/66 | 0/66 | 0 | 6.8 / 66.6 |
| phrase | oldest | rare | 0/9 | 0/9 | 0/9 | 0 | 7.2 / 8.5 |
| prefix | relevance | common | 0/90 | 0/90 | 0/90 | 0 | 21.1 / 42.7 |
| prefix | relevance | rare | 0/15 | 0/9 | 0/9 | 0 | 6.8 / 9.3 |
| prefix | newest | common | 0/90 | 0/90 | 0/90 | 0 | 7.6 / 26.9 |
| prefix | newest | rare | 0/15 | 0/9 | 0/9 | 0 | 6.6 / 8.8 |
| prefix | oldest | common | 0/90 | 0/90 | 0/90 | 0 | 7.4 / 12.6 |
| prefix | oldest | rare | 0/15 | 0/9 | 0/9 | 0 | 6.6 / 8.7 |

720 requests at one-minute loads of 30.2–31.0. 1 exceeded 200 ms. Maximum 306.2 ms.

| Word | No filter | nsfw = 0 | Channel | Both | Refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| bitcoin | 9.3 / 35.8 | 11.5 / 23.1 | 15.4 / 68.0 | 15.4 / 65.6 | 0 |
| crypto | 12.0 / 19.8 | 10.6 / 26.0 | 17.7 / 34.3 | 22.5 / 55.1 | 0 |
| game | 10.5 / 43.4 | 10.9 / 41.7 | 40.3 / 114.7 | 37.0 / 115.4 | 0 |
| how | 12.8 / 69.6 | 13.6 / 77.0 | 23.7 / 138.5 | 19.9 / 154.5 | 0 |
| linux | 13.8 / 33.3 | 11.4 / 26.0 | 15.3 / 31.9 | 15.3 / 150.1 | 0 |
| live | 12.8 / 52.7 | 13.1 / 33.7 | 25.8 / 71.8 | 30.7 / 306.2 | 0 |
| minecraft | 11.0 / 31.6 | 10.9 / 21.9 | 10.5 / 31.6 | 12.5 / 34.9 | 0 |
| music | 11.6 / 42.3 | 11.5 / 17.5 | 21.4 / 63.6 | 22.4 / 64.2 | 0 |
| new | 10.5 / 15.5 | 10.9 / 67.7 | 30.9 / 79.6 | 35.9 / 63.7 | 0 |
| news | 12.8 / 117.6 | 12.7 / 59.3 | 23.8 / 82.1 | 30.4 / 91.6 | 0 |
| odysee | 29.0 / 73.0 | 28.7 / 115.5 | 24.5 / 40.4 | 23.0 / 100.5 | 0 |
| review | 17.9 / 124.7 | 17.0 / 146.7 | 29.2 / 70.3 | 31.4 / 185.9 | 0 |
| the | 10.4 / 100.9 | 11.4 / 24.3 | 92.0 / 148.0 | 65.3 / 104.0 | 0 |
| trump | 13.3 / 36.5 | 10.9 / 24.9 | 14.9 / 23.5 | 17.9 / 55.8 | 0 |
| tutorial | 16.2 / 42.4 | 13.8 / 32.9 | 25.4 / 72.4 | 18.5 / 59.9 | 0 |

### Independent checks

The unfiltered `in go` phrase, newest first at 100, used to give 422.
Of 21,828 records containing both words, 98 had the phrase. The changed
reader returned all 98 in one page and all 98 oldest first at seven
per page in 15 pages. At load 15.81 three interleaved newest-first
reader runs took 188.027, 178.458 and 182.530 ms with 15,364 calls each.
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
The full module run on the candidate passed **554 of 554**.
