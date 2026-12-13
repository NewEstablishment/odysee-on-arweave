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
4. Remove the old route and filter syntax. Preserve exact reads,
   explicit ID shortcuts and source discovery.
   The launcher loads the compressed homepage plan unchanged. It contains
   zero objects with `source` equal to `search`, so remove the unused L18 branch.
5. Check exact request bodies against each row, pagination and failures.
   Run the frontend checks and exercise the built manifest in Chromium
   against the local candidate and held bundler. Compare pages with the
   local records and the node's ordered locators.

## Time bounds

Intersect inclusive ranges after converting strict comparisons to seconds.
Cap newest lists at the initial whole second so future-dated records cannot
lead the results. Scheduled lists need future records. Use oldest first
for upcoming schedules so an upper bound of now cannot erase them.

## Integration choices

- The candidate's cache hook owns indexing. Remove the obsolete projection
  library and check the verified records directly. Both wallet paths sign
  the same [upload fields](../../docs/search-index.md#what-the-page-writes).
  Derive `media` once from the root MIME type and `nsfw` from the effective
  tag snapshot on creation and each edit. Leave deletes unchanged.
- Preserve a header-only multipart list marked `ao-types: list=(".")`.
  Otherwise a verified clear loses its empty tag list during hydration,
  inherits the preceding mature tag and disappears from channel tiles.
- Budget 2,048 exact values and 128 KiB of UTF-8 for the encoded `where`.
  Ranges count toward bytes only. Reserve all mandatory filters first,
  including explicit exclusions. Reject overflow before discovery so
  Following can never silently omit channels.
- Only muted and blocked IDs on lists that hide their previews can use
  the remaining budget. The [ban selector](../extras/lbryinc/redux/selectors/ban.ts#L55)
  checks both sets. The [row](../ui/component/claimPreview/view.tsx#L351)
  and [tile](../ui/component/claimPreviewTile/view.tsx#L191) suppress matches.
  Keep every exclusion when showing
  hidden content, when consuming raw results for autoplay or Shorts,
  and for tags and claim IDs without an equivalent rendering check.
- The list key must distinguish explicit release constraints. Freeze the
  caller's generated minute, week and freshness cutoffs across renders.
  Store the cursor with the completed Redux page. A direct SDK jump can
  walk preceding index pages without hydrating their records.
- Keep the inventory's date ordering on listings. Amount ordering is
  selected by channel text search. A free-only flag maps to zero fee.
  A positive legacy fee range cannot be inferred from a missing fee, so
  preserve the documented L11 selection. Apply duration comparisons
  wherever supplied, including Shorts.
- Do not shorten user searches. Bound the generated related query at its
  source to the index's 16 words as well as its existing tag and character
  limits. This avoids issuing an invalid request or retrying it.
- A channel-only selection hides the file media controls. Ignore their
  saved defaults for this selection so it can actually return channels.
  Issue completion requests only while using the suggestions control.
- Use the existing test wallet helper for the native Following fixtures.
  This keeps the fixture creator separate from the viewer and sends its
  client wallet to the loopback candidate. Exercise the real index and
  replace only the deliberately unavailable locators in the response.
- Check each legacy tile against the exported outpoint and channel. A node
  can also discover records while warming the home page. For a locator
  outside the export, verify its outpoint and signing channel on the node.

## Validation

Build the [candidate image](../../scripts/search/README.md) and start the
candidate with its local stand-in bundler. Keep the corresponding export
in `$SEARCH_BENCH/real`. From the frontend directory run

```sh
pnpm run test:hyperbeam-search-options
pnpm run test:following-feed
pnpm exec vp test run ui/util/nativeUploadSearch.test.ts
manifest=$(cat "$CANDIDATE_ROOT/$HB_PORT/url")
CANDIDATE_OUTPUT="$SEARCH_BENCH/browser" node tests/e2e/candidate.mjs "$manifest"
CANDIDATE_OUTPUT="$SEARCH_BENCH/upload-search" node tests/e2e/candidate.mjs "$manifest" --upload-search
node tests/e2e/search-page.mjs "$manifest"
```

The upload check uses a signed-out viewer to compare the IDs and visible
tiles in default search and channel content after creation, adding
`mature`, clearing it and deleting the upload. It waits for the channel
list's minute cutoff before checking the root.

The final command compares rendered pages with a single longer query,
verifies the latest redirect against the first hit's commitment, and
intercepts 400, 422 and 503 in both text and list loads. It checks that
oversized filters produce a limit message without a request. Screenshots
and request bodies go to `$SEARCH_BENCH/search-page`.
