# Round 1 measurements of the generic image

For the configured image and device path see the [current results](search-scale.md).

All six full-size images met the [predeclared targets](../decisions/search-engine.md).
Each contains **44,000,000 generated documents**, 68,009,017 terms and
6,537,738,458 postings. With Unicode analysis repeated on every row the
median build took **4,796.378 seconds** and the median closed file was
**29.776 GB**. Starting with sorted term vectors took 2,158.137 seconds.
Both totals include source setup. The local real corpus is smaller.
Retrieval quality on human-labelled queries remains unmeasured.

| Target at 44M | Limit | From raw text | From vectors |
| --- | ---: | ---: | ---: |
| Closed file | 50 GB | 29.773–29.814 GB | 29.736–29.931 GB |
| Build including setup | 6 hours | 4,702.122–4,930.969 s | 2,094.325–2,569.097 s |
| Very common word p95 | 20 ms | 0.473 ms | 0.667 ms |
| Two common words p95 | 150 ms | 27.328 ms | 31.448 ms |
| Rare plus common p95 | 50 ms | 5.299 ms | 7.603 ms |
| Natural disjoint pair p95 | 500 ms | 85.172 ms | 101.182 ms |
| Dense disjoint pair p95 | 500 ms | 37.302 ms | 42.793 ms |
| Newest channel p95 | 10 ms | 0.377 ms | 0.609 ms |
| Newest tag p95 | 10 ms | 0.331 ms | 0.565 ms |
| Mean added hook cost | 2 ms | 0.123 ms | 0.140 ms |

