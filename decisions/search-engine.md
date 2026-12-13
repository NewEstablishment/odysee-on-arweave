# A store-backed search device for 44 million documents

## Scope and targets set before implementation

Keep the deployed decision [below](#decision-meilisearch-backs-search10).
Build a separate Forge candidate `search-index@1.0` on unmodified
v0.11.1, with no frontend, kernel or production configuration changes.
It indexes public messages, discovers immutable locators, and leaves
verification and hydration to the caller. The actual product migration
also needs the verified upload projection described in
[native-upload-projection.md](native-upload-projection.md).

For 44 million documents drawn from the local distribution, target a
closed LMDB file under **50 GB decimal**, a build under **6 hours** on
this shared machine, and these in-process p95 limits for complete top 20
pages on local LMDB (including locator reads).

| Work | p95 target |
| --- | ---: |
| Very frequent word | 20 ms |
| Two frequent words, AND | 150 ms |
| Rare and frequent | 50 ms |
| Two frequent terms with no common document | 500 ms |
| Channel or tag by newest | 10 ms |
| Mean incremental live write cost | 2 ms |

Measure three builds and three interleaved sets of queries, medians,
tails, store calls, load, bytes and writes. Include all local records and
a same-size synthetic control. Distinguish corpus generation, analysis,
and writing. Check top results independently by exhaustive scoring.
An interrupted run or a page missing its completeness guarantee fails a
target. No projections count as runs.

## Survey pass

* [Lucene's codec](https://lucene.apache.org/core/10_4_0/backward-codecs/org/apache/lucene/backward_codecs/lucene103/Lucene103PostingsFormat.html)
  packs runs of 128, with two skip levels and competitive impact
  metadata. [Tantivy](https://github.com/quickwit-oss/tantivy/blob/main/CHANGELOG.md)
  also carries score bounds in skips and prunes conjunctive top-k.
  [PISA](https://pisa-engine.github.io/pisa/book/guide/algorithms.html)
  separates exhaustive intersection, MaxScore, WAND and block-max WAND.
  WAND moves a candidate pivot past uncompetitive documents. MaxScore
  can stop using some terms to generate candidates. We require every
  term, so align by document windows and sum safe per-term upper bounds
  over the window. Avoid sorting scorers per document.
* [Glass](https://xapian.org/docs/sourcedoc/html/glass__postlist_8cc_source.html)
  locates posting chunks in a table. [FTS5 §9.2](https://sqlite.org/fts5.html#fts5_data_structures)
  packs doclists and adds an index for long ones in immutable B-trees.
  Keep that separation of tiny lists from large lists. A seek per ID
  dominates here. Through stock `hb_store`, 10,000 warm 1 KiB LMDB keys
  per trial, the three mean times in microseconds were 1.63/2.06/1.63
  for read, 8.23/10.74/7.38 for miss, 8.34/47.44/7.03 for list(1),
  30.71/47.18/28.51 for list(64), 101/78.88/85.98 for list(256),
  and 2.49/4.35/1.71 per overwritten key in one batch including flush.
* [Elias–Fano and alternatives](https://pisa-engine.github.io/pisa/book/guide/compressing.html)
  would shrink monotone lists with sparse gaps. Rank/select, additional
  impact streams and bit-by-bit decode complicate a BEAM-only reader.
  Use the [Roaring](https://arxiv.org/abs/1402.6407) idea of arrays for
  sparse windows and bitmaps for dense ones, with smaller windows so
  the impact fits alongside the ordinal and the dense value fits a 16 KiB LMDB
  leaf. Erlang integers supply lane intersections without a device NIF.
* [BM25](https://xapian.org/docs/bm25.html) gives diminishing returns
  to repetitions, and Xapian floors effective length. Use coarse,
  capped integer impacts with a title boost, a minimum amount of
  context, and a fixed length pivot. This keeps live and frozen scores
  comparable. [Impact order](https://nlp.stanford.edu/IR-book/html/htmledition/impact-ordering-1.html)
  makes single-term leaders cheap but disrupts AND and date paging.
  [Static order](https://nlp.stanford.edu/IR-book/pdf/07system.pdf)
  by time descending, then locator ascending, serves lists directly and
  breaks score ties. Early termination must prove even the best unseen
  score cannot win. A fixed [postings budget](https://cs.uwaterloo.ca/~jimmylin/publications/Lin_Trotman_ICTIR2015.pdf)
  alone would give an approximate answer.

## Design

The offline producer supplies immutable locators in that total order,
with UTC seconds and public fields. Invert bounded windows of 16,384
rows, partition temporary runs by term, then concatenate runs for each
term, one partition at a time. Scratch files are disposable offline
sort runs. The serving format uses only normal `hb_store:write` batches
and `read`. Store document rows separately in small groups. Inline
short lists. For long lists store a directory and independently
addressable leaves, each containing one or more windows. Sparse entries
pack a 14-bit local ordinal and two bits of impact. Dense windows use
three bitmaps for membership and the two impact bits. Maxima include
the actual quantized impact. Presence-only terms implement channel,
tag, type and signer. No stemming, positions, OR, typo search or
application policy language in this candidate.

Keep the signed cache-write boundary and publish each tail vector after
its posting keys, with ordered bounded lists on the writable store.
Write handlers share no counters or mutable chunks. Query each configured
store explicitly, retain the best K in each, merge with one total order.
Return immutable IDs and a search-after cursor. Reject invalid input and
report exhaustion explicitly. A limit on returned results alone cannot
bound work. Expose no truncated page as a complete result.

A new frozen store is built in isolation, flushed, and published by a
completion record written last. The operator switches the configured
generation only after success. Rebuild interrupted output from scratch.
There is no index delete, transaction spanning stores or implicit
authority for a newer message to supersede an older one. Merge by
rebuilding from authoritative inputs at a cut, rotating the write tail,
and switching the read set. A crash between the source write and hook
requires replay. The generic hook is unsuitable for indexing private
traffic or selecting current upload versions on its own.

## Second pass before coding

This is a separate self-review under the runner restriction. No independent
reviewer participated. I re-read the store and hook implementations with
the following objections.

1. A batch is **not atomic**. `elmdb/native/elmdb_nif/src/lib.rs:1351-1384`
   upserts one key at a time and can change active buffers. Change live
   publication to posting keys first and a single document record last.
   Ignore orphan hits, read impact from that record, and replay immutable
   writes after an interruption. Rely on ordered visibility and commit
   order, with the durability boundary at flush (`hb_store_lmdb.erl:388`).
   Fail configured writes on store errors. Keep an absent store a no-op.
2. `hb_store_lmdb.erl:201` and `hb_store_arlmdb.erl:271` can walk an entire
   subtree on a miss or list. Keep directories, leaves and document
   records in distinct paths. Use only point reads on static segments.
   Refuse a missing manifest or referenced block. Require a fresh
   generation for each build to avoid stale postings after a retry.
3. An ID cursor loses ordering across stores. Bind search-after to
   normalized predicates, order, frozen generations, score, time and ID.
   Every local top K must apply that cut **before** truncating. Require
   disjoint immutable sources, deduplicate identical hits on merge, and
   allow newer live writes between pages. No snapshot isolation.
4. A maximum of K hits does not bound a disjoint pair. Bound store calls
   and decoded work, including the live tail. Return a clear budget error
   with no page when exactness cannot be established. Large unpruned
   live tails must be frozen periodically. Verify equal-score pruning
   against a scorer that never reads the index.
5. A million tokens, empty tokens, linked cycles, and a forged signer
   can bypass a distinct-word cap. Also cap total input, nodes, depth,
   local link reads and query size. Derive live signer only from the
   selected commitment. Do not fold case-sensitive IDs. Include public
   field names as requested, separately from value frequency so that
   schema keys cannot rescue a planted one-word message.
6. The first 100k real rows have 84,254 tags, while the full sample has
   800,067. Fitting vocabulary from the first 20k or repeating them
   would bias the scale test. Sample the whole snapshot and grow
   vocabulary, channels and tags separately. Include the first 100k
   for the direct prototype comparison and document sampling errors.

## Implementation evidence and refinements

The first 10M vector build reached 12.93 GB on disk with 7.15 GB of
live pages. Three 1M trials with ordered term traversal, 8,192-key
batches and an explicit flush per batch reduced the median closed file
from 1.596 GB to 1.146 GB. Use that writer. Record expected spill sizes
while appending and require them again before consuming a run. Keep a
hard partition limit to fail skewed jobs before an unbounded merge. The
reader format did not change.

The generator measures the full local sample then resamples its term
vectors and perturbs singleton spellings. It also supports a separate
mode that reanalyzes every raw source message before perturbation.
The vector build measures the actual sorted-input builder contract.
Report raw reanalysis timings separately because the production cost of
extracting terms depends on the source encoding and field mix. Check
both against an independent scan of the same analyzed rows. A physical
file cap prevents retaining three 44M images simultaneously. Alternate
the smaller and larger builds, interleave all nine queries in each
round, and retire each measured image before starting the next.

The [measurements](../docs/search-index-results.md) and
[device contract](../docs/search-index.md) cover the opt-in candidate. Consumer wiring, rotation, failure modes and
the limits on scaling to billions of IDs are documented there.

# Decision: Meilisearch backs `~search@1.0`

## Decision

Use the existing Meilisearch service as the full-text engine for the generic
`search@1.0` device. HyperBEAM remains responsible for selecting indexable
messages, extracting text, retaining immutable locators, and exposing the
device contract. Meilisearch owns tokenization, ranking, filtering, sorting,
and index storage.

## Rationale

The historical Odysee corpus is already imported into Meilisearch and the
browser previously depended on a direct Lighthouse/Meilisearch path. Routing
the same index through HyperBEAM removes that second browser data mode while
keeping the mature ranking and operational tooling needed for the corpus.
Using one index for imported legacy documents and native cache writes also
avoids split ranking and pagination.

An embedded SQLite FTS5 prototype was rejected for the current system. It
would introduce a second index, duplicate the large historical corpus, and
require the application to reconcile independently ranked result sets. The
device boundary remains generic enough for another backend later, but the
node configuration and operator documentation must describe the backend in
use rather than an aspirational alternative.

## Contracts

- The device returns ordered immutable locators; callers hydrate objects
  separately.
- Cache writes enqueue indexing asynchronously and succeed even if the search
  service is unavailable.
- Operators explicitly restrict indexable message kinds and skip domain
  identifiers; private/auth/social-control records are not public documents.
- The importer and native writer share the `odysee_claims` index and hashed
  `search_id` primary-key convention.
- Browser product calls go through the HyperBEAM integration boundary, not a
  direct Lighthouse or Meilisearch client.
- The frontend integration maps product search options to generic filter,
  sort, limit, and offset controls. The device validates and forwards them;
  React hydrates the returned immutable locators without post-filtering ranked
  pages.

## Consequences

Search availability now depends on the configured Meilisearch service, but
ordinary message writes do not. Rebuilds must use the importer's staging and
checkpoint flow. Backend ranking order is authoritative for a query; hydration
may remove invalid or unavailable objects but must not silently reorder hits.
