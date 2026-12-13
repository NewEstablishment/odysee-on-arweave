# Analytics capacity and historical views

Keep the existing collector for a 1,000-visit daily beta with approximate
reports. One node cannot take a million or ten million daily visits with
the current layout. The historical [snapshot](odysee-analytics.md#cutover)
works independently of that limit.

## Budget for one site

| Visits/day | Session/s | Event/s | Playback/s | Total pings/s | At 3× | Extra counts/s | Retained/day | Retained/year | One node |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1,000 | 0.174 | 0.023 | 0.231 | 0.428 | 1.28 | 0.012 | 5.60 MB | 2.04 GB | Yes for capacity |
| 1,000,000 | 174 | 23 | 231 | 428 | 1,285 | 11.6 | 5.60 GB | 2.04 TB | No |
| 10,000,000 | 1,736 | 231 | 2,315 | 4,282 | 12,847 | 116 | 56.0 GB | 20.4 TB | No |

Assume one visitor per visit, a fresh ID, IP, page, subject and interaction,
180 visible seconds and one uninterrupted completed play. Budget 15 page
requests (start, twelve 15 s ticks, both unload transports), two actions
(Play and Complete), 20 playback requests (start, eighteen 10 s ticks,
complete) and one separate 20-subject batch. A final tick can race completion.
Exclude previews, pauses, retries, bots, other page requests and competing
node traffic. Divide by 86,400 for the mean. The 3× peak is an assumption.
For retention use 365 days, decimal units and the median live tree at 100k
(5,602 B/visit). This estimates distinct keys from short plays. Longer
durations and more actions enlarge values, repeated visitors and popular
pages share keys. Exclude LMDB spare pages and unrelated data. The demo
32 GiB map would have room for about six days at 1M or 15 hours at 10M
even if otherwise empty and ingestion kept up.

**The first limit is the daily record.** Each page ping and action decodes,
modifies and encodes the whole site/day. At the measured 1,394 B per
distinct visit, one day's value would reach about 1.39 GB or 13.9 GB at
the two larger sizes. Even the 100k probe below needed over five seconds
per update. With 17 updates per visit and uniform arrivals, rewriting an
average half-full day implies about 11.8 GB, 11.8 PB and 1.18 EB of
logical daily JSON writes respectively. These extrapolations describe
offered work. They are neither retained space nor measured disk I/O.

**The second limit is contention.** Even with a small day and distinct
subjects the candidate's median 64-client rates were 119 page and 225
playback requests/s in separate tests. At 1M the mean alone calls for
174 and 231 together. At 10M playback alone needs over ten times that
measured rate. A popular subject adds a shared lock.

The smallest change worth testing first is a warm salt read with a
locked recheck only on a miss (two call sites, roughly 20–30 lines).
That targets long waits only. A viable larger collector also needs
bounded updates and serialized or batched increments per key. Move
visitor, IP and page detail out of the daily JSON, aggregate deltas by
dimension and time bucket, and fold buckets on report reads. Keep exact
qualification and replay state per subject/viewer. Budget at least the
3× rates above and limit retention by rotating closed time partitions.
For scale, even 1,000 distinct visits per partition needs 1,000 or 10,000
partitions per day. Partitioning alone leaves the rewrite and race.
I would budget a few hundred lines for the write and report paths plus
concurrency and retention tests. That is a planning estimate. The measured
problem cannot be solved by a 50-line salt or heartbeat change. No
throughput change was made or assumed.

## HTTP trials

Apple M5 Max, 18 logical CPUs, 128 GiB, OTP 28.5, stock HyperBEAM v0.11.1
(`acb90b1`). All four optional patches were off. Separate local nodes ran
the packaged devices for `38daba5` and the candidate, with fresh stores,
keys and the configured persistent visitor mode. Search writes and startup
jobs were off. The single-source rate limit was raised for loopback. The
candidate mounted both read-only fixtures. The shared host was busy,
including overlapping growth tests. Compare capacity to demand, and avoid
attributing differences between runs to a code speedup.

Warm 64 visitors and subjects with a start, playback start and Play each.
One HTTP keep-alive worker per caller, one outstanding request each, no
think time. Advance simulated durations and sequences each time. Rotate
request and concurrency order through three rounds. Each cell admits work
for five seconds. Include drain time in throughput and latency. Validate
HTTP 200, response bodies, distinct playback sequences and 20 returned
rows for counts. Base required extracting JSON from multipart. All 32,288
base and 46,061 candidate main-loop responses including idle succeeded,
as did 1,484 and 1,945 additional address probes. Check stored totals too.

Cells give **requests/s / p50 ms / p99 ms**. Percentiles use nearest rank,
medians are per column across rounds. Address tables give **p50 / p99 ms**
for `GET /~meta@1.0/info/address`. Each round began with sequential idle
requests. During each 64-caller cell a separate worker waited 20 ms after
each address response before probing again. Load averages are sampled at
cell boundaries, times on 2026-12-13 UTC.

### Base

| Request | Clients | Round 1 | Round 2 | Round 3 | Median |
| --- | ---: | ---: | ---: | ---: | ---: |
| session | 1 | 21.97 / 38.15 / 134.18 | 17.21 / 52.81 / 154.47 | 89.68 / 10.89 / 18.58 | 21.97 / 38.15 / 134.18 |
| session | 8 | 134.99 / 25.31 / 497.48 | 175.23 / 18.3 / 474.91 | 96.16 / 33.64 / 619.49 | 134.99 / 25.31 / 497.48 |
| session | 64 | 150.32 / 30.19 / 3859.68 | 70.39 / 78.46 / 4984.57 | 52.33 / 102.13 / 8261.88 | 70.39 / 78.46 / 4984.57 |
| event | 1 | 85.19 / 11.42 / 32.67 | 31.69 / 26.35 / 80.3 | 48.82 / 18.3 / 43.57 | 48.82 / 18.3 / 43.57 |
| event | 8 | 159.84 / 38.65 / 165.49 | 470.02 / 16.2 / 27.21 | 776.3 / 9.86 / 17.75 | 470.02 / 16.2 / 27.21 |
| event | 64 | 308.11 / 190.44 / 535.72 | 346.43 / 175.8 / 312.97 | 378.66 / 171.27 / 252.28 | 346.43 / 175.8 / 312.97 |
| engagement | 1 | 56.42 / 14.04 / 70.64 | 40.29 / 22.85 / 56.29 | 32.92 / 28.49 / 70.64 | 40.29 / 22.85 / 70.64 |
| engagement | 8 | 298.37 / 8.06 / 250.02 | 61.97 / 40.95 / 994.51 | 134.54 / 14.59 / 502.24 | 134.54 / 14.59 / 502.24 |
| engagement | 64 | 93.88 / 68.92 / 5400.11 | 264.89 / 16.05 / 1991.92 | 49.61 / 113.47 / 7843.44 | 93.88 / 68.92 / 5400.11 |
| counts | 1 | 28.98 / 25.61 / 114.18 | 68.1 / 13.45 / 33.75 | 19.27 / 47.75 / 131.15 | 28.98 / 25.61 / 114.18 |
| counts | 8 | 148.21 / 44.06 / 192.27 | 57.78 / 125.53 / 361.02 | 39.13 / 158.41 / 714.26 | 57.78 / 125.53 / 361.02 |
| counts | 64 | 339.76 / 189.63 / 309.61 | 28.49 / 2497.75 / 2566.03 | 251.78 / 235.91 / 484.96 | 251.78 / 235.91 / 484.96 |

| Address, ms | Round 1 | Round 2 | Round 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| Idle | 14.98 / 124.97 | 11.87 / 21.8 | 19.19 / 61.96 | 14.98 / 61.96 |
| session | 12.75 / 27.46 | 13.83 / 38.85 | 17.78 / 52.18 | 13.83 / 38.85 |
| event | 89.67 / 231.91 | 22.39 / 181.86 | 18.32 / 79.15 | 22.39 / 181.86 |
| engagement | 26.93 / 145.27 | 11.58 / 18.17 | 17.34 / 37.33 | 17.34 / 37.33 |
| counts | 11.6 / 16.7 | 17.24 / 69.7 | 7.03 / 10.58 | 11.6 / 16.7 |

| Round | Idle finished UTC | Load at start, 1/5/15 min | 1 min range | Load at end, 1/5/15 min |
| --- | --- | ---: | ---: | ---: |
| 1 | 00:44:46 | 39.96 / 25.22 / 14.75 | 39.96–53.5 | 44.8 / 30.67 / 17.74 |
| 2 | 00:46:02 | 44.8 / 30.67 / 17.74 | 42.61–71.63 | 71.63 / 40.76 / 22.71 |
| 3 | 00:47:22 | 71.63 / 40.76 / 22.71 | 71.63–83.44 | 76.24 / 50.29 / 28.02 |

### Candidate

| Request | Clients | Round 1 | Round 2 | Round 3 | Median |
| --- | ---: | ---: | ---: | ---: | ---: |
| session | 1 | 32.97 / 25.7 / 89.65 | 50.1 / 16 / 99.7 | 67.52 / 10.63 / 61.11 | 50.1 / 16 / 89.65 |
| session | 8 | 161.6 / 19.61 / 569.02 | 191.14 / 14.95 / 443.89 | 136.74 / 18.29 / 608.82 | 161.6 / 18.29 / 569.02 |
| session | 64 | 186.76 / 18.06 / 2687.72 | 118.52 / 29.38 / 3303.98 | 114.92 / 25.71 / 3469.66 | 118.52 / 25.71 / 3303.98 |
| event | 1 | 93.72 / 9.92 / 22.64 | 85.89 / 10.57 / 25.09 | 43.91 / 14.66 / 115 | 85.89 / 10.57 / 25.09 |
| event | 8 | 564.75 / 13.22 / 28.3 | 652.59 / 11.7 / 23.17 | 482.33 / 12.77 / 60.94 | 564.75 / 12.77 / 28.3 |
| event | 64 | 558.52 / 112.33 / 178.96 | 912.85 / 67.46 / 109.29 | 709.63 / 75.84 / 271.17 | 709.63 / 75.84 / 178.96 |
| engagement | 1 | 72.72 / 10.79 / 41.34 | 59.33 / 12.33 / 72.12 | 80.37 / 7.82 / 82.9 | 72.72 / 10.79 / 72.12 |
| engagement | 8 | 242.95 / 9.89 / 355.12 | 154.34 / 13.36 / 690.31 | 161.65 / 14.25 / 631.95 | 161.65 / 13.36 / 631.95 |
| engagement | 64 | 225.28 / 14.27 / 2642.59 | 262.54 / 12.6 / 2197.45 | 172 / 14.2 / 3401.79 | 225.28 / 14.2 / 2642.59 |
| counts | 1 | 40.74 / 20.71 / 78.06 | 72.93 / 10.83 / 59.41 | 34.78 / 22.53 / 112.13 | 40.74 / 20.71 / 78.06 |
| counts | 8 | 123.71 / 52.89 / 230.2 | 97.65 / 75.81 / 180.11 | 189.43 / 21.1 / 318.21 | 123.71 / 52.89 / 230.2 |
| counts | 64 | 137.19 / 417.93 / 784.16 | 135.55 / 445.63 / 859.78 | 208.7 / 237.73 / 1239.64 | 137.19 / 417.93 / 859.78 |

| Address, ms | Round 1 | Round 2 | Round 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| Idle | 8.75 / 33.26 | 8.02 / 10.15 | 9.14 / 23.99 | 8.75 / 23.99 |
| session | 8.65 / 12.67 | 9.36 / 26.48 | 9.64 / 32.72 | 9.36 / 26.48 |
| event | 10.87 / 43.07 | 9.46 / 35.31 | 11.21 / 72.46 | 10.87 / 43.07 |
| engagement | 8.55 / 14.51 | 8.41 / 12.39 | 9.1 / 20.33 | 8.55 / 14.51 |
| counts | 8.66 / 15.61 | 8.71 / 19.02 | 8.74 / 24.52 | 8.71 / 19.02 |

| Round | Idle finished UTC | Load at start, 1/5/15 min | 1 min range | Load at end, 1/5/15 min |
| --- | --- | ---: | ---: | ---: |
| 1 | 00:59:00 | 67.63 / 71.68 / 52.24 | 63.08–71.31 | 63.08 / 70.06 / 53.3 |
| 2 | 01:00:16 | 63.08 / 70.06 / 53.3 | 57.58–68.17 | 65.93 / 69.3 / 54.51 |
| 3 | 01:01:33 | 65.93 / 69.3 / 54.51 | 61.56–74.59 | 74.32 / 70.94 / 56.44 |

A second idle control matched the 20 ms pacing. The same series also
measured the actual file adapter against rotating batches of known zero
rows, checking every result. Five seconds per cell, one caller, host
one-minute load 26.3–33.7, values in p50 / p99 ms.

| Request | Round 1 | Round 2 | Round 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| Base idle | 7.75 / 14.30 | 7.84 / 10.11 | 9.50 / 42.82 | 7.84 / 14.30 |
| Candidate idle | 7.54 / 15.14 | 8.23 / 17.10 | 8.78 / 19.49 | 8.23 / 17.10 |
| Candidate file, 20 IDs | 6.95 / 17.52 | 10.15 / 80.41 | 8.50 / 22.28 | 8.50 / 22.28 |
| Candidate file, 100 IDs | 13.50 / 49.90 | 69.39 / 521.67 | 16.39 / 56.63 | 16.39 / 56.63 |

### Success and retained increments

Read the daily record immediately before and after each cell. Divide
duration deltas by 15,000 ms. Totals below sum all three candidate rounds.

| Clients | Session pings | Duration increments | Play events | Daily Play increments |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 756 | 756 | 1,119 | 1,119 |
| 8 | 2,593 | 1,943 | 8,520 | 3,252 |
| 64 | 4,971 | 2,900 | 11,034 | 3,205 |

Including the 64 warmups, the locked subject totals retained all
13,337 base and 20,737 candidate Plays. The daily Play totals retained
4,776 and 7,640. All 64 subjects had a qualified view on each build.
The session and event writers share one unlocked read-modify-write.
The loss was visible even with different visitors and subjects. Treat
dashboard reports as approximate even in beta. This matters separately
from whether clients can inflate view counts.

## Store and lock traces

Erlang call tracing on the HTTP nodes recorded analytics keys passed to
`hb_store:read/2` and `write/2`, key and encoded value lengths, and
monotonic timestamps at `global:set_lock/3` entry and successful return
through `del_lock/2` entry. Tracing was off for throughput. Counts here are
logical keys, including entries passed together in one write. Exclude
transport, LMDB pages and other device activity. Each shorthand path below
is under `analytics/` with the site immediately after its first component.

| Candidate request | Keys read | Keys written | Key B + value B | Locks held in µs |
| --- | --- | --- | ---: | --- |
| Page heartbeat | sites, persistent-visitor-salts, persistent-visitors/H, salts/D, visits/D/V, sessions/D/U, daily/D | visits/D/V, sessions/D/U, daily/D | 184 + 4,756 | site salt 139, persistent H 414 |
| Action | sites, subjects/S, daily/D | subjects/S, daily/D | 99 + 4,088 | subject S 611 |
| Playback before threshold | sites, engagement-salts/B, engagements/S/I, subjects/S | engagements/S/I, subjects/S | 172 + 585 | bucket salt 453, subject S 2,114 |
| First qualifying tick | Same plus engagement-views/B/X | Same plus engagement-views/B/X | 255 + 749 | bucket salt 164, subject S 2,118 |
| Playback after threshold | Same five | engagements/S/I, subjects/S | 172 + 644 | bucket salt 482, subject S 2,476 |
| 20 counts | sites and 20 subjects/S | None | 0 + 0 | None |

D is the UTC date, V the visit ID, H the persistent visitor hash, U the
daily visitor hash, S the subject, I the interaction, B the dedupe bucket
and X the subject/viewer hash. The page row was 485 + 359 + 3,912 value
bytes. At a larger warm day on base the same three writes were
485 + 359 + 94,636 = 95,480 B. The base action wrote 94,839 B and the
pre-threshold playback tick 612 B. Counts read 21 keys on both builds.

The candidate's new page start also checked and created `visitors/D/U`
and `page-views/D/hash(U,page)`. With a cold persistent salt, a new
persistent record and an existing daily salt, this was 9 reads, 7 written
keys and 4,728 B of values. Salt creation and first qualification are
conditional. There is no lock around the final daily write.

A separate trace on base sent three synchronized bursts of 64 requests
per kind after starts. Distinct IDs remove same-subject contention.
Times below are p50 / p99 µs over 192 acquisitions per row. The salt
wait dominated even though the salt was already present.

| Lock | Wait | Held |
| --- | ---: | ---: |
| Session, site salt | 174,147 / 1,176,316 | 614 / 16,849 |
| Session, persistent visitor | 10 / 310 | 524 / 12,446 |
| Playback, site and bucket salt | 193,353 / 2,435,524 | 764 / 24,003 |
| Playback, subject | 14 / 1,449 | 2,494 / 30,250 |
| Event, subject | 26 / 1,213 | 10,820 / 28,397 |

## Retention and working memory

Three fresh OTP VMs ran the base device functions directly with the real
LMDB store. Each visit used a distinct 36-character visitor, visit and
interaction ID, private IP, 40-digit subject and video path. Each sent
a page start, Play action, playback start at 15 s and a qualifying 30 s
heartbeat using simulated time. Check every response and each day's
page loads, unique visitors and path cardinality. Flush and read the
latest committed LMDB meta page at each checkpoint. File bytes include
spare pages. Live bytes count the main tree's branch, leaf and overflow
pages. Memory is `erlang:memory(total)` including binaries, excluding
memory-mapped files and OS page cache. Process RSS was unavailable.

For retention, use 100 visits per independently keyed site-day and five
workers, each serial within its site. This bounds rewrite work and avoids
losing simultaneous daily increments. A 100k checkpoint spans 1,000 such
groups. Values in MB show rounds 1 / 2 / 3 followed by the median.

| Visits | Main keys | File MB | Live MB | VM MB | One-minute load at checkpoint |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 0 | — | — | 52.93 / 52.89 / 52.90 → 52.90 | — |
| 1,000 | 8,040 | 8.14 / 8.24 / 8.01 → 8.14 | 5.59 / 5.59 / 5.65 → 5.59 | 57.37 / 57.16 / 57.35 → 57.35 | 44.80 / 42.93 / 58.55 |
| 10,000 | 80,400 | 57.61 / 58.39 / 59.42 → 58.39 | 55.54 / 56.00 / 56.64 → 56.00 | 57.64 / 57.92 / 57.98 → 57.92 | 45.08 / 59.95 / 57.94 |
| 100,000 | 804,000 | 559.71 / 563.61 / 569.31 → 563.61 | 556.19 / 560.20 / 565.89 → 560.20 | 58.53 / 58.51 / 58.21 → 58.51 | 44.63 / 61.91 / 65.94 |

The eight variable keys here are one visit per day, one persistent
visitor, a daily visitor marker, current session per daily visitor,
visitor/page/day marker, subject aggregate, interaction and qualified
subject/viewer/bucket marker. Four shared keys per group hold the
persistent salt, daily salt, daily JSON and playback bucket salt.
Odysee uses persistent identifiers when supplied. The fallback daily
visitor hash and the playback viewer hash use the server-resolved caller
and user agent. Raw IPs also appear in stored visits and daily breakdowns.
Aging out of active visits, ending a session, crossing a dedupe window or
disabling a site does not delete records. Updates replace values at the
same key. There is no automatic historical purge.

### One busy site

For a complete 1,000-visit day, three serial runs had exactly 8,004
keys and a 1,389,754 B daily value. Files measured 15.91 / 12.75 / 13.47
MB (median 13.47). Live trees were 5.14 / 5.26 / 4.85 MB (median 5.14).
VM memory rose from 52.92 to 57.33 MB at the medians. Runs took 111.87 /
67.28 / 47.29 s (median 67.28), at one-minute loads 51.00 / 73.74 / 49.59.

To isolate a large single update, merge the disjoint 100-visit daily
maps above, summing counters, preserving maxima and verifying distinct
IPs, paths and users. The 1k size matched the serial run exactly. Load
each synthetic daily value into LMDB before each trial, then time a real
new page start and a real subject action on that day. Verify both counters
advance. Sample total VM memory every 20 ms. These are direct device
times on prepared rows. No 10k or 100k serial full-day replay was run.
One-minute load ranged from 60.68 to 68.17.

| Prior visits | Daily B | Page start ms, rounds → median | Action ms, rounds → median | Higher sampled VM peak per pair, MB |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 1,389,754 | 277.6 / 45.1 / 42.2 → 45.1 | 38.9 / 68.3 / 37.2 → 38.9 | 84 / 79 / 82 → 82 |
| 10,000 | 13,914,030 | 515 / 547 / 581 → 547 | 495 / 545 / 550 → 545 | 422 / 422 / 414 → 422 |
| 100,000 | 139,404,242 | 5,387 / 5,325 / 5,441 → 5,387 | 5,269 / 5,341 / 5,350 → 5,341 | 3,715 / 3,935 / 3,715 → 3,715 |

The last VM held about 198 MB before the large updates, including the
input binary. Several simultaneous decodes can be resident at once.

## Static count evidence

Read all 649,646 local search documents by GET. Of those, 556 lacked a
valid legacy ID. Both view fields agreed for all 649,090 distinct valid
IDs. **Every value was zero.** This is a layout and coverage test. Use
the [cutover export](odysee-analytics.md#cutover) for real counts.

| Build | File bytes | B/entry | Seconds | Projected GiB at 44M | AR at 11.25/GiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Mounted | 72,646,656 | 111.92 | 7.187 | 4.586 | 51.60 |
| Second | 72,613,888 | 111.87 | 7.943 | 4.584 | 51.57 |
| Third | 72,040,448 | 110.99 | 6.393 | 4.548 | 51.17 |
| Median | 72,613,888 | 111.87 | 7.187 | 4.584 | 51.57 |

Read back every row of every build. For a six-digit sensitivity check
using the same IDs with synthetic value 123456, file sizes were
77,037,568 / 76,480,512 / 76,644,352 B. The median projects to 4.839 GiB
or 54.44 AR. Estimates use the file length times 44,000,000 / 649,090,
divide by 2³⁰ and apply the supplied rate. Actual digits and packing
matter. Pricing was not fetched and no funds were spent.

A plain read of the mounted export succeeded on the private candidate.

```http
GET /~cache@1.0/read?read=~odysee-file@1.0/views/00001a6e46cb2b1422909ac77b9f83cb1f9d11a4
HTTP/1.1 200 OK

0
```

A separate local two-row fixture supplied 42 for a signed test claim
and zero for a control. The operator snapshot stayed unchanged. The
base node used a loopback stand-in for its old source with identical
values. It fetched the values but returned HTTP 502
(`missing_node_wallet`) both before and after the plays. The generic
analytics backend counted one qualified view for each ID on both builds.
With a native-only query after playback, base lowercased the ID and
reported zero. The candidate returned 42 / 0 / 0 then 43 / 1 / 0 for
legacy / native / control. A second fresh upload on the candidate alone
also advanced 0 to 1. Three real 10 s heartbeats followed each start.
Chromium 151 displayed **43 views** on the local claim page. The browser
used a local manifest-style asset server, signed LBRY fixture and real
node reads. This check covered count rendering. It did not test video decoding.

With identical user agent and no persistent ID, adding forged forwarding
headers changed the base stored address from 127.0.0.1 to 203.0.113.42
and added a unique visitor. On the candidate both visits retained
127.0.0.1 and the second added no unique visitor.

For the separate ARLMDB check, the pinned reader's published-path and
chunk-retention tests guided a local fixture. Supply offset and length
at a loopback transaction-offset route keyed by the file's base64url
SHA-256 as a stand-in transaction ID. Start offset was zero. Put exact
256 KiB chunks, including the short final chunk, in the stock volatile
chunk store with `hb_store_arweave_chunk:write`. Start `hb_store_arlmdb`
on the root. The 278-chunk snapshot yielded 160 correct sampled reads,
including both ends. The single-chunk fixture yielded 42 and zero.
Both returned a proven miss for an absent key. With a local qualified
counter of one ahead of the ARLMDB store, the candidate file adapter
returned 1 and 43. This exercised real metadata, page traversal, range
reads and joining. It did not test mining, public chunk retrieval,
cold remote latency or availability. Nothing was published.