The two series serve the same format with the same code. Their query
time differences include changes in machine load. The [first tables](#closed-images-and-build-costs)
include the 100k raw comparisons and the three larger vector builds at
each size. The [raw analysis tables](#raw-build-sizes-and-times) cover
the three larger sizes from text.

See the [contract and limits](search-index.md) and
[reproduction steps](../scripts/search/README.md). This was a shared
18-core, 128 GB machine running OTP 28.5 and stock HyperBEAM v0.11.1
(`acb90b14`). The dependency checkout was clean. All serving code is in
the Forge archive. The only external engine used was the read-only local
source of measured data.

## Corpus

Take one consistent snapshot of the two local indexes. Exclude the
transport ID from text, preserve immutable locators, map importer names
to generic fields, and use `sort_time` in seconds. The first snapshot
contained 649,646 claims and seven messages. The first 100k rows were
used unchanged in order of selection for the prototype comparison.
They have far fewer tags than a random slice of the whole snapshot.

| 100k sample | Postings | Distinct word terms | Distinct tags | Channels | Word p50 / p95 | Tag p50 / p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| First real | 13,231,701 | 568,043 | 84,073 | 6,751 | 91 / 298 | 2 / 16 |
| Shuffled real | 14,805,734 | 619,749 | 201,869 | 7,632 | 114 / 298 | 4 / 28 |
| Generated | 14,845,201 | 614,452 | 199,008 | 7,616 | 114 / 299 | 4 / 28 |

The full sample has 2,350,307 word terms, 799,338 normalized tags and
14,218 channels. A deterministic shuffle gave 212,000, 619,749,
1,941,811 and 2,350,307 word terms at 20k, 100k, 500k and 649,653
rows. Log slopes from the last two of these points are 0.7292 for
words, 0.7270 for tags and 0.3154 for channels. Each population cycle
walks a permutation of the measured templates. Within a row this keeps
field mix, text length, frequency, type, channel and tag co-occurrence.
A deterministic fraction of singleton terms receives new spellings in
later cycles according to each measured slope. Each generated locator
is a unique 66-byte surrogate. Timestamps are empirical quantiles in
descending order. The median timestamp in both the full source and
100k generated rows is 1,789,948,800.

The generator preserves marginal time distribution and resamples whole
rows. It breaks correlations between time and topic. It repeats common
vocabulary, underrepresents new combinations, and cannot predict unseen
languages or actual growth at 44M. Singleton aliases and the artificial
disjoint pair are added at the term boundary after analysis. The two
stress words add 50,000 postings to 100k generated rows. No such terms
were added to real rows.

## Protocol

* Each fresh 100k trial read raw fields and ran the Unicode analyzer. The
  generated 100k source pays the setup cost of loading templates from the
  entire real population. At 1M, 10M and 44M the three primary trials
  started at the builder's term-vector interface. They include generation
  of every row, timestamp, alias, locator and posting. The source
  snapshot, one-time calibration and reference scan are outside the
  builder. Separate raw controls repeat analysis for each occurrence.
* Use eight workers for 100k and twelve for larger inputs. Run up to four
  reducers. Time from store start through both flushes and close. Total
  adds source setup. The first table gives medians. File bytes include
  unused LMDB pages. Live bytes use the latest meta page's main B-tree
  page counts at 16 KiB per page. Posting counts include field names and
  filters. One GB is one billion bytes.
* Load is the one-minute system load from `uptime` at the sampling points.
  Highest sampled BEAM memory uses 30-second samples, excludes file
  mappings, and may miss short peaks. This is not RSS. For the nine
  larger primary builds the largest observed total benchmark directory
  size was 34,167,775,232 bytes, sampled every 15 seconds.
* For each live pair use the same 500 freshly signed real messages with
  the hook disabled and enabled, alternating order across trials. Include
  the source write, the hook and the final store flush. Exclude signing
  and the following correctness query. Frozen stores are configured but
  the write path never scans them. The spread reflects shared CPU and
  disk load. Each write creates a small live posting per term and a
  publication vector. The compact static bytes per posting do not apply
  to an unrotated live tail.
* Each timed query goes through the packaged device via AO-Core, with
  call counts on `hb_store_lmdb:read/3` and `list/3`. These counts exclude
  page faults and physical disk reads. Exclude a warm-up page and
  its cursor check. Run 100 rounds of all nine predicates per image,
  interleaving the six small images for each case. Cycle through 10M,
  1M and 44M three times, one full-size image on disk at a time.
  Percentiles are pooled nearest ranks. These measurements exclude HTTP,
  hydration and WAN latency. They include reading the winning locators.
* Independently scan every analyzed document, count DFs, score without
  using the index, group equal evidence and retain the first forty rows
  per group. Compare SHA-256 over ordered IDs and integer scores. The
  independent scorer shares the analyzed input and generator, so it
  tests indexing and ranking. Linguistic accuracy is outside that check.
  All 13,734 pages across the five primary cases agreed,
  including 2,748 at 44M. A further deterministic differential run
  checked 530 pages over 57,912 rows in three stores with tied dates,
  54 predicate and sort combinations and page sizes from 1 to 100.

## Fixed query set

| Case | Terms or fields | Document frequency at 44M |
| --- | --- | ---: |
| common | `legacy` | 43,961,935 |
| pair | `legacy stream` | 43,961,935 and 42,707,474 |
| rare | `legacy photosynthesis` | 43,961,935 and 2,032 |
| disjoint | `opinions por`, found by co-occurrence scan | 1,139,856 and 980,421 |
| dense | `leftquartile rightquartile`, mutually exclusive by construction | 11,000,000 each |
| channel | blank text, channel `9ea16359beea98e6b69a1e61893c46f04e8c5d9f` | 834,180 |
| tag | blank text, tag `music` | 1,455,668 |
| filtered | `music`, type `stream` | 5,160,507 and 42,696,231 |
| newest | `music`, newest first | 5,160,507 |

Both disjoint tests have zero hits. On the unmodified real samples the
dense case tests two absent words. The common pair at 44M still reads
5,396 keys. That is a material limitation for remote stores. Sparse
negative intersections use fewer calls but more per-entry comparisons
than the dense bitmap case.

## Closed images and build costs

| Corpus | Terms | Postings | File GB | Live GB | File B/post | File B/doc | Live B/post | Live B/doc |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100k real | 658,870 | 13,231,701 | 0.1562 | 0.0852 | 11.81 | 1562.2 | 6.44 | 851.6 |
| 100k generated | 821,079 | 14,845,201 | 0.1952 | 0.1019 | 13.15 | 1952.2 | 6.86 | 1018.6 |
| 1M | 4,284,833 | 148,639,612 | 1.1745 | 0.8171 | 7.90 | 1174.5 | 5.50 | 817.1 |
| 10M | 23,117,183 | 1,485,774,411 | 7.4040 | 7.1472 | 4.98 | 740.4 | 4.81 | 714.7 |
| 44M | 68,009,017 | 6,537,738,458 | 29.8980 | 29.4962 | 4.57 | 679.5 | 4.51 | 670.4 |

| Corpus | File bytes per run | Build seconds per run | Total seconds per run | Load | BEAM GB |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100k real | 156221440 / 149667840 / 156254208 | 26.862 / 25.004 / 23.122 | 33.264 / 31.672 / 28.621 | 27.4–46.9 | 2.36 |
| 100k generated | 195215360 / 172539904 / 229654528 | 79.304 / 67.875 / 123.128 | 133.299 / 116.583 / 181.433 | 27.0–78.3 | 10.58 |
| 1M | 1174503424 / 1151467520 / 1206583296 | 68.524 / 55.612 / 50.465 | 69.07 / 56.125 / 50.952 | 3.7–19.3 | 1.25 |
| 10M | 7404011520 / 7369818112 / 7562903552 | 737.273 / 604.422 / 512.079 | 737.989 / 605.044 / 512.549 | 4.2–51.5 | 6.46 |
| 44M | 29930504192 / 29898031104 / 29736075264 | 2568.485 / 2093.816 / 2157.65 | 2569.097 / 2094.325 / 2158.137 | 4.1–55.7 | 8.63 |

## Cache writes

| Corpus | Pairs | Mean off µs | Mean on µs | Added µs | Added per build µs | Load |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 100k real | 3 | 1385 | 2444 | 1058 | 1841 / 800 / 533 | 59.2–61.8 |
| 100k generated | 3 | 900 | 1679 | 779 | 607 / 672 / 1058 | 59.2–61.8 |
| 1M | 9 | 337 | 511 | 174 | 265 / 128 / 128 | 4.7–19.8 |
| 10M | 9 | 308 | 462 | 154 | 197 / 144 / 120 | 4.0–13.9 |
| 44M | 9 | 286 | 426 | 140 | 142 / 146 / 132 | 4.0–9.5 |

## Timed query pages

### 100k real

2,745 checked pages. One-minute load 61.4–74.4.

| Case | N | p50 ms | p95 ms | p99 ms | Max ms | Calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 1.378 | 5.150 | 10.895 | 11.731 | 28 | 20 |
| pair | 300 | 1.503 | 5.356 | 11.100 | 16.870 | 36 | 20 |
| rare | 300 | 0.844 | 4.893 | 10.628 | 16.454 | 11 | 3 |
| disjoint | 300 | 1.044 | 4.552 | 8.524 | 10.674 | 4 | 0 |
| dense | 300 | 2.089 | 12.717 | 21.808 | 22.716 | 4 | 0 |
| channel | 300 | 1.198 | 5.290 | 11.352 | 12.268 | 23 | 20 |
| tag | 300 | 1.154 | 4.513 | 8.009 | 13.045 | 24 | 20 |
| filtered | 300 | 1.302 | 4.923 | 10.853 | 11.219 | 26 | 20 |
| newest | 300 | 1.203 | 4.452 | 10.158 | 12.739 | 24 | 20 |

### 100k generated

2,745 checked pages. One-minute load 61.4–74.4.

| Case | N | p50 ms | p95 ms | p99 ms | Max ms | Calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 1.226 | 4.164 | 11.003 | 14.363 | 26 | 20 |
| pair | 300 | 1.741 | 5.878 | 11.456 | 13.543 | 38 | 20 |
| rare | 300 | 0.855 | 4.135 | 10.589 | 13.224 | 13 | 4 |
| disjoint | 300 | 1.189 | 4.872 | 10.771 | 10.937 | 4 | 0 |
| dense | 300 | 1.143 | 5.574 | 10.811 | 14.607 | 18 | 0 |
| channel | 300 | 1.144 | 5.428 | 11.026 | 13.231 | 23 | 20 |
| tag | 300 | 1.166 | 4.163 | 6.461 | 8.818 | 24 | 20 |
| filtered | 300 | 1.286 | 7.047 | 11.001 | 13.257 | 26 | 20 |
| newest | 300 | 1.217 | 5.093 | 9.045 | 10.836 | 24 | 20 |

### 1M

2,748 checked pages. One-minute load 4.8–17.7.

| Case | N | p50 ms | p95 ms | p99 ms | Max ms | Calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 0.332 | 0.533 | 0.605 | 0.711 | 26 | 20 |
| pair | 300 | 0.913 | 1.378 | 1.476 | 1.558 | 148 | 20 |
| rare | 300 | 0.390 | 0.658 | 0.739 | 0.786 | 76 | 20 |
| disjoint | 300 | 1.962 | 2.872 | 3.048 | 3.251 | 21 | 0 |
| dense | 300 | 0.935 | 1.395 | 1.571 | 2.025 | 128 | 0 |
| channel | 300 | 0.290 | 0.479 | 0.546 | 0.578 | 24 | 20 |
| tag | 300 | 0.286 | 0.484 | 0.599 | 0.710 | 24 | 20 |
| filtered | 300 | 0.339 | 0.595 | 0.676 | 1.059 | 26 | 20 |
| newest | 300 | 0.295 | 0.507 | 0.601 | 0.910 | 24 | 20 |

### 10M

2,748 checked pages. One-minute load 4.0–13.8.

| Case | N | p50 ms | p95 ms | p99 ms | Max ms | Calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 0.412 | 0.631 | 0.746 | 1.095 | 26 | 20 |
| pair | 300 | 5.735 | 7.795 | 8.878 | 9.189 | 1246 | 20 |
| rare | 300 | 1.426 | 2.034 | 2.418 | 6.021 | 524 | 20 |
| disjoint | 300 | 17.431 | 24.561 | 26.860 | 59.883 | 168 | 0 |
| dense | 300 | 8.192 | 10.942 | 12.203 | 14.270 | 1226 | 0 |
| channel | 300 | 0.369 | 0.569 | 0.643 | 6.920 | 24 | 20 |
| tag | 300 | 0.323 | 0.522 | 0.632 | 0.724 | 24 | 20 |
| filtered | 300 | 0.438 | 0.669 | 0.780 | 0.859 | 26 | 20 |
| newest | 300 | 0.384 | 0.583 | 0.703 | 0.752 | 24 | 20 |

### 44M

2,748 checked pages. One-minute load 4.0–9.4.

| Case | N | p50 ms | p95 ms | p99 ms | Max ms | Calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 0.424 | 0.667 | 0.781 | 0.816 | 26 | 20 |
| pair | 300 | 23.986 | 31.448 | 38.022 | 38.991 | 5396 | 20 |
| rare | 300 | 4.940 | 7.603 | 8.555 | 13.600 | 2210 | 20 |
| disjoint | 300 | 76.099 | 101.182 | 119.260 | 124.594 | 721 | 0 |
| dense | 300 | 34.339 | 42.793 | 50.290 | 53.887 | 5376 | 0 |
| channel | 300 | 0.352 | 0.609 | 0.756 | 1.407 | 24 | 20 |
| tag | 300 | 0.304 | 0.565 | 0.635 | 0.745 | 24 | 20 |
| filtered | 300 | 0.515 | 0.763 | 0.950 | 1.480 | 26 | 20 |
| newest | 300 | 0.454 | 0.754 | 0.854 | 2.540 | 24 | 20 |

## All local documents

The local source grew during the job. These are two distinct snapshots on
December 12, with index metadata unchanged across each collection. Both
included every record from both local indexes. No authentication or
remote bulk download was needed.

| Snapshot | Claims | Other | Postings | Analysis s | Build incl. setup s | File bytes | Live bytes | Pages matched |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Initial | 649,646 | 7 | 96,203,484 | 121.804 | 84.899 | 1,100,922,880 | 524,943,360 | 916/916 |
| 23:08 EST | 650,595 | 9 | 96,215,327 | 120.393 | 77.726 | 796,131,328 | 530,710,528 | 916/916 |

These were single full-coverage checks. The initial one used the
unordered writer. The second used ordered batches and also passed the
mixed HTTP continuation check. The generated population and all
repeated 100k comparisons use the initial snapshot.

## Analysis on every generated document

The first raw 10M control kept a window of Erlang pairs while analyzing
the next rows. It took 6,673.249 seconds including setup, produced
1,485,774,411 postings in 7,403,487,232 bytes and passed all 916 reference
pages. The HTTP VM segfaulted during exit after logging success on the
three requests. Repeating just that HTTP test on the same image passed
and exited normally.

Retaining the intermediate pairs increased garbage collection work.
On the same 16,384 rows, using one transient binary per row and expanding
the pairs before inversion took 8.127 / 8.518 / 9.929 seconds versus
44.901 / 46.417 / 50.131 seconds. The change is confined to the
offline producer. The terms and impacts matched exactly on 49,152
generated rows across the start, template wrap and end of the 44M
population, and on another 2,653 real rows. The serving format and
inversion logic are unchanged.

The following fresh images used that packed producer. Each generated
occurrence reran the complete analyzer over the original text before
the alias and stress-term step. This measures the offline pipeline with
calibrated templates already available. Collecting those templates,
sampling vocabulary growth and preparing the time distribution are
one-time inputs. No public corpus download or upload is part of a build.

The 1M trials used six workers alongside the original 10M control. Then
the 44M and 10M trials alternated with twelve workers. Sampled total
benchmark disk usage peaked at 34,154,995,712 bytes in this series.
Every image passed the mixed HTTP check. All 8,244 pages agreed with
the independent scan. Together with the first series this gives 21,978
checked pages, including 5,496 at 44M. The sample counts include
repeated queries and warm-up pages. They are not distinct search terms.

### Raw build sizes and times

| Corpus | Terms | Postings | File GB | Live GB | File B/post | File B/doc | Live B/post | Live B/doc |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1M raw | 4,284,833 | 148,639,612 | 1.1519 | 0.8183 | 7.75 | 1151.9 | 5.51 | 818.3 |
| 10M raw | 23,117,183 | 1,485,774,411 | 7.5080 | 7.1535 | 5.05 | 750.8 | 4.81 | 715.4 |
| 44M raw | 68,009,017 | 6,537,738,458 | 29.7763 | 29.4940 | 4.55 | 676.7 | 4.51 | 670.3 |

| Corpus | File bytes per run | Build seconds per run | Total seconds per run | Load | BEAM GB |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1M raw | 1162870784 / 1151942656 / 1110310912 | 301.413 / 279.72 / 344.051 | 353.908 / 330.506 / 396.802 | 18.7–44.5 | 10.14 |
| 10M raw | 7537459200 / 7435075584 / 7508049920 | 1136.934 / 1141.044 / 1145.045 | 1169.092 / 1173.777 / 1177.603 | 3.6–17.0 | 18.43 |
| 44M raw | 29776330752 / 29814325248 / 29773398016 | 4893.435 / 4763.509 / 4669.122 | 4930.969 / 4796.378 / 4702.122 | 3.6–36.5 | 18.43 |

### Raw build hook costs

| Corpus | Pairs | Mean off µs | Mean on µs | Added µs | Added per build µs | Load |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1M raw | 9 | 440 | 772 | 332 | 230 / 337 / 429 | 23.4–28.6 |
| 10M raw | 9 | 282 | 411 | 130 | 126 / 121 / 142 | 3.5–4.9 |
| 44M raw | 9 | 281 | 404 | 123 | 123 / 121 / 126 | 3.7–4.7 |

### Raw build query timings

#### 1M raw

2,748 checked pages. One-minute load 23.2–26.2.

| Case | N | p50 ms | p95 ms | p99 ms | Max ms | Calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 0.592 | 1.310 | 2.270 | 7.407 | 26 | 20 |
| pair | 300 | 1.455 | 2.544 | 4.402 | 7.012 | 148 | 20 |
| rare | 300 | 0.718 | 1.339 | 2.721 | 5.120 | 76 | 20 |
| disjoint | 300 | 2.901 | 4.463 | 7.012 | 17.626 | 21 | 0 |
| dense | 300 | 1.536 | 2.935 | 7.058 | 11.577 | 128 | 0 |
| channel | 300 | 0.510 | 1.223 | 4.053 | 4.720 | 24 | 20 |
| tag | 300 | 0.498 | 1.292 | 2.734 | 3.353 | 24 | 20 |
| filtered | 300 | 0.592 | 1.074 | 2.533 | 4.953 | 26 | 20 |
| newest | 300 | 0.514 | 1.359 | 2.304 | 3.916 | 24 | 20 |

#### 10M raw

2,748 checked pages. One-minute load 3.6–4.6.

| Case | N | p50 ms | p95 ms | p99 ms | Max ms | Calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 0.329 | 0.384 | 0.410 | 0.443 | 26 | 20 |
| pair | 300 | 4.786 | 5.939 | 6.136 | 6.481 | 1246 | 20 |
| rare | 300 | 1.101 | 1.293 | 1.359 | 1.556 | 524 | 20 |
| disjoint | 300 | 18.007 | 22.180 | 23.084 | 23.693 | 168 | 0 |
| dense | 300 | 6.884 | 8.386 | 8.588 | 9.055 | 1226 | 0 |
| channel | 300 | 0.270 | 0.315 | 0.336 | 0.389 | 24 | 20 |
| tag | 300 | 0.251 | 0.298 | 0.308 | 0.359 | 24 | 20 |
| filtered | 300 | 0.338 | 0.397 | 0.419 | 0.445 | 26 | 20 |
| newest | 300 | 0.296 | 0.350 | 0.366 | 0.415 | 24 | 20 |

#### 44M raw

2,748 checked pages. One-minute load 3.4–4.2.

| Case | N | p50 ms | p95 ms | p99 ms | Max ms | Calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 300 | 0.390 | 0.473 | 0.489 | 0.651 | 26 | 20 |
| pair | 300 | 22.477 | 27.328 | 27.956 | 30.958 | 5396 | 20 |
| rare | 300 | 4.480 | 5.299 | 5.872 | 6.422 | 2210 | 20 |
| disjoint | 300 | 74.616 | 85.172 | 92.309 | 95.317 | 721 | 0 |
| dense | 300 | 31.836 | 37.302 | 38.640 | 39.022 | 5376 | 0 |
| channel | 300 | 0.315 | 0.377 | 0.441 | 0.494 | 24 | 20 |
| tag | 300 | 0.280 | 0.331 | 0.369 | 0.500 | 24 | 20 |
| filtered | 300 | 0.482 | 0.587 | 0.609 | 0.756 | 26 | 20 |
| newest | 300 | 0.421 | 0.493 | 0.559 | 0.612 | 24 | 20 |

## Prototype comparison at 100k

The `c6469f1` device ran on the same first 100k real rows, freshly signed,
on the same stock dependency. The first attempt stopped when HyperBEAM
interpreted an `ao:` literal as a link. The rerun prepended a space to
the two affected values before signing. This preserves the word runs and
changes the serialized messages and signed IDs. No kernel edits were made.

The prototype wrote 7,903,212 word postings and 100,000 size records.
Median file size was 1,198,473,216 bytes, with 1,038,024,704 live bytes.
That is 151.64 file bytes per posting and 11,984.73 per document.
The candidate's median file was 156,221,440 bytes for 13,231,701
postings including keys and filters. The prototype took 500.980,
521.676 and 490.169 seconds through the signed cache path, excluding
signing. The candidate's bulk builder reads already selected source rows
without cache writes. These build paths do different work.

In a separate paired hook comparison with fresh tails, three 500-message
pairs per engine averaged 458 µs added by the prototype and 383 µs by
the candidate. These trials alternated engine order and had load
17.97–20.39. Neither write path touched a frozen image.

| Prototype query | p50 ms | p95 ms | p99 ms | Max ms | Calls | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| common | 0.556 | 1.000 | 2.738 | 3.506 | 21 | 20 |
| pair | 1.090 | 3.039 | 7.578 | 17.238 | 62 | 20 |
| rare | 0.455 | 1.064 | 1.981 | 4.014 | 12 | 3 |
| disjoint | 15.459 | 32.186 | 58.621 | 111.231 | 1,154 | 0 |

The prototype table uses 300 measured queries per case with load
21.13–22.41. It returns the fewest distinct words first. On these small
images the prototype had lower positive-query latency. The candidate
did substantially less work on the disjoint query. The 100k candidate
runs had higher load. These are observed timings for different rankings,
so they cannot establish a speedup at equal retrieval quality.

## End-to-end boundary

A stock JSON-configured node served the real image, accepted a newly
signed cache write and returned the live result ahead of both frozen
hits. The `ao-types` annotation for the store module is required. The
mixed HTTP test on every 44M store fetched three frozen IDs, inserted a
signed live hit and checked that the displaced third ID was first on
the next HTTP cursor page. HTTP had no role in the timing table.

Stock `hb_store_arlmdb` read the exact closed 156,221,440-byte real 100k
file. All nine queries matched ordinary LMDB on IDs, scores and cursor.
The earlier 170,557,440-byte image also passed. The local harness
populated `hb_store_arweave_chunk` in a volatile store in 256 KiB chunks
using end offsets. It supplied a single loopback GET for
`/arweave/tx/<root>/offset`, with byte size and one-indexed end both equal
to the file size. The SHA-256 of the file stood in for a transaction ID.
A published file would need a real transaction root, its absolute offset
and size, and access to its actual weave chunks. This rehearsal proves
local image compatibility. It does not test publication, remote
availability, gateway verification or WAN latency. Nothing was uploaded.

## Guard mutations

The stock Forge run went from 14 baseline tests to 24 passing candidate
tests. All three 24-test invocations printed a passing EUnit summary.
Two of these VMs segfaulted at exit. The final rerun exited zero.
The separate 10M HTTP crash report showed a dirty scheduler in
`crypto.so:rsa_generate_key` and a fault at `pthread_rwlock_wrlock`
via OpenSSL. That trace does not establish the cause of the Forge exits.

Each change below was built in an isolated copy, one change per
run. Each listed test actually failed. There were 34 distinct mutations
and a repeat of the byte guard after switching to one million distinct
tokens. The first set used the 22-test version, with the spill and scalar
guards added in the subsequent 23- and 24-test runs. The unmodified
device was used for the measurements.

| Rule removed or changed | Observed failing test |
| --- | --- |
| Accept a caller without the private kernel marker | http_test |
| Include commitments, admit identifier runs, index typed numbers, or omit field names (four separate builds) | skipped_values_test |
| Drop NFKC or case folding (two builds) | unicode_test |
| Score a repeated one-word stub normally or remove title weight (two builds) | ranking_test |
| Increase vocabulary to 10,000 or allow a 16 MB value (two builds) | input_bounds_test |
| Trust the claimed signer, stop folding tags or fold channel IDs (three builds) | filters_test |
| Stop reading local AO links | nested_word_test and nested_word_lmdb_test |
| Treat an orphan as a hit or accept an incomplete manifest (two builds) | publication_test |
| Ignore the recorded spill length or allow a dirty destination (two builds) | incomplete_build |
| Ignore a lower configured store call budget | budget_test |
| Allow 101 results, 8,192 query bytes or 600 query words (three builds) | input_bounds_test |
| Remove normalized field length, offset/filter rejection, UTF-8 validation, or the empty-query cursor check (four builds) | input_bounds_test |
| Load a linked query argument | scalar_query_test |
| Drop the query terms from the cursor digest | paging_test and paging_lmdb_test |
| Drop the generation from the digest, move the cursor back one ordinal, stop a point below the maximum, or give newest a score (four builds) | merged_test |
| Raise the heap floor one result too early | blocks |

Other tests cover replay, unsigned and disabled writes, concurrent signed
writers, misses and conjunctions. The block test crosses 64-bit lanes,
a missing middle window and separate leaves. The mixed HTTP check also
runs outside EUnit against bulk images.
