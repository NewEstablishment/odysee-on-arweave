# Playback views

`views@1.0` counts views of any subject a caller names. A subject ID is
one to 64 case-sensitive base64url characters (`A-Z`, `a-z`, `0-9`, `_`
and `-`), so message IDs and hexadecimal IDs both fit. The device knows
nothing else about the subject.

The player sends a single bodyless
`POST /~views@1.0/view?id=<id>` at 30 seconds of active
playback. Pausing, buffering and seeking stop the playback timer. Replaying
can send another request. The device counts a viewer once per subject and
UTC day. Use the default HTTP codec for this request. An explicit JSON
body replaces the message and loses the transport user agent.

For totals use `POST /~views@1.0/view-count` with JSON
`{"ids":["<id>"]}` and up to 100 IDs. The JSON response contains
`counts` in input order. Each row has `id`, `baseline`,
`qualified` and their sum `total`. Every subject reads its baseline, which
is 0 when the snapshot has no row for it. The page sends legacy claim IDs
as lowercase 40-digit hex and native IDs unchanged.

## Live store

The default is the node's ordinary store. An optional `view-store` can
point at its own writable LMDB. An empty list disables new views. Reads
then return the snapshot alone and attempts to record a play return 503.
For example, a dedicated 2 TiB map can be configured with

```json
{
  "view-store": [{
    "store-module": "hb_store_lmdb",
    "ao-types": "atom=(\"store-module\")",
    "name": "/srv/odysee/live-views",
    "capacity": 2199023255552
  }]
}
```

Use the [measured growth by audience mix](view-counter-capacity.md#storage)
to choose the map size and provision physical disk for expected traffic.
Markers and summaries stay in the store indefinitely. Use one site per
store. Keep the node wallet and `view-site` (default `views@1.0`) stable.
Changing either mid-day can count a repeat twice. The salt is a keyed
hash of the device name and date using the node wallet. Protect the
wallet as usual.
The device hashes the resolved caller address from `priv/ip` and user
agent without storing either in the view keys. Set trusted proxies on the
node. Shared addresses and identical browser agents can merge people.
Changing the agent can manufacture a view. These counts are observational.

See the [counter design](../decisions/view-counter.md) for the store
layout, concurrency model and limits.

## Cutover

Freeze the old counters at the boundary where native counting starts. Use
a fresh live store if the node collected overlapping test traffic.
Export one headerless `claim_id,count` row per claim, with 40 hex digits
and a nonnegative decimal integer. Verify known nonzero totals at source.
The search index can contain zero placeholders for every claim.

From a compiled checkout run

```sh
scripts/build-view-counts.escript views.csv view-counts
```

The builder sorts in bounded runs, rejects duplicates and invalid rows, and
renames the staging directory after flushing. Use a new output directory.
Insert this store after writable local caches and before remote sources in
the node's `store` list. Use an absolute directory path on the serving host.

```json
{
  "store-module": "hb_store_lmdb",
  "ao-types": "atom=(\"store-module\")",
  "name": "/srv/odysee/view-counts",
  "access": ["read"],
  "read-only": true
}
```

The builder writes each count at `~views@1.0/baseline/<lowercase-claim-id>`.
Verify a known row with
`GET /~cache@1.0/read?read=~views@1.0/baseline/<lowercase-claim-id>`.
Check this before serving traffic because an omitted mount also looks empty.
The file is an operator snapshot. It carries no proof of the original counts.

For remote reads the artifact is the closed `data.mdb` alone. Once available
as the data of a mined Arweave transaction, use the following entry instead.
The node needs offset and chunk routes. No key conversion is needed.

```json
{
  "store-module": "hb_store_arlmdb",
  "ao-types": "atom=(\"store-module\")",
  "root": "<transaction-id>"
}
```
