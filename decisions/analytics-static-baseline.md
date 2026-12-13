# Read historical views from a snapshot

The switchover needs one frozen count per legacy claim plus new qualified
plays. Live sourcing on first display would keep the old service, anonymous
tokens, a signer and a write on the read path.

Keep the existing batched file read. Join one ordered analytics response to
decimal counts at `~odysee-file@1.0/views/<lowercase claim id>`. Doing this
in React would add up to 100 HTTP reads per batch and duplicate the operation
for other consumers. Only 40 hex digits form a legacy key. Native message IDs
are case sensitive. A proven miss means zero. A failed read is an error.
Generic analytics should know nothing about the snapshot. Start counting
against the frozen export at the same cutoff to avoid gaps or overlap.

Use the pinned LMDB binding and main database. A local read-only mount and
the stock Arweave store can serve the same data file. No kernel changes,
uploads or legacy network requests are needed to test the layout.

## Survey and review

The survey found a second count client in optional search enrichment and
no independent baseline producer beyond the two migration scripts. Remove
the view request there too, preserving existing document values and the
independent subscriber lookup. The browser already sends one batch and
expects the original ID back. The adapter lowercases native IDs today,
which can silently hide qualified plays. Keep their exact spelling.

The site configuration opts into persistent browser IDs. Daily hashing is
the generic default and the playback identity always uses the peer and UA.
Keep the existing site setting and defer caller address selection to the
stock server for both paths. The tracker sends page heartbeats every 15
seconds and playback heartbeats every 10 seconds. Measure both.

## Second pass against the running nodes

I repeated the design review separately after testing both builds. Three
observations changed the implementation or its operating instructions.

- Base called the loopback count provider and then failed with
  `missing_node_wallet`. Even a native-only lookup returned zero for a
  mixed-case ID with a qualified play. Keep the join unsigned and cover the
  exact native spelling, a stale imported field, a missing row and an
  invalid value with real LMDB tests.
- Stock HTTP encoded list-valued cache headers as multipart responses.
  Chromium could neither execute the tracker nor parse a JSON count this
  way. Using binary cache headers restored JavaScript and JSON responses
  without changing the page.
- Both count fields were zero on every usable search document. A direct
  cache read cannot distinguish a missing mount from an absent ID. Require
  operators to check known nonzero rows and keep the mount opt-in so a
  fresh installation does not require an external snapshot.

The benchmark rules out fixing scale with one more lock. The site-wide
salt locks delay unrelated viewers, but the daily JSON is updated outside
those locks. Serializing that update would protect increments at the cost
of serializing an increasingly expensive rewrite. Keep the tracker for
beta, treat daily reports as approximate, and separate the high-cardinality
dimensions before using it on a large site. See the
[capacity measurements](../docs/analytics-capacity.md).
