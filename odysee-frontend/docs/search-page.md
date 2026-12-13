# Page search on the store index

## Plan

1. Map the [request inventory](../../docs/search-requests.md) to the
   [frozen contract](../../docs/search-index.md#page-request-contract).
   Both browser transports will POST the same bundled JSON request to
   `/~search-index@1.0/query`. Encode `where` once as a string so identifiers
   stay literal. Keep resolution of ordered immutable locators separate.
2. Keep each continuation with the results it extends. Bind it to the
   selection and the first request's clock. Follow missing intermediate
   cursors in order or decline a jump. Never infer exhaustion from the
   number of resolved records. A failed request must leave the constraints
   intact and show an error.
3. Send channel restrictions, exclusions, duration and time bounds before
   selection. Resolve the latest link's channel first. Use all words or a
   whole phrase for results, prefix for completions and any word for
   recommendations. Leave controls without a predicate to their callers.
4. Remove the old route, filter syntax and polling worker. Preserve the
   upload writer, exact reads, explicit ID shortcuts and source discovery.
   The launcher loads the compressed homepage plan unchanged. It contains
   zero objects with `source` equal to `search`, so L18 stays dormant.
5. Check exact request bodies against each row, pagination and failures.
   Run the frontend checks and exercise the built manifest in Chromium
   against the local candidate and held bundler. Compare pages with the
   local records and the node's ordered locators.

## Time bounds

Intersect inclusive ranges after converting strict comparisons to seconds.
Cap newest lists at the initial whole second so future-dated records cannot
lead the results. Scheduled lists need future records. Use oldest first
for upcoming schedules so an upper bound of now cannot erase them.
