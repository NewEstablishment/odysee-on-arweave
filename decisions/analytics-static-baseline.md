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
