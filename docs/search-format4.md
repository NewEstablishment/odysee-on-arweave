# Configured search at 44 million documents

**All six full-size builds met all round-1 targets.** The median raw
build including setup took **5,407.456 s** and used a **42.704 GB**
closed LMDB file. A signed write cost **324 µs** more on average with
the hook. Searching two common words took **1.581 ms at p95** in the
node. The [HTTP suggestions and five-page text requests](search-suggestions.md)
all answered at both sizes. The [remaining refusals](search-index.md#reproducing-remaining-refusals)
included an ordinary channel search ordered by amount, an order since
removed. These extra requests had no round-1 latency target.

## Targets at 44 million

The [original measurements](search-index-results.md) are marked R1.
Both formats used local LMDB. Page timings here include AO-Core and
reading the winning locators. They exclude HTTP and hydration. The
first three query rows compare common and rare search workloads.
The terms and frequencies changed with the field policy. The
[case definitions](#cases) also include the original literal queries.

| Target | Limit | Raw R1 | Raw current | Vectors R1 | Vectors current |
| --- | ---: | ---: | ---: | ---: | ---: |
| Closed file | 50 GB | 29.773–29.814 GB | 42.704–42.713 GB | 29.736–29.931 GB | 42.689–42.706 GB |
| Build including setup | 6 hours | 4,702.122–4,930.969 s | 5,396.086–5,447.975 s | 2,094.325–2,569.097 s | 2,800.280–2,908.767 s |
| Very common word p95 | 20 ms | 0.473 ms | 1.068 ms | 0.667 ms | 0.892 ms |
| Two common words p95 | 150 ms | 27.328 ms | 1.581 ms | 31.448 ms | 1.310 ms |
| Rare plus common p95 | 50 ms | 5.299 ms | 3.945 ms | 7.603 ms | 3.419 ms |
| Natural disjoint pair p95 | 500 ms | 85.172 ms | 94.709 ms | 101.182 ms | 91.638 ms |
| Dense disjoint pair p95 | 500 ms | 37.302 ms | 41.946 ms | 42.793 ms | 38.520 ms |
| Newest channel p95 | 10 ms | 0.377 ms | 0.918 ms | 0.609 ms | 0.703 ms |
| Newest tag p95 | 10 ms | 0.331 ms | 0.844 ms | 0.565 ms | 0.671 ms |
| Mean added hook cost | 2 ms | 0.123 ms | 0.324 ms | 0.140 ms | 0.327 ms |

## Inputs and method

* Use the candidate field and revision policy, removed from
  `config.json` after `05cdd16`, on unmodified HyperBEAM v0.11.1
  (`acb90b141`), OTP 28.5, an 18-core machine with 128 GB shared with
  other work. The [reproduction
  guide](../scripts/search/README.md) covers the builder, scorer
  and HTTP checks. The [scale decision](../decisions/search-scale.md)
  and [prefix decision](../decisions/search-suggestions.md) explain
  the changes since R1.
* Use the retained export. The importer admitted 649,090 legacy rows
  with matching immutable locators. It determined the release clock,
  media, tags and effective amount before analysis. No remote fetch,
  verification of the original chain or re-signing of imported data
  enters the timed build. The input population differs slightly from
  the first campaign's 649,646 claims and seven messages.
* Resample entire documents after a deterministic shuffle. Assign
  empirical time quantiles independently. Fit distinct-count growth
  over 500,000–649,090 rows. The exponents were 0.581 for words, 0.726
  for tags and 0.315 for channels. Give singletons new spellings on
  subsequent cycles, including the corresponding phrase positions.
  Preserve a distinct exact identity for each generated record.
  Add a pair of mutually exclusive terms to separate quarters.
  Generated data retains the within-record correlations of a finite
  set of templates. It repeats common phrases and loses correlations
  between date and topic. No claim is made about human relevance.
* At 100k, the shuffled real input had 8,601,713 postings and 411,347
  distinct words. The generated control had 8,664,126 postings and
  408,479 words, including the planted negative test. The first 100k
  in export order had 7,331,853 postings and 413,449 words. Use that
  last, unshuffled slice for the real timing rows, as in R1.
* Alternate the two 100k builds three times with eight workers, both
  starting from text. For each larger size use twelve workers. Cycle
  through 1M, 10M and 44M three times per source type, keeping one
  full-size image on disk at a time. The first full-size vector image
  was retained during reader tuning. Its core, page, write, live and
  walk checks were repeated with the final reader. All six images
  have the same configured format 4. No earlier interrupted build
  is counted.
* Rows marked raw repeat Unicode analysis on each generated row.
  Larger unmarked rows start from measured vectors. Both perform
  generation and inversion, with source loading and sorting in the
  inclusive total. Snapshot acquisition and the one-time distribution
  fit are outside both timers. The 30-second allocator samples exclude
  file mappings and can miss peaks. A dash means the run finished
  before a sample. Loads are the ranges of sampled one-minute system
  load averages. All GB are decimal.
* Check free space before each build. Sample benchmark directory
  usage and free space every one to five seconds. The largest observed
  allocation was **44,228,005,888 bytes** including the input archive
  and temporary runs, under the 45 GB cap. The lowest observed free
  space during those builds was 72,815,980,544 bytes. After loading a
  full input, keep a checked compressed copy and release the unpacked
  files until the next build.

## Cost of prefix summaries

A final ordered pass reduces the dictionary before publication. At
44 million it wrote 85,229 summaries in 23.408–26.583 seconds, already
included in every total. The exact logical cost was 3,164,863 key
bytes and 11,059,057 value bytes. Attribute each occupied 16 KiB leaf
to its first key. This measures 28.36–28.69 MB of leaves at 44 million.
Branch pages, free space and page splits are shared across columns,
so this is not a measurement of the change in closed file length.

| Corpus | Indexed words | Summaries | Key and value bytes | Leaf bytes | Reduction s |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100k real | 413,449 | 1,588 | 185,956 | 360,448–376,832 | 0.631 / 0.627 / 0.638 |
| 100k generated | 408,479 | 1,474 | 159,195 | 311,296–344,064 | 0.632 / 0.62 / 0.61 |
| 1M | 1,557,245 | 6,929 | 854,919 | 1,720,320–1,818,624 | 2.429 / 3.228 / 2.491 |
| 10M | 6,011,963 | 31,153 | 4,533,256 | 9,273,344–9,453,568 | 10.143 / 10.413 / 12.124 |
| 44M | 14,220,224 | 85,229 | 14,223,920 | 28,360,704–28,688,384 | 23.408 / 24.25 / 23.437 |
| 1M raw | 1,557,245 | 6,929 | 854,919 | 1,671,168–1,802,240 | 2.457 / 2.53 / 2.846 |
| 10M raw | 6,011,963 | 31,153 | 4,533,256 | 9,256,960–9,453,568 | 10.773 / 10.646 / 10.017 |
| 44M raw | 14,220,224 | 85,229 | 14,223,920 | 28,557,312–28,639,232 | 24.503 / 23.799 / 26.583 |

On the first 44M image the phrase column occupied 11.28 GB of leaves,
the exact ID filter 5.38 GB, locator membership 0.43 GB and numbers
0.83 GB. The configured policy omitted field names and addresses from text.
The extra columns increase the stored bytes per posting. The 2.75 million groups of
phrase sequences alone occupy much more space than the summaries.

## Cases

| Case | Request | Document frequencies at 44M |
| --- | --- | ---: |
| common | `the` | 22,467,060 |
| pair | `the and` | 22,467,060 and 18,929,366 |
| rare | `the photosynthesis` | 22,467,060 and 2,034 |
| original | `legacy` | 263,033 |
| original_pair | `legacy stream` | 263,033 and 1,713,534 |
| original_rare | `legacy photosynthesis` | 263,033 and 2,034 |
| disjoint | `opinions por`, found by scanning co-occurrences | 1,136,147 and 977,670 |
| dense | `leftquartile rightquartile`, generated only | 11,000,000 each |
| channel | Newest in `9ea16359beea98e6b69a1e61893c46f04e8c5d9f` | 834,917 |
| tag | Newest with tag `music` | 1,456,959 |
| filtered | `music` with type `stream` | 5,006,137 and 42,733,254 |
| newest | `music` in date order | 5,006,137 |

R1 used `legacy` and `stream` for common words. They occurred in
43,961,935 and 42,707,474 rows there because the generic index
included importer metadata. In the current input the original rare
pair has no hits. The new common pair reads 169 keys. The original
pair now reads 860. Treat the timing difference as a comparison of
the measured requests and distributions. The benchmark does not
isolate an algorithm speedup.

## Live writes and restart

For each of the six closed 44M images, start the candidate with an
empty writable store and the two cache-write hooks. The first also
included a second, 100k real image. Submit a signed unrelated record,
a root, an edit and a deletion through the HTTP node. Query while each
write is in flight. Check the exact title and tag, `wi` filtered on
that tag, broad `th`, the excluded record and a stable frozen result.
Restart after the edit and again after deletion. The edit remained the
only version after restart, and the deletion remained effective after
the next one. The unrelated record never appeared.

Each cell gives the concurrent tag reads and their split before /
after the visible transition. All 424 reads returned one of the two
expected states. No read returned both IDs. Each cycle also checked
the frozen result. These are local launch and graceful restart tests
with a loopback stand-in, no browser and no public publication.

| Build | Root reads | Edit reads | Delete reads |
| --- | ---: | ---: | ---: |
| Vectors 1 | 24 (1 / 23) | 24 (1 / 23) | 29 (5 / 24) |
| Vectors 2 | 22 (1 / 21) | 21 (1 / 20) | 26 (5 / 21) |
| Vectors 3 | 23 (1 / 22) | 22 (1 / 21) | 26 (5 / 21) |
| Raw 1 | 22 (1 / 21) | 21 (1 / 20) | 27 (5 / 22) |
| Raw 2 | 23 (1 / 22) | 24 (1 / 23) | 25 (5 / 20) |
| Raw 3 | 16 (1 / 15) | 22 (1 / 21) | 27 (5 / 22) |

## Images and writes

Each arrow runs from R1 to the current result. The first table gives
medians. File size includes reusable pages. Live size counts active
pages in the closed image's main tree. It excludes the separate tail.
A posting is one term-document association, including exact filters.

| Corpus | Terms | Postings | File GB | Live GB | File B/post | File B/doc | Live B/post | Live B/doc |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100k real | 658,870 → 603,793 | 13,231,701 → 7,331,853 | 0.1562 → 0.2282 | 0.0852 → 0.1287 | 11.81 → 31.12 | 1562.2 → 2281.6 | 6.44 → 17.56 | 851.6 → 1287.3 |
| 100k generated | 821,079 → 717,157 | 14,845,201 → 8,664,126 | 0.1952 → 0.2291 | 0.1019 → 0.1485 | 13.15 → 26.44 | 1952.2 → 2291.0 | 6.86 → 17.14 | 1018.6 → 1485.0 |
| 1M | 4,284,833 → 3,649,012 | 148,639,612 → 86,594,561 | 1.1745 → 1.6635 | 0.8171 → 1.1487 | 7.90 → 19.21 | 1174.5 → 1663.5 | 5.50 → 13.27 | 817.1 → 1148.7 |
| 10M | 23,117,183 → 21,825,319 | 1,485,774,411 → 865,845,343 | 7.4040 → 10.3172 | 7.1472 → 10.1391 | 4.98 → 11.92 | 740.4 → 1031.7 | 4.81 → 11.71 | 714.7 → 1013.9 |
| 44M | 68,009,017 → 75,207,352 | 6,537,738,458 → 3,809,590,226 | 29.8980 → 42.6897 | 29.4962 → 42.6895 | 4.57 → 11.21 | 679.5 → 970.2 | 4.51 → 11.21 | 670.4 → 970.2 |
| 1M raw | 4,284,833 → 3,649,012 | 148,639,612 → 86,594,561 | 1.1519 → 1.7006 | 0.8183 → 1.1489 | 7.75 → 19.64 | 1151.9 → 1700.6 | 5.51 → 13.27 | 818.3 → 1148.9 |
| 10M raw | 23,117,183 → 21,825,319 | 1,485,774,411 → 865,845,343 | 7.5080 → 10.4086 | 7.1535 → 10.1407 | 5.05 → 12.02 | 750.8 → 1040.9 | 4.81 → 11.71 | 715.4 → 1014.1 |
| 44M raw | 68,009,017 → 75,207,352 | 6,537,738,458 → 3,809,590,226 | 29.7763 → 42.7043 | 29.4940 → 42.7041 | 4.55 → 11.21 | 676.7 → 970.6 | 4.51 → 11.21 | 670.3 → 970.5 |

Each line gives the three distinct files and wall times in run order.
Build time includes inversion, reduction, flushes and store shutdown.

| Corpus | Closed bytes | Build s | Including setup s | Load | Sampled BEAM GB |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100k real R1 | 156221440 / 149667840 / 156254208 | 26.862 / 25.004 / 23.122 | 33.264 / 31.672 / 28.621 | 27.4–46.9 | 2.36 |
| 100k real | 245792768 / 219234304 / 228163584 | 15.428 / 16.307 / 16.724 | 21.855 / 23.123 / 23.224 | 4.7–6.5 | — |
| 100k generated R1 | 195215360 / 172539904 / 229654528 | 79.304 / 67.875 / 123.128 | 133.299 / 116.583 / 181.433 | 27.0–78.3 | 10.58 |
| 100k generated | 229097472 / 236994560 / 227196928 | 12.675 / 12.711 / 13.087 | 61.977 / 65.0 / 62.467 | 4.8–6.0 | 8.74 |
| 1M R1 | 1174503424 / 1151467520 / 1206583296 | 68.524 / 55.612 / 50.465 | 69.07 / 56.125 / 50.952 | 3.7–19.3 | 1.25 |
| 1M | 1671299072 / 1663516672 / 1658650624 | 54.77 / 60.915 / 55.792 | 55.587 / 61.826 / 56.65 | 4.6–11.2 | 2.40 |
| 10M R1 | 7404011520 / 7369818112 / 7562903552 | 737.273 / 604.422 / 512.079 | 737.989 / 605.044 / 512.549 | 4.2–51.5 | 6.46 |
| 10M | 10317185024 / 10302193664 / 10372120576 | 664.908 / 694.792 / 670.831 | 665.739 / 695.611 / 671.694 | 3.6–25.3 | 6.20 |
| 44M R1 | 29930504192 / 29898031104 / 29736075264 | 2568.485 / 2093.816 / 2157.65 | 2569.097 / 2094.325 / 2158.137 | 4.1–55.7 | 8.63 |
| 44M | 42689445888 / 42706452480 / 42689691648 | 2864.378 / 2799.431 / 2907.877 | 2865.206 / 2800.28 / 2908.767 | 3.9–44.5 | 7.44 |
| 1M raw R1 | 1162870784 / 1151942656 / 1110310912 | 301.413 / 279.72 / 344.051 | 353.908 / 330.506 / 396.802 | 18.7–44.5 | 10.14 |
| 1M raw | 1698807808 / 1700626432 / 1711849472 | 101.941 / 108.786 / 119.32 | 150.497 / 159.682 / 173.39 | 4.9–20.6 | 10.59 |
| 10M raw R1 | 7537459200 / 7435075584 / 7508049920 | 1136.934 / 1141.044 / 1145.045 | 1169.092 / 1173.777 / 1177.603 | 3.6–17.0 | 18.43 |
| 10M raw | 10463985664 / 10368663552 / 10408591360 | 1178.569 / 1322.923 / 1299.756 | 1228.643 / 1374.631 / 1353.366 | 5.3–64.0 | 10.63 |
| 44M raw R1 | 29776330752 / 29814325248 / 29773398016 | 4893.435 / 4763.509 / 4669.122 | 4930.969 / 4796.378 / 4702.122 | 3.6–36.5 | 18.43 |
| 44M raw | 42704338944 / 42704207872 / 42712580096 | 5344.88 / 5356.098 / 5396.585 | 5396.086 / 5407.456 / 5447.975 | 5.2–77.0 | 11.41 |

Each pair writes the same 500 freshly signed messages through
`hb_cache:write` into separate stores, with and without the search hook.
Alternate order. Include source writes and the final flush. Exclude
signing. Require all 500 postings for a shared witness word in each
enabled tail, and no such term when disabled. Use three pairs per
image. Report arithmetic means and per-image deltas before rounding.

| Corpus | Pairs | Mean off µs | Mean on µs | Added µs | Added per image µs | Load |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 100k real R1 | 3 | 1385 | 2444 | 1058 | 1841 / 800 / 533 | 59.2–61.8 |
| 100k real | 9 | 272 | 616 | 344 | 314 / 442 / 275 | 5.3–6.7 |
| 100k generated R1 | 3 | 900 | 1679 | 779 | 607 / 672 / 1058 | 59.2–61.8 |
| 100k generated | 9 | 229 | 549 | 320 | 306 / 317 / 337 | 5.5–5.9 |
| 1M R1 | 9 | 337 | 511 | 174 | 265 / 128 / 128 | 4.7–19.8 |
| 1M | 9 | 236 | 550 | 314 | 299 / 279 / 364 | 5.9–9.0 |
| 10M R1 | 9 | 308 | 462 | 154 | 197 / 144 / 120 | 4.0–13.9 |
| 10M | 9 | 229 | 641 | 412 | 455 / 357 / 422 | 3.3–5.7 |
| 44M R1 | 9 | 286 | 426 | 140 | 142 / 146 / 132 | 4.0–9.5 |
| 44M | 9 | 224 | 551 | 327 | 333 / 291 / 356 | 4.7–6.5 |
| 1M raw R1 | 9 | 440 | 772 | 332 | 230 / 337 / 429 | 23.4–28.6 |
| 1M raw | 9 | 251 | 610 | 359 | 396 / 293 / 389 | 9.7–13.9 |
| 10M raw R1 | 9 | 282 | 411 | 130 | 126 / 121 / 142 | 3.5–4.9 |
| 10M raw | 9 | 233 | 573 | 341 | 314 / 319 / 389 | 6.0–6.4 |
| 44M raw R1 | 9 | 281 | 404 | 123 | 123 / 121 / 126 | 3.7–4.7 |
| 44M raw | 9 | 237 | 561 | 324 | 338 / 324 / 309 | 5.9–7.5 |

## Core query pages

After warm-up and any actual cursor continuation, interleave all
12 cases 100 times per image. Use pooled nearest-rank percentiles
across the three builds. The calls count LMDB `read` and `list`,
including misses, from AO-Core through the reader. For all 28,800
timed samples and 495 warm-up or continuation samples compare the
ordered ID and integer score digest to the [independent scorer](../scripts/search/search_reference.erl).
Every sample matched. The scorer scans the input vectors and derives
its own frequencies and arithmetic. It shares the input generator
and analysis, so this check cannot reveal a shared tokenizer defect.
The [legacy JSON walks](search-suggestions.md) check that boundary.

### 100k real

One-minute load 5.3–6.5. Times in milliseconds.

| Case | N each | p50 | p95 | p99 | Worst | LMDB calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 1.378 → 0.510 | 5.150 → 0.593 | 10.895 → 0.738 | 11.731 → 0.968 | 28 → 111 | 20 → 20 |
| pair | 300 | 1.503 → 0.665 | 5.356 → 0.780 | 11.100 → 0.870 | 16.870 → 0.913 | 36 → 171 | 20 → 20 |
| rare | 300 | 0.844 → 0.197 | 4.893 → 0.255 | 10.628 → 0.323 | 16.454 → 0.418 | 11 → 17 | 3 → 3 |
| original | 300 | 0.476 | 0.562 | 0.698 | 1.142 | 92 | 20 |
| original_pair | 300 | 0.255 | 0.324 | 0.392 | 0.422 | 23 | 6 |
| original_rare | 300 | 0.152 | 0.192 | 0.260 | 0.350 | 5 | 0 |
| disjoint | 300 | 1.044 → 0.240 | 4.552 → 0.289 | 8.524 → 0.315 | 10.674 → 0.514 | 4 → 5 | 0 → 0 |
| dense | 300 | 2.089 → 0.157 | 12.717 → 0.212 | 21.808 → 0.319 | 22.716 → 0.422 | 4 → 5 | 0 → 0 |
| channel | 300 | 1.198 → 0.396 | 5.290 → 0.480 | 11.352 → 0.517 | 12.268 → 0.726 | 23 → 64 | 20 → 20 |
| tag | 300 | 1.154 → 0.399 | 4.513 → 0.476 | 8.009 → 0.540 | 13.045 → 0.627 | 24 → 65 | 20 → 20 |
| filtered | 300 | 1.302 → 0.610 | 4.923 → 0.712 | 10.853 → 0.812 | 11.219 → 0.908 | 26 → 133 | 20 → 20 |
| newest | 300 | 1.203 → 0.400 | 4.452 → 0.496 | 10.158 → 0.620 | 12.739 → 0.726 | 24 → 65 | 20 → 20 |

### 100k generated

One-minute load 5.7–5.8. Times in milliseconds.

| Case | N each | p50 | p95 | p99 | Worst | LMDB calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 1.226 → 0.462 | 4.164 → 0.522 | 11.003 → 0.615 | 14.363 → 0.705 | 26 → 95 | 20 → 20 |
| pair | 300 | 1.741 → 0.654 | 5.878 → 0.730 | 11.456 → 0.781 | 13.543 → 0.882 | 38 → 169 | 20 → 20 |
| rare | 300 | 0.855 → 0.185 | 4.135 → 0.213 | 10.589 → 0.251 | 13.224 → 0.326 | 13 → 15 | 4 → 2 |
| original | 300 | 0.540 | 0.605 | 0.669 | 0.782 | 116 | 20 |
| original_pair | 300 | 0.512 | 0.582 | 0.607 | 0.642 | 77 | 20 |
| original_rare | 300 | 0.151 | 0.181 | 0.218 | 0.260 | 5 | 0 |
| disjoint | 300 | 1.189 → 0.333 | 4.872 → 0.391 | 10.771 → 0.415 | 10.937 → 0.486 | 4 → 5 | 0 → 0 |
| dense | 300 | 1.143 → 0.264 | 5.574 → 0.305 | 10.811 → 0.341 | 14.607 → 0.425 | 18 → 19 | 0 → 0 |
| channel | 300 | 1.144 → 0.388 | 5.428 → 0.448 | 11.026 → 0.502 | 13.231 → 0.584 | 23 → 64 | 20 → 20 |
| tag | 300 | 1.166 → 0.391 | 4.163 → 0.460 | 6.461 → 0.524 | 8.818 → 0.608 | 24 → 65 | 20 → 20 |
| filtered | 300 | 1.286 → 0.617 | 7.047 → 0.688 | 11.001 → 0.753 | 13.257 → 1.066 | 26 → 139 | 20 → 20 |
| newest | 300 | 1.217 → 0.395 | 5.093 → 0.454 | 9.045 → 0.542 | 10.836 → 0.849 | 24 → 65 | 20 → 20 |

### 1M

One-minute load 6.3–9.5. Times in milliseconds.

| Case | N each | p50 | p95 | p99 | Worst | LMDB calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 0.332 → 0.479 | 0.533 → 0.669 | 0.605 → 0.924 | 0.711 → 1.100 | 26 → 95 | 20 → 20 |
| pair | 300 | 0.913 → 0.677 | 1.378 → 0.938 | 1.476 → 1.152 | 1.558 → 1.215 | 148 → 169 | 20 → 20 |
| rare | 300 | 0.390 → 0.619 | 0.658 → 0.817 | 0.739 → 0.984 | 0.786 → 1.415 | 76 → 134 | 20 → 20 |
| original | 300 | 0.609 | 0.915 | 1.114 | 1.387 | 131 | 20 |
| original_pair | 300 | 1.408 | 1.914 | 2.214 | 3.296 | 145 | 20 |
| original_rare | 300 | 0.179 | 0.281 | 0.328 | 0.539 | 7 | 0 |
| disjoint | 300 | 1.962 → 1.983 | 2.872 → 2.353 | 3.048 → 2.527 | 3.251 → 3.019 | 21 → 22 | 0 → 0 |
| dense | 300 | 0.935 → 0.942 | 1.395 → 1.148 | 1.571 → 1.325 | 2.025 → 1.485 | 128 → 129 | 0 → 0 |
| channel | 300 | 0.290 → 0.403 | 0.479 → 0.566 | 0.546 → 0.735 | 0.578 → 0.853 | 24 → 65 | 20 → 20 |
| tag | 300 | 0.286 → 0.399 | 0.484 → 0.569 | 0.599 → 0.670 | 0.710 → 0.887 | 24 → 65 | 20 → 20 |
| filtered | 300 | 0.339 → 0.636 | 0.595 → 0.916 | 0.676 → 1.094 | 1.059 → 1.512 | 26 → 139 | 20 → 20 |
| newest | 300 | 0.295 → 0.437 | 0.507 → 0.617 | 0.601 → 0.759 | 0.910 → 0.856 | 24 → 65 | 20 → 20 |

### 10M

One-minute load 3.5–6.0. Times in milliseconds.

| Case | N each | p50 | p95 | p99 | Worst | LMDB calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 0.412 → 0.510 | 0.631 → 0.633 | 0.746 → 0.882 | 1.095 → 1.182 | 26 → 95 | 20 → 20 |
| pair | 300 | 5.735 → 0.735 | 7.795 → 0.924 | 8.878 → 1.428 | 9.189 → 2.894 | 1246 → 169 | 20 → 20 |
| rare | 300 | 1.426 → 1.979 | 2.034 → 2.411 | 2.418 → 2.996 | 6.021 → 3.512 | 524 → 641 | 20 → 20 |
| original | 300 | 0.628 | 0.856 | 1.172 | 1.303 | 131 | 20 |
| original_pair | 300 | 7.118 | 8.179 | 9.266 | 10.603 | 330 | 20 |
| original_rare | 300 | 0.305 | 0.398 | 0.449 | 0.561 | 25 | 0 |
| disjoint | 300 | 17.431 → 16.509 | 24.561 → 21.743 | 26.860 → 22.817 | 59.883 → 23.614 | 168 → 169 | 0 → 0 |
| dense | 300 | 8.192 → 7.408 | 10.942 → 8.644 | 12.203 → 9.023 | 14.270 → 9.965 | 1226 → 1227 | 0 → 0 |
| channel | 300 | 0.369 → 0.413 | 0.569 → 0.545 | 0.643 → 0.631 | 6.920 → 1.033 | 24 → 65 | 20 → 20 |
| tag | 300 | 0.323 → 0.394 | 0.522 → 0.512 | 0.632 → 0.630 | 0.724 → 0.912 | 24 → 65 | 20 → 20 |
| filtered | 300 | 0.438 → 0.673 | 0.669 → 0.846 | 0.780 → 1.381 | 0.859 → 3.081 | 26 → 139 | 20 → 20 |
| newest | 300 | 0.384 → 0.437 | 0.583 → 0.535 | 0.703 → 0.698 | 0.752 → 0.904 | 24 → 65 | 20 → 20 |

### 44M

One-minute load 4.4–6.6. Times in milliseconds.

| Case | N each | p50 | p95 | p99 | Worst | LMDB calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 0.424 → 0.551 | 0.667 → 0.892 | 0.781 → 1.224 | 0.816 → 1.324 | 26 → 95 | 20 → 20 |
| pair | 300 | 23.986 → 0.836 | 31.448 → 1.310 | 38.022 → 1.559 | 38.991 → 3.368 | 5396 → 169 | 20 → 20 |
| rare | 300 | 4.940 → 2.655 | 7.603 → 3.419 | 8.555 → 4.123 | 13.600 → 5.200 | 2210 → 767 | 20 → 20 |
| original | 300 | 0.673 | 0.996 | 1.624 | 1.771 | 131 | 20 |
| original_pair | 300 | 27.231 | 32.770 | 36.361 | 42.237 | 860 | 20 |
| original_rare | 300 | 0.808 | 1.047 | 1.314 | 1.544 | 93 | 0 |
| disjoint | 300 | 76.099 → 69.351 | 101.182 → 91.638 | 119.260 → 99.287 | 124.594 → 100.432 | 721 → 724 | 0 → 0 |
| dense | 300 | 34.339 → 33.240 | 42.793 → 38.520 | 50.290 → 41.893 | 53.887 → 49.188 | 5376 → 5377 | 0 → 0 |
| channel | 300 | 0.352 → 0.492 | 0.609 → 0.703 | 0.756 → 0.915 | 1.407 → 1.304 | 24 → 65 | 20 → 20 |
| tag | 300 | 0.304 → 0.443 | 0.565 → 0.671 | 0.635 → 0.938 | 0.745 → 1.638 | 24 → 65 | 20 → 20 |
| filtered | 300 | 0.515 → 0.836 | 0.763 → 1.232 | 0.950 → 1.841 | 1.480 → 2.478 | 26 → 139 | 20 → 20 |
| newest | 300 | 0.454 → 0.561 | 0.754 → 0.788 | 0.854 → 0.959 | 2.540 → 1.530 | 24 → 65 | 20 → 20 |

### 1M raw

One-minute load 10.1–15.5. Times in milliseconds.

| Case | N each | p50 | p95 | p99 | Worst | LMDB calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 0.592 → 0.521 | 1.310 → 0.928 | 2.270 → 1.100 | 7.407 → 1.490 | 26 → 95 | 20 → 20 |
| pair | 300 | 1.455 → 0.736 | 2.544 → 1.434 | 4.402 → 1.796 | 7.012 → 1.869 | 148 → 169 | 20 → 20 |
| rare | 300 | 0.718 → 0.699 | 1.339 → 1.198 | 2.721 → 1.361 | 5.120 → 1.451 | 76 → 134 | 20 → 20 |
| original | 300 | 0.684 | 1.273 | 1.492 | 1.846 | 131 | 20 |
| original_pair | 300 | 1.518 | 2.350 | 2.763 | 3.137 | 145 | 20 |
| original_rare | 300 | 0.211 | 0.381 | 0.455 | 0.563 | 7 | 0 |
| disjoint | 300 | 2.901 → 1.930 | 4.463 → 2.479 | 7.012 → 3.138 | 17.626 → 3.298 | 21 → 22 | 0 → 0 |
| dense | 300 | 1.536 → 1.018 | 2.935 → 1.346 | 7.058 → 1.567 | 11.577 → 1.608 | 128 → 129 | 0 → 0 |
| channel | 300 | 0.510 → 0.446 | 1.223 → 0.787 | 4.053 → 0.895 | 4.720 → 3.074 | 24 → 65 | 20 → 20 |
| tag | 300 | 0.498 → 0.435 | 1.292 → 0.730 | 2.734 → 0.961 | 3.353 → 1.627 | 24 → 65 | 20 → 20 |
| filtered | 300 | 0.592 → 0.697 | 1.074 → 1.254 | 2.533 → 1.490 | 4.953 → 1.697 | 26 → 139 | 20 → 20 |
| newest | 300 | 0.514 → 0.472 | 1.359 → 0.800 | 2.304 → 0.900 | 3.916 → 1.333 | 24 → 65 | 20 → 20 |

### 10M raw

One-minute load 5.6–6.7. Times in milliseconds.

| Case | N each | p50 | p95 | p99 | Worst | LMDB calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 0.329 → 0.517 | 0.384 → 0.732 | 0.410 → 0.996 | 0.443 → 4.312 | 26 → 95 | 20 → 20 |
| pair | 300 | 4.786 → 0.740 | 5.939 → 1.091 | 6.136 → 1.771 | 6.481 → 4.756 | 1246 → 169 | 20 → 20 |
| rare | 300 | 1.101 → 2.031 | 1.293 → 2.642 | 1.359 → 4.777 | 1.556 → 5.154 | 524 → 641 | 20 → 20 |
| original | 300 | 0.646 | 1.080 | 3.106 | 9.423 | 131 | 20 |
| original_pair | 300 | 7.163 | 8.406 | 10.950 | 17.950 | 330 | 20 |
| original_rare | 300 | 0.314 | 0.449 | 0.726 | 2.342 | 25 | 0 |
| disjoint | 300 | 18.007 → 16.332 | 22.180 → 20.109 | 23.084 → 22.950 | 23.693 → 23.718 | 168 → 169 | 0 → 0 |
| dense | 300 | 6.884 → 7.533 | 8.386 → 8.542 | 8.588 → 10.080 | 9.055 → 10.895 | 1226 → 1227 | 0 → 0 |
| channel | 300 | 0.270 → 0.426 | 0.315 → 0.616 | 0.336 → 1.136 | 0.389 → 8.406 | 24 → 65 | 20 → 20 |
| tag | 300 | 0.251 → 0.402 | 0.298 → 0.561 | 0.308 → 0.884 | 0.359 → 5.523 | 24 → 65 | 20 → 20 |
| filtered | 300 | 0.338 → 0.682 | 0.397 → 1.091 | 0.419 → 1.688 | 0.445 → 8.544 | 26 → 139 | 20 → 20 |
| newest | 300 | 0.296 → 0.448 | 0.350 → 0.642 | 0.366 → 0.929 | 0.415 → 2.236 | 24 → 65 | 20 → 20 |

### 44M raw

One-minute load 5.5–9.6. Times in milliseconds.

| Case | N each | p50 | p95 | p99 | Worst | LMDB calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 0.390 → 0.633 | 0.473 → 1.068 | 0.489 → 1.777 | 0.651 → 3.930 | 26 → 95 | 20 → 20 |
| pair | 300 | 22.477 → 0.935 | 27.328 → 1.581 | 27.956 → 2.206 | 30.958 → 7.581 | 5396 → 169 | 20 → 20 |
| rare | 300 | 4.480 → 2.888 | 5.299 → 3.945 | 5.872 → 5.173 | 6.422 → 7.116 | 2210 → 767 | 20 → 20 |
| original | 300 | 0.760 | 1.332 | 2.306 | 3.508 | 131 | 20 |
| original_pair | 300 | 28.762 | 34.150 | 37.974 | 40.836 | 860 | 20 |
| original_rare | 300 | 0.894 | 1.145 | 1.294 | 1.644 | 93 | 0 |
| disjoint | 300 | 74.616 → 78.462 | 85.172 → 94.709 | 92.309 → 109.379 | 95.317 → 113.532 | 721 → 724 | 0 → 0 |
| dense | 300 | 31.836 → 34.560 | 37.302 → 41.946 | 38.640 → 48.843 | 39.022 → 50.513 | 5376 → 5377 | 0 → 0 |
| channel | 300 | 0.315 → 0.568 | 0.377 → 0.918 | 0.441 → 1.500 | 0.494 → 3.004 | 24 → 65 | 20 → 20 |
| tag | 300 | 0.280 → 0.509 | 0.331 → 0.844 | 0.369 → 1.030 | 0.500 → 1.178 | 24 → 65 | 20 → 20 |
| filtered | 300 | 0.482 → 0.961 | 0.587 → 1.500 | 0.609 → 2.446 | 0.756 → 6.861 | 26 → 139 | 20 → 20 |
| newest | 300 | 0.421 → 0.634 | 0.493 → 0.986 | 0.559 → 1.441 | 0.612 → 3.404 | 24 → 65 | 20 → 20 |

## Page requests

The 42 cases cover the [page inventory](search-requests.md) plus
controls. Replay each three times per image through AO-Core. Across
all nine observations per cell the first-page status and ordered
result digests agreed. The raw and vector answers also agreed for
each size. A stable answer alone does not establish its correctness.
See [independent controls and HTTP refusal rates](search-suggestions.md)
for the separate checks.

Each timing cell gives **median / maximum ms · LMDB calls**. Bold
codes are refusals with zero IDs. The 400 costs one AO-Core access
and zero reader calls. Counts of 16,385 include that same access and
the full 16,384-call reader budget. The success column counts request
shapes out of 42. These are in-process requests.

| Image | Load | Answered | Refusals by shape |
| --- | ---: | ---: | ---: |
| 100k real | 5.3–6.5 | 41 | following-2048 (400) |
| 100k generated | 5.4–5.8 | 41 | following-2048 (400) |
| 1M | 6.0–9.2 | 41 | following-2048 (400) |
| 10M | 3.3–5.9 | 40 | following-2048 (400), exhaust (422) |
| 44M | 4.3–6.7 | 39 | following-2048 (400), exhaust (422), T4 (422) |
| 1M raw | 9.7–15.5 | 41 | following-2048 (400) |
| 10M raw | 5.9–6.3 | 40 | following-2048 (400), exhaust (422) |
| 44M raw | 5.5–8.1 | 39 | following-2048 (400), exhaust (422), T4 (422) |

* `channels` selects just channel IDs. `following` adds 23 excluded
  tags. The 2,048 total limit admits 2,025 channels with those tags.
  The test with 2,048 plus 23 deliberately requires a 400.
* `exclude` lists the music tag excluding 2,047 channels. `inside`
  ranks either music or video inside 2,048 channels. This was slow,
  a median of 361 ms on the 44M raw builds. The reader must consult
  thousands of roots and intersect the union before it can rank.
* `exhaust` requests all streams by decreasing amount. It exhausts
  the budget at 10M and 44M. T4 orders a single channel by amount
  with duration and date filters. At 44M it requires 16,980 numeric
  groups. Amount order and duration ranges have since been removed. See
  the [remaining refusals](search-index.md#reproducing-remaining-refusals).
* T1–T8 and L1–L18 use the fixed inventory examples. L7 runs both
  scheduled tags. L11 includes an empty-result control. L18 is retained
  as an older list control. The remaining text cases use `music video`
  for phrase, all and any, `photosynthesi` for prefix and `the photosynthesi`
  for prefix with a required term.

| Request | 100k real | 100k generated | 1M | 10M |
| --- | ---: | ---: | ---: | ---: |
| channels-500 | 5.192 / 6.929 · 1043 | 5.407 / 10.435 · 1037 | 4.730 / 5.233 · 1037 | 4.899 / 5.116 · 1057 |
| channels-1024 | 10.047 / 11.563 · 2086 | 9.874 / 15.561 · 2079 | 8.878 / 9.641 · 2080 | 8.860 / 9.997 · 2134 |
| channels-2048 | 18.823 / 19.485 · 4126 | 19.014 / 24.415 · 4126 | 16.413 / 26.655 · 4129 | 17.421 / 18.964 · 4236 |
| following-500 | 5.140 / 5.449 · 1064 | 4.897 / 5.250 · 1061 | 4.184 / 5.331 · 1061 | 4.519 / 4.769 · 1085 |
| following-2025 | 18.315 / 19.619 · 4103 | 18.515 / 19.633 · 4104 | 16.447 / 18.805 · 4107 | 17.333 / 18.381 · 4217 |
| exclude | 8.130 / 9.035 · 2091 | 8.074 / 12.512 · 2085 | 6.998 / 7.218 · 2088 | 6.896 / 7.775 · 2195 |
| inside | 28.235 / 29.362 · 4305 | 29.075 / 30.825 · 4315 | 124.795 / 135.976 · 4451 | 312.813 / 355.493 · 4796 |
| exhaust | 21.929 / 28.518 · 1793 | 19.651 / 24.969 · 1875 | 197.161 / 204.469 · 16098 | **422** 206.041 / 214.176 · 16385 |
| T1 | 2.350 / 2.492 · 588 | 2.822 / 2.890 · 619 | 3.317 / 3.703 · 622 | 3.450 / 7.538 · 625 |
| T2 | 9.180 / 10.428 · 307 | 11.587 / 12.056 · 315 | 16.401 / 17.829 · 611 | 34.662 / 45.364 · 2431 |
| T3 | 5.113 / 5.229 · 1087 | 6.130 / 6.335 · 1200 | 12.609 / 13.959 · 2190 | 22.351 / 27.941 · 3684 |
| T4 | 0.925 / 1.053 · 131 | 0.963 / 1.096 · 131 | 2.747 / 3.272 · 582 | 22.533 / 24.153 · 5054 |
| T5 | 0.921 / 0.996 · 89 | 0.897 / 0.968 · 96 | 2.697 / 3.536 · 183 | 1.341 / 1.801 · 130 |
| T6 | 0.596 / 0.644 · 49 | 0.680 / 0.798 · 60 | 0.948 / 1.222 · 106 | 1.856 / 1.980 · 305 |
| T7 | 0.758 / 0.831 · 61 | 0.699 / 0.776 · 64 | 1.192 / 1.481 · 84 | 2.973 / 3.342 · 127 |
| T8 | 0.708 / 0.763 · 71 | 0.586 / 0.656 · 71 | 1.046 / 1.335 · 130 | 2.904 / 3.545 · 483 |
| L1 | 0.948 / 1.005 · 113 | 0.961 / 1.002 · 110 | 1.017 / 1.371 · 118 | 1.159 / 1.472 · 128 |
| L2 | 0.979 / 1.092 · 137 | 1.105 / 1.263 · 146 | 1.137 / 1.339 · 153 | 1.209 / 1.487 · 168 |
| L3 | 0.671 / 0.762 · 68 | 0.693 / 0.916 · 64 | 0.811 / 0.983 · 66 | 0.816 / 1.212 · 70 |
| L4 | 0.739 / 0.781 · 64 | 0.685 / 0.724 · 68 | 0.713 / 0.965 · 69 | 0.869 / 1.254 · 73 |
| L5 | 0.890 / 1.078 · 110 | 0.973 / 1.263 · 124 | 1.054 / 1.564 · 133 | 1.084 / 1.217 · 142 |
| L6 | 0.529 / 0.598 · 67 | 0.480 / 0.621 · 72 | 0.540 / 0.648 · 79 | 0.510 / 0.630 · 88 |
| L7-live | 0.649 / 0.841 · 77 | 1.258 / 1.453 · 145 | 1.245 / 1.844 · 149 | 1.357 / 1.585 · 155 |
| L7-show | 1.186 / 1.389 · 125 | 1.149 / 1.483 · 135 | 1.005 / 1.384 · 142 | 1.287 / 1.347 · 140 |
| L8 | 0.584 / 0.700 · 50 | 0.588 / 0.741 · 58 | 0.557 / 0.686 · 58 | 0.718 / 1.215 · 63 |
| L9 | 0.202 / 0.232 · 11 | 0.235 / 0.269 · 11 | 0.260 / 0.296 · 11 | 0.269 / 0.562 · 12 |
| L10 | 0.947 / 1.110 · 160 | 1.109 / 1.473 · 166 | 1.225 / 1.523 · 166 | 1.088 / 1.831 · 167 |
| L11 | 0.510 / 0.648 · 44 | 0.664 / 0.842 · 48 | 1.024 / 1.182 · 73 | 1.038 / 1.659 · 73 |
| L11-empty | 0.416 / 3.295 · 33 | 0.492 / 0.680 · 31 | 2.585 / 2.952 · 155 | 24.036 / 28.510 · 1416 |
| L12 | 0.540 / 1.295 · 49 | 0.606 / 0.804 · 55 | 0.648 / 0.728 · 60 | 0.700 / 0.788 · 63 |
| L13 | 1.621 / 2.527 · 115 | 1.626 / 2.332 · 133 | 1.751 / 1.927 · 135 | 1.658 / 1.814 · 135 |
| L14 | 0.945 / 1.836 · 90 | 1.029 / 1.149 · 111 | 1.063 / 1.196 · 111 | 1.137 / 1.264 · 116 |
| L15 | 0.454 / 0.638 · 29 | 0.519 / 0.656 · 29 | 0.479 / 0.584 · 30 | 0.558 / 0.640 · 30 |
| L16 | 0.613 / 1.235 · 68 | 0.602 / 0.693 · 70 | 0.648 / 0.716 · 70 | 0.611 / 0.660 · 71 |
| L17 | 0.551 / 0.824 · 50 | 0.538 / 0.583 · 45 | 0.547 / 0.656 · 47 | 0.684 / 0.785 · 49 |
| L18 | 1.655 / 1.827 · 307 | 1.675 / 1.884 · 307 | 1.685 / 1.870 · 307 | 1.688 / 1.908 · 307 |
| phrase | 1.771 / 2.222 · 209 | 2.558 / 3.138 · 264 | 2.859 / 4.186 · 288 | 2.999 / 3.116 · 288 |
| prefix-words | 0.370 / 0.509 · 19 | 0.316 / 0.443 · 17 | 1.811 / 1.937 · 131 | 9.450 / 11.045 · 740 |
| all | 1.860 / 2.240 · 190 | 2.294 / 2.571 · 212 | 2.579 / 2.662 · 219 | 1.866 / 1.948 · 219 |
| any | 4.511 / 5.124 · 192 | 3.980 / 5.062 · 192 | 4.242 / 4.763 · 199 | 4.293 / 5.045 · 199 |
| prefix | 0.365 / 0.450 · 15 | 0.301 / 0.470 · 12 | 0.929 / 1.005 · 64 | 1.725 / 2.296 · 96 |
| following-2048 | **400** 0.373 / 0.716 · 1 | **400** 0.291 / 0.361 · 1 | **400** 0.271 / 0.414 · 1 | **400** 0.251 / 0.368 · 1 |

| Request | 44M | 1M raw | 10M raw | 44M raw |
| --- | ---: | ---: | ---: | ---: |
| channels-500 | 5.057 / 9.667 · 1116 | 4.800 / 7.942 · 1037 | 4.925 / 5.328 · 1057 | 5.839 / 7.822 · 1116 |
| channels-1024 | 9.507 / 14.726 · 2263 | 8.732 / 12.683 · 2080 | 8.944 / 10.119 · 2134 | 11.314 / 14.827 · 2263 |
| channels-2048 | 18.143 / 28.397 · 4479 | 16.927 / 28.195 · 4129 | 17.694 / 22.011 · 4236 | 23.602 / 27.596 · 4479 |
| following-500 | 5.080 / 7.268 · 1146 | 4.278 / 9.590 · 1061 | 4.803 / 5.859 · 1085 | 6.314 / 8.005 · 1146 |
| following-2025 | 18.916 / 27.356 · 4460 | 16.838 / 37.522 · 4107 | 17.932 / 39.771 · 4217 | 20.581 / 28.951 · 4460 |
| exclude | 7.458 / 9.535 · 2438 | 6.999 / 9.571 · 2088 | 7.226 / 7.876 · 2195 | 7.919 / 10.188 · 2438 |
| inside | 341.688 / 410.556 · 5159 | 127.456 / 168.714 · 4451 | 326.782 / 341.385 · 4796 | 361.232 / 416.242 · 5159 |
| exhaust | **422** 239.032 / 290.098 · 16385 | 201.754 / 299.470 · 16098 | **422** 206.251 / 253.682 · 16385 | **422** 240.758 / 267.488 · 16385 |
| T1 | 4.343 / 4.873 · 628 | 3.662 / 4.998 · 622 | 3.285 / 4.148 · 625 | 4.572 / 5.764 · 628 |
| T2 | 108.516 / 124.198 · 8695 | 17.188 / 20.463 · 611 | 35.205 / 39.817 · 2431 | 106.056 / 127.508 · 8695 |
| T3 | 41.113 / 52.979 · 5732 | 12.693 / 18.790 · 2190 | 22.699 / 28.420 · 3684 | 41.596 / 53.774 · 5732 |
| T4 | **422** 73.392 / 85.859 · 16385 | 3.157 / 4.105 · 582 | 22.733 / 26.366 · 5054 | **422** 73.782 / 82.066 · 16385 |
| T5 | 1.696 / 2.213 · 133 | 2.780 / 6.250 · 183 | 1.409 / 1.628 · 130 | 1.874 / 2.732 · 133 |
| T6 | 0.748 / 1.028 · 73 | 1.030 / 1.872 · 106 | 1.919 / 2.902 · 305 | 0.870 / 1.373 · 73 |
| T7 | 6.122 / 8.343 · 174 | 1.141 / 2.066 · 84 | 2.995 / 3.395 · 127 | 6.318 / 8.349 · 174 |
| T8 | 3.102 / 3.664 · 483 | 0.991 / 2.785 · 130 | 2.938 / 3.504 · 483 | 3.105 / 4.066 · 483 |
| L1 | 1.894 / 2.409 · 137 | 1.020 / 1.622 · 118 | 1.205 / 1.506 · 128 | 2.052 / 2.494 · 137 |
| L2 | 1.608 / 2.676 · 178 | 1.257 / 2.257 · 153 | 1.265 / 1.510 · 168 | 1.657 / 2.872 · 178 |
| L3 | 0.982 / 1.327 · 72 | 0.755 / 1.225 · 66 | 0.840 / 1.138 · 70 | 1.149 / 1.260 · 72 |
| L4 | 0.914 / 1.553 · 75 | 0.737 / 1.289 · 69 | 0.857 / 1.191 · 73 | 0.904 / 1.546 · 75 |
| L5 | 1.506 / 2.250 · 149 | 1.103 / 2.056 · 133 | 1.125 / 1.464 · 142 | 1.531 / 2.148 · 149 |
| L6 | 0.702 / 1.200 · 95 | 0.612 / 1.098 · 79 | 0.562 / 0.787 · 88 | 0.827 / 1.197 · 95 |
| L7-live | 1.548 / 2.568 · 161 | 1.274 / 2.704 · 149 | 1.443 / 1.911 · 155 | 1.567 / 2.724 · 161 |
| L7-show | 1.425 / 2.892 · 150 | 1.036 / 1.799 · 142 | 1.269 / 2.301 · 140 | 1.618 / 2.590 · 150 |
| L8 | 1.223 / 1.459 · 65 | 0.610 / 1.181 · 58 | 0.757 / 1.134 · 63 | 1.190 / 1.547 · 65 |
| L9 | 0.421 / 0.642 · 12 | 0.266 / 0.568 · 11 | 0.273 / 0.385 · 12 | 0.434 / 0.666 · 12 |
| L10 | 1.298 / 1.879 · 167 | 1.270 / 2.166 · 166 | 1.131 / 1.589 · 167 | 1.528 / 2.074 · 167 |
| L11 | 1.448 / 1.624 · 75 | 1.072 / 1.698 · 73 | 1.117 / 1.489 · 73 | 1.553 / 1.940 · 75 |
| L11-empty | 111.127 / 127.123 · 6163 | 2.714 / 3.984 · 155 | 24.770 / 27.331 · 1416 | 111.196 / 132.150 · 6163 |
| L12 | 1.103 / 1.661 · 65 | 0.718 / 1.216 · 60 | 0.700 / 0.808 · 63 | 1.145 / 1.961 · 65 |
| L13 | 2.160 / 2.495 · 135 | 1.749 / 2.759 · 135 | 1.825 / 2.223 · 135 | 2.149 / 2.685 · 135 |
| L14 | 1.440 / 2.492 · 116 | 1.111 / 1.915 · 111 | 1.145 / 1.240 · 116 | 1.409 / 1.735 · 116 |
| L15 | 0.820 / 1.127 · 30 | 0.588 / 0.923 · 30 | 0.621 / 0.717 · 30 | 0.925 / 1.165 · 30 |
| L16 | 0.841 / 1.046 · 71 | 0.678 / 1.236 · 70 | 0.603 / 0.780 · 71 | 0.911 / 1.272 · 71 |
| L17 | 1.223 / 1.676 · 50 | 0.551 / 0.900 · 47 | 0.776 / 2.314 · 49 | 1.282 / 1.690 · 50 |
| L18 | 1.891 / 2.404 · 307 | 1.672 / 2.870 · 307 | 1.687 / 1.851 · 307 | 1.866 / 3.674 · 307 |
| phrase | 3.483 / 4.460 · 288 | 2.912 / 4.938 · 288 | 3.093 / 3.436 · 288 | 3.687 / 4.743 · 288 |
| prefix-words | 14.181 / 20.848 · 892 | 1.764 / 2.990 · 131 | 9.730 / 10.392 · 740 | 14.724 / 17.398 · 892 |
| all | 2.113 / 3.722 · 219 | 2.618 / 3.799 · 219 | 1.900 / 2.254 · 219 | 2.207 / 2.729 · 219 |
| any | 4.504 / 6.807 · 199 | 4.507 / 5.928 · 199 | 4.260 / 4.820 · 199 | 4.955 / 6.011 · 199 |
| prefix | 1.730 / 2.472 · 97 | 1.028 / 1.901 · 64 | 1.745 / 1.957 · 96 | 1.652 / 2.479 · 97 |
| following-2048 | **400** 0.274 / 0.351 · 1 | **400** 0.278 / 0.721 · 1 | **400** 0.299 / 0.348 · 1 | **400** 0.317 / 0.455 · 1 |

## Complete walks

Walk six cases to exhaustion per image at 17 per page. Compare every
ID and score against a sorted list from the separate scan. All 144
walks matched, including empty results, for 55,761 hits across 3,366
pages. The all-words case requires `the photosynthesis`. The any-word
case uses `quokka photosynthesis`. Prefix uses `photosynthesi` and
phrase uses `and photosynthesis`. The channel list takes two IDs
with a date floor and a tag exclusion. The tag list uses `fuerza`
with a mature-tag exclusion and a zero minimum duration.

An extra 25 walks sorted 300 tied matches across two 16,500-row frozen
images and a live tail. All five orders at limits 1, 2, 7, 24 and 100
matched the model. See the [guard tests](search-verification.md)
and the [separate quoted walks](search-suggestions.md#full-size-controls).

| Corpus | All | Any | Prefix | Phrase | Channels | Tag | Hits per image | Pages per image |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100k real | 3 | 3 | 3 | 1 | 1 | 1 | 12 | 6 |
| 100k generated | 2 | 3 | 2 | 0 | 0 | 0 | 7 | 6 |
| 1M | 44 | 48 | 45 | 7 | 7 | 9 | 160 | 12 |
| 10M | 461 | 507 | 476 | 61 | 89 | 94 | 1688 | 103 |
| 44M | 2034 | 2237 | 2102 | 271 | 384 | 408 | 7436 | 440 |
| 1M raw | 44 | 48 | 45 | 7 | 7 | 9 | 160 | 12 |
| 10M raw | 461 | 507 | 476 | 61 | 89 | 94 | 1688 | 103 |
| 44M raw | 2034 | 2237 | 2102 | 271 | 384 | 408 | 7436 | 440 |
