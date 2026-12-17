# Single-node playback capacity

**Yes for 10 million qualified plays per day with provisioned disk.**
That is 115.74 plays/s averaged over 86,400 seconds. This node sustained
116/s with one count read per play on a file already at one million.
Eight callers writing as fast as possible completed 965/s at the median.
There is no retention limit. The demo's shared 32 GiB LMDB is much too
small for sustained traffic at this rate. See [storage](#storage) and the
[operator guide](views.md).

## HTTP measurements

Local packaged devices on stock HyperBEAM v0.11.1 (`acb90b141`), OTP
28.5, Apple M5 Max, 18 logical CPUs, 128 GiB, macOS 26.7.3, Node 26.7.0.
No kernel patches active. Used a separate writable 32 GiB LMDB via
`view-store`, the read-only local index snapshot and a separate nonzero
fixture in the ordinary store. Raised the single-source rate limit for
loopback. Disabled startup work and search indexing. Other work on this
host varied considerably. Measurements are local, without WAN or a remote
snapshot. Times are UTC on 2026-12-13.

### At the requested rate

Schedule 1,160 pairs over ten seconds for each trial, up to 24 outstanding
pairs. Read one ID then immediately POST a view with a fresh user agent.
Use a fresh subject or a different preloaded million-view file in each
round. Warm its count once before timing. Probe `GET /~meta@1.0/info/address`
20 ms after each probe completes. Idle controls use the same pacing over
three seconds. All six final totals matched. Read latency includes delay
from the scheduled arrival. Each pair of latencies is p50 / p99 in ms.

| File | Round | Pairs/s | Count | View | Address | 1 min load, start → end |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| New | 1 | 115.90 | 6.37 / 13.12 | 5.73 / 8.77 | 8.09 / 12.88 | 25.48 → 23.56 |
| New | 2 | 115.98 | 6.28 / 11.18 | 5.67 / 8.05 | 8.09 / 13.11 | 21.66 → 20.39 |
| New | 3 | 115.95 | 6.51 / 20.83 | 5.95 / 10.59 | 8.60 / 14.96 | 20.39 → 19.12 |
| New | Median | 115.95 | 6.37 / 13.12 | 5.73 / 8.77 | 8.09 / 13.11 | |
| Million | 1 | 115.94 | 7.68 / 22.19 | 5.90 / 11.49 | 8.67 / 14.25 | 23.56 → 23.75 |
| Million | 2 | 115.96 | 7.21 / 12.73 | 5.62 / 7.67 | 8.23 / 12.42 | 22.88 → 21.66 |
| Million | 3 | 115.92 | 7.09 / 12.49 | 5.65 / 7.94 | 8.28 / 12.99 | 18.79 → 17.96 |
| Million | Median | 115.94 | 7.21 / 12.73 | 5.65 / 7.94 | 8.28 / 12.99 | |
| Idle | 1 / 2 / 3 | | | | 8.27 / 10.76, 8.25 / 10.10, 7.61 / 9.56 | 25.48, 22.88, 20.39 |
| Idle | Median | | | | 8.25 / 10.10 | |

### Saturation

Same keep-alive harness as the previous pass, five seconds of admission per
cell plus drain. One outstanding request per worker, no think time, different
user agent on every request, one fresh shared subject per cell. Warm up 64
distinct viewers. Rotate 1, 8, 64 then 8, 64, 1 then 64, 1, 8. Interleave
the batch before the first, second and third write cell respectively.
Check HTTP 200, plain JSON, success and the stored total after each cell.
All **39,336 of 39,336** writes counted. Percentiles are nearest rank.
Medians are per column across rounds. View cells give **requests/s, p50 / p99 ms**.

| Callers | Round 1 | Round 2 | Round 3 | Median |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 123.15, 7.27 / 18.28 | 87.67, 8.29 / 38.98 | 141.16, 6.68 / 12.29 | 123.15, 7.27 / 18.28 |
| 8 | 899.10, 7.49 / 30.98 | 965.45, 7.08 / 27.23 | 1,120.91, 6.45 / 19.47 | 965.45, 7.08 / 27.23 |
| 64 | 1,451.27, 40.23 / 123.22 | 1,370.25, 42.34 / 142.01 | 1,673.45, 34.76 / 103.41 | 1,451.27, 40.23 / 123.22 |
| Sequential idle address | 10.66 / 28.44 | 9.17 / 41.32 | 9.24 / 24.01 | 9.24 / 28.44 |
| Address during 64 | 44.93 / 137.88 | 48.85 / 139.03 | 48.49 / 138.76 | 48.49 / 138.76 |

The saturation runs began with a sequential idle control. Address probes
during 64 writers were paced at 20 ms after each response. Probe sample
sizes were 70, 71 and 69. The first round overlapped a local browser
check. At saturation unrelated latency rises substantially. Do not use
the 64-caller rate as the operating target.

| Round | 1 min load from first to last sample | 5 min | 15 min |
| ---: | ---: | ---: | ---: |
| 1 | 33.62 → 43.96 | 47.19 → 48.05 | 49.38 → 49.59 |
| 2 | 43.96 → 51.55 | 48.05 → 49.50 | 49.59 → 50.05 |
| 3 | 51.55 → 48.54 | 49.50 → 49.12 | 50.05 → 49.90 |

### Batch of 100

For each round seed a separate set of real LMDB markers and version keys
through `hb_store:write`, then flush before starting the server. One file
has 1,000,000 views, ten have 10,000 each, nine have three and 80 have
none. All markers are on the same day. Half the IDs are legacy hex with
no matching historical row. Half are native and, under the device of that
date, skipped the historical read (see [generic device](#generic-device)).
Validate the ID order and
all 100 totals on every request. Cold is one first read without published
counts, with no OS page-cache eviction. Warm is 100 unchanged reads. Dirty
is 100 more reads each following a new viewer of the million-view file.
The intervening writes are excluded from read latency.

| Round | Cold ms | Warm p50 / p99 ms | Dirty p50 / p99 ms | 1 min load |
| --- | ---: | ---: | ---: | ---: |
| 1 | 660.41 | 30.96 / 281.73 | 64.66 / 221.93 | 33.89 → 36.73 |
| 2 | 644.81 | 43.85 / 229.99 | 76.37 / 477.06 | 48.90 → 48.22 |
| 3 | 735.68 | 54.35 / 250.77 | 50.65 / 259.79 | 53.73 → 47.72 |
| Median | 660.41 | 43.85 / 250.77 | 64.66 / 259.79 | |

## Correctness

- Three times, 64 concurrent HTTP clients delivered 20,000 distinct views
  to one file while three readers recomputed counts. Results were 20,000
  each time. All 129, 181 and 128 observations stayed between completed
  writes at read start and issued writes at read end, with no regression
  per reader. Three more trials of 256 requests with an identical peer
  and user agent returned one each.
- Separately, park **20,000 Erlang workers** on a start message, then
  release them into the packaged handler on the node with separate user
  agents. All three files reached 20,000. Dispatch through completion took
  1,310, 426 and 479 ms. These calls bypassed HTTP.
- The deterministic midnight test starts with 32 viewers. Sixty-four
  workers each play on day two, finish a day-one play and repeat day two
  while reading. Total 128. Another test delivers a stale day summary
  after a late arrival in the same partition and a newer summary. The
  answer remains three. The tests inject adjacent day numbers, without
  changing the system clock.
- Three different sets of forwarded headers on the same untrusted
  loopback connection identity produced one marker. Verified its exact
  location from the node wallet, UTC day, site, `127.0.0.1` and actual
  user agent. The default store path returned 42 then 43 after two
  identical requests. With `view-store` set to `[]` the same file read
  42 and writes returned 503.

## Storage

One fresh LMDB per size and round. Each run covered one UTC day across
1,000 equally popular native IDs. Every play had a unique user agent.
Called the actual device handlers directly with the stock LMDB store,
using up to eight workers. Flushed, counted every subject in batches of
100, verified the total, then flushed again. Read the newer of the two
LMDB meta pages. Live bytes are main-tree branch, leaf and overflow pages
at 16,384 bytes/page. File bytes are the observed length of `data.mdb`,
including reusable space. The two are different measures of the same
database. Do not add them.

| Distinct plays | Keys before counts | Keys after counts | Live bytes after, rounds 1 / 2 / 3 | File bytes after, rounds 1 / 2 / 3 |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 3,000 | 5,000 | 917504 / 917504 / 966656 | 1064960 / 1081344 / 1114112 |
| 1,000,000 | 1,251,959 | 1,503,918 | 275333120 / 275005440 / 275775488 | 447627264 / 497303552 / 520830976 |
| 10,000,000 | 10,257,000 | 10,514,000 | 1997193216 / 2004664320 / 1998176256 | 4792320000 / 4382834688 / 4248731648 |

One-minute load at each final flush, by ascending size, was 17.96, 20.58,
13.06 in round one, 13.06, 12.74, 12.10 in round two and 12.10, 11.37,
16.76 in round three. Each size had the same key count across rounds.

Medians below use decimal units. Each pair is live tree / file. Annual
numbers multiply the one-day sample by 365. File extrapolation illustrates
the impact of carrying the full high-water allocation each day. LMDB can
reuse free pages in a continuing database. Neither column predicts the
exact disk requirement of a year-long run.

| Plays/day | Plays/s | Keys/play | Bytes/play | MB/day | GB/year |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 0.0116 | 5.000 | 917.5 / 1081.3 | 0.918 / 1.081 | 0.335 / 0.395 |
| 1,000,000 | 11.57 | 1.504 | 275.3 / 497.3 | 275.3 / 497.3 | 100.50 / 181.52 |
| 10,000,000 | 115.74 | 1.051 | 199.8 / 438.3 | 1998.2 / 4382.8 | 729.33 / 1599.73 |

**Distribution matters.** Each distinct viewer adds one marker. Each
occupied partition and day adds one stamp and, once counted, one summary.
Repeats change versions without adding keys. There is no deletion.
With 100,000 plays across 1,000 files the median was 502.7 live bytes/play
(267,632 keys). With 10,000 different files getting one play each it was
822.5 (50,000 keys). Holding those mixes constant at 10 million/day gives
1.83 TB and 3.00 TB of live pages per year respectively. With the denser
measured 10-million mix even an otherwise empty 32 GiB map would only hold
about 17 days of live pages before accounting for free space and other data.
Use a dedicated map, size the physical volume for the audience, and
monitor both. Provision for growth before deploying.

## Browser and regression checks

Chromium 151.0.7922.34 loaded the production static manifest build on a
local hash route. Static assets were served locally and node requests
forwarded to the packaged server. The legacy video was a locally signed
fixture served through the historical stores. Its known 42 came from
a read-only LMDB. The local search export has no verified nonzero counts.
The second video was a fresh upload using the node's generic message
write path. Both played a 36-second WebM. No public requests were allowed.

| Page | Initial | Refresh after first play | Refresh after second | Active time at POST, ms |
| --- | ---: | ---: | ---: | ---: |
| Legacy | 42 | 43 | 43 | 30180 / 30051 |
| Native | 0 | 1 | 1 | 30260 / 30044 |

Paused and sought to 31 s before resuming near the start. Neither jump
qualified. Exactly two play POSTs per page across the two plays, all 200.
No heartbeat and no script from a node device. External resource attempts,
including a Google Cast sender script, were blocked before transport.
The time check uses observed media events and outgoing request times.

| Check | a07dd61 | Candidate |
| --- | --- | --- |
| Selected packaged device tests on port 19441 | 39 passed | 6 passed |
| `pnpm run check` | 0 errors, 6 warnings | 0 errors, 6 warnings |
| `pnpm run typecheck:tsc` | Pass | Pass |
| `pnpm run test:static-manifest` | 15 passed | 15 passed |

The base suite included the retired collector. The candidate runs
`HB_PORT=19441 rebar3 device test -m dev_odysee_file`, now
`rebar3 device test -m dev_views`. The six cases cover
snapshot addition and disabled writes, bad inputs, caller identity, stale
summaries, parallel writes and a deterministic day boundary. The production
static build also passed. Excluded public integration tests,
a physical midnight wait, crash recovery, multi-node
coordination and a year-long soak. The [design review](../decisions/view-counter.md)
describes the consistency and durability limits.

## Generic device

On 16 December the device became `views@1.0` (`dev_views`). The live layout,
salt, writes and roll-up are unchanged, under `~views@1.0/` instead of
`~odysee-file@1.0/`. The measurements above were taken with the earlier
device. One step changed: every subject now reads its baseline, where native
IDs used to skip that read, so each subject without a baseline row costs one
ordinary-store miss, as legacy IDs without a row always did.

Measured the old and new handlers side by side, called directly in one VM on
the same three LMDB stores (cache and snapshot as the ordinary store, a
separate `view-store`): 100 native subjects, ten with 1,000 viewers and 90
with three, all baseline misses. Each round alternated 200 batch reads and
1,000 single views per device, ms p50 / p99, at 04:14 UTC on 17 December
with a one-minute load of about 4.5.

| Round | `view-count` of 100, old | `view-count` of 100, new | `view`, old | `view`, new |
| --- | ---: | ---: | ---: | ---: |
| 1 | 0.94 / 1.76 | 1.54 / 3.00 | 0.006 / 0.015 | 0.006 / 0.014 |
| 2 | 0.88 / 1.48 | 1.46 / 2.44 | 0.006 / 0.015 | 0.006 / 0.015 |
| 3 | 0.90 / 1.26 | 1.48 / 2.20 | 0.006 / 0.018 | 0.006 / 0.014 |

Writes cost the same. A batch of 100 native subjects costs about 0.6 ms more,
about 6 µs per subject, against an HTTP batch median of 43.85 ms above. The
single-ID read at the requested rate adds the same few microseconds. The
capacity conclusions stand.

On the candidate's full store list the store device and the Arweave store
refuse a key that is not an ID without a lookup. Over HTTP on a local
candidate (port 19863, same host), 50 batches of 100 fresh native IDs after
ten warm-up requests took 12.37 ms at the median and 15.80 ms at p99.
