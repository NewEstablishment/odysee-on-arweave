# Count distinct playback viewers in the store

The page needs a historical total plus qualified plays. A browser can
report a play once at 30 seconds. The server can deduplicate it by the
site, resolved caller, user agent, subject and UTC day. Treat the result
as observational. No session, dashboard or event storage is needed.

Keep the two operations on `odysee-file@1.0`. One batch of up to 100 IDs
can add the frozen snapshot where applicable. This keeps legacy ID rules
together and avoids an extra request per historical claim. Use the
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
