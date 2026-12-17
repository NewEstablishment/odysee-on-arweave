# Search

Use [`search-index@1.0/query`](search-index.md#page-request-contract) for
text, ranked lists and filtered discovery. Resolve each returned locator
separately, in order. Use `query@1.0` for exact structured discovery.

The [candidate launcher](../scripts/candidate.sh) needs a closed image
at `CANDIDATE_SEARCH_IMAGE`. Its writable tail and cache hook index new
committed records. One projection serves every message and no key is
configured. The [build guide](../scripts/search/README.md) covers
offline construction and verification. The [operator guide](search-index.md)
covers the projection, limits, recovery and replay.

See the [caller inventory](search-requests.md), [historical comparison](search-parity.md),
[44 million measurements](search-format4.md), [selection limits](search-scale.md)
and [HTTP checks](search-suggestions.md).
