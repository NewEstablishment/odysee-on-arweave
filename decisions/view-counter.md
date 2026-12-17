# Count distinct playback viewers in the store

The page needs a historical total plus qualified plays. A browser can
report a play once at 30 seconds. The server can deduplicate it by the
site, resolved caller, user agent, subject and UTC day. Treat the result
as observational. No session, dashboard or event storage is needed.

Keep the two operations on `views@1.0`. One batch of up to 100 IDs adds
each subject's frozen baseline. This avoids an extra request per historical
subject. The device knows nothing about what a subject ID names. Use the
scheduler cache convention for a dedicated store option falling back to
the standard store. Derive daily salts deterministically from node key
material so the first two requests cannot initialize different salts.

The write must be a blind insert at a deterministic path. Counting by
listing a whole day is simple, but a million views on one subject today
could make every page expensive. Freezing yesterday by clock alone also
risks excluding an in-flight write. Measure direct listing and smaller
hash buckets. A candidate optimization is to stamp a bucket after inserting
a marker and publish the absolute list length with its observed stamp.
A mismatching stamp forces a recount. No reader increments a shared total.

## Bucket experiment

One million markers on one day took 346 ms to list at the median of
three trials. One dirty partition cost 3.63 ms at 64 partitions,
1.89 ms at 256 and 0.47 ms at 1,024. Reading 11 pairs of partition
directories cost 1.83, 8.11 and 17.69 ms respectively. Use the first
hash byte for 256 partitions and roll those up by day. This bounds the
cost of recounting after another play today without making a reader
visit all partitions of every historical day.

Write the marker, then fresh opaque stamps for the partition and day,
in that order. These two extra blind writes let a late request invalidate
even a published day, and keep repeated reads cheap on a busy current day.
Never derive a new value from a previous total. A slow reader may publish
an obsolete result, but a later reader will reject its old stamp. A fresh
stamp even for repeats prevents an A, B, A sequence reviving an old count.

## Wire checks

The initial JSON play POST merged two HTTP clients with different user
agents. In the stock HTTP server a JSON body is the message. The raw user
agent does not survive decoding. Moving the ID to the query string and
using an empty POST restored the transport field. With the same peer and
agents A, B, B the successive totals were 1, 2, 2. A JSON batch is still
appropriate for reads. The HTTP key `view-count` maps to the Erlang export
`view_count/3`. Exercise that mapping via `hb_device` in the tests.

## Layout and limits

Use `view-store` as the live store, falling back to `store` with an empty
list as the final default. Keep the baseline lookup at
`~views@1.0/baseline/<id>` in `store`. The
[operator guide](../docs/views.md) covers the cutover and the disabled
case. All live paths below are relative to `~views@1.0/view/<id>`.

| Path | Value |
| --- | --- |
| `<day>/<partition>/<viewer>` | Empty binary at the deterministic marker key |
| `<day>/stamp/<partition>` | Random 16-byte version |
| `stamp/<day>` | Same version as the preceding partition publication |
| `<day>/count/<partition>` | Version observed before listing, then a 64-bit unsigned count |
| `count/<day>` | Version observed before summing, then a 64-bit unsigned count |

The day is the node's Unix time in seconds divided by 86,400, rounded
down. The salt is HMAC-SHA256 of `~views@1.0/view/<day>` keyed by
the deterministic Erlang encoding of the node wallet. The device gets the
node key via `hb_http_server:with_node_committer/1`. No salt creation race
or salt record is needed. The viewer is the base64url encoding of
SHA-256 of the raw salt, site key, stock private peer address and user
agent joined by vertical bars. The partition is the first hash byte in
decimal. Time buckets finer than a day would need a second deduplication
step for a repeat crossing the smaller boundary.

Each accepted request performs three ordered writes without a store read.
A marker exists before its partition version is published, and both exist
before the day version is published. A request finishes only after the
third write. If multiple writers overlap, the last version for a bucket
covers every marker already inserted there. A reader uses the version
**before** listing so an older result cannot masquerade as a newer one.
It can observe concurrent arrivals, and different subjects need not
represent one snapshot. Once writers finish, even a stale reader that
overwrites a newer projection can only force a recount. A warm read costs
two directory reads per populated file, linear in days of activity. An
empty file needs one live read. A dirty day adds two reads and a list
per changed partition. This assumes LMDB's visibility of previous writes.

The three writes provide no crash transaction. Interruption before the
last write can leave an unacknowledged marker hidden until another
publication in that partition or a retry. Store flush and durability are
those of the configured backend. The design assumes one node and stable
key material. It cannot detect fabricated plays or expire viewer markers.

## Separate review pass

- Tested the raw HTTP path and checked the stored marker independently
  against the expected peer and user agent. The auth proxy would re-encode
  the play as JSON and lose the query. Removed the public routes from the
  proxy and its auth diagnostics. Removed the separate player start event
  and kept frame-rate detection independent of counting.
- Compared one publication per directory to one large pending write map
  for the entire request. For 10,000 singleton files the three full
  first-read passes took 10,825 / 5,517 / 4,230 ms by directory and
  7,820 / 2,517 / 1,451 ms by request. For 1,000 files with 100 views
  each they took 11,299 / 5,706 / 1,041 and 7,421 / 8,891 / 6,089 ms.
  Both used batches of 100 through the device with separate LMDBs.
  The larger map helped the sparse median and hurt the denser one.
  Keep directory writes to bound retained summaries when many large
  histories are read together.
- Tested adjacent days with overlapping arrivals in addition to forcing
  an older read to publish last. This added explicit regression coverage
  for the two races that a clock-only freeze would miss.
