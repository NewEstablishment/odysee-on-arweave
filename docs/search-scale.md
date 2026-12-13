# Candidate search measurements

## Selection limits

Keep **2,048 values total and 128 KiB of JSON**. All exact fields count,
including flat parameters, exclusions and duplicates. A list with 23
exclusions leaves 2,025 channel slots. Each further exact value uses
one of those slots. Neither the device nor a caller should truncate the
selection. Numeric range endpoints and text terms have separate limits.

Rebuilt from 649,090 imported records on stock v0.11.1 at the format of
`763555b`, with candidate policy, withdrawals and an empty writable
store. Run `python3 scripts/search/selections.py` after the snapshot,
then `search_selections:run/0` against the closed `legacy` image.
Sample 2,048 distinct nonempty channel IDs without replacement from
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
list only scans one live list. The last request forces the reader to
visit numeric columns throughout a dense result. All three attempts
stopped at the existing call cap with no IDs. The new parser limits
do not buy a larger work budget.
