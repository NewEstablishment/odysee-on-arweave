# Search

Use [`search-index@1.0/query`](search-index.md#page-request-contract) for
text, ranked lists and filtered discovery. Resolve each returned locator
separately, in order. Use `query@1.0` for exact structured discovery.

The [candidate launcher](../scripts/candidate.sh) needs a closed image
at `CANDIDATE_SEARCH_IMAGE`. Its writable tail and cache hook index new
committed records. The [build guide](../scripts/search/README.md) covers
offline construction and verification. The [operator guide](search-index.md)
covers admission, limits, recovery and replay.

The [historical caller inventory](search-requests.md) and
[comparison](search-parity.md) record the migration. For the current
image format see [scale measurements](search-scale.md).
