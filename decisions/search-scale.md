# Verify the configured search index at 44 million rows

## Starting point and acceptance

Start at `763555b`. The separate limit change is `b01f606`. Keep the
[request contract](../docs/search-index.md#page-request-contract)
byte-identical after that change. Recheck the [original targets](search-engine.md#scope-and-targets-set-before-implementation)
on the configured index, with the exact flags, ranges, phrase and prefix
support, deletions and real write policy enabled. A query that exhausts a
budget does not count as a completed page.

Use the same permutation, empirical time quantiles and growth fit as the
first campaign. Calibrate on admitted legacy rows. Keep aliases consistent
in phrase positions and give each generated document its own exact ID
filter. Measure both reanalysis of text and expansion of analyzed vectors.
Test common content words selected from measured frequencies because the
old fixture's importer keys are intentionally absent. Retain the disjoint
quartiles. Add large Following selections, exclusions and page text modes.
Compare complete ordered sample walks to a separate exhaustive scorer.

## Space and correctness

The baseline file is 1,967,669,248 bytes for 649,090 rows. Copying the
locator into a separate key with all the normalized words per document
can exhaust the disk allowance on its own. Measure an unchanged pilot.
If necessary, compact these columns in the builder before scaling.
The target is the complete serving image, including any dictionary and
membership data. Count all scratch runs toward the 45 GB disk cap.

* A phrase test follows the exact intersection of its terms. A compact
  token code only has to be injective **within that row**. Verify this
  for every word including those beyond the scoring cap. Keep value
  separators distinct. Fall back to literal words on unresolvable
  collisions. An unchecked fingerprint could return false hits.
* Use ordinal blocks for the sequence. If a hash routes membership
  probes to a small group of ordinals, compare the full stored locator
  before suppressing a duplicate. A digest alone cannot establish
  membership. Fail closed on unreadable data. Keep hook reads local.
* Avoid storing a second copy of each word just to support prefix
  enumeration. The ordered spelling can be the posting root itself.
  Preserve the public query, ranking, cursor, budgets and live revision
  rules. Mark a changed frozen layout explicitly and require a rebuild.
* Prefer an ordinary closed LMDB to a separate compressed store or
  process. Use disposable runs during offline inversion. Never skip
  fields or shrink the population to fit the disk cap.

## Removal and scope

The serving surface is a signed write hook and a query returning ordered
locators. Remove the old device, worker, import and replay writers and
current instructions for them in the four allowed directories. The root
configuration and deployment scripts are outside this round. Construct
the candidate's cache-write pipeline explicitly. Retain only local,
read-only corpus acquisition and historical comparison evidence.
No browser, kernel or deployment edits. The full device baseline is 520
tests before retirement of the two obsolete modules.

## Pilot and selected layout

On 100,000 generated rows the unmodified writer used 359,890,944 file
bytes and 138,657,792 bytes of live pages in the sequence subtree.
First tried retaining the shortest distinguishing hash prefix per word
within each row. On a million rows this used 241.6 MB of sequence data
before page overhead. Pivoting from fixed hash prefixes to per-bucket
placement because that reduced the same column to 158.8 MB. The encoder
groups a row's distinct tokens by hash, largest group first. One seed
per group selects distinct codes avoiding occupied positions. Reserve
zero for boundaries. Up to 256 attempts, then store literal text.
All phrase tokens must also occur in the document's exact postings.

Use the word root itself for dictionary scans. Pack lowercase hex field
values only on exact round trip, in a disjoint namespace. Keep the full
locator once in the row column. The exact membership directory keeps
a 32-bit routing hash and ordinal, with the high 17 bits in the key.
A candidate costs a locator read to establish equality. A bucket above
1,024 entries aborts a build. Refuse to admit on an unreadable bucket
or more than eight matching routing hashes. The generic marker stays 1.
Configured images use marker 3. A reader presented with marker 2 returns
503. Rebuild before switching. The ordinary OTP zstd module compresses
temporary files only. Check both byte totals against the inversion run.
The serving device needs no scratch files or compression library.

## Review before rebuilding

The review found that reverse scans still visited bits within a lane in
forward order. The early stop depends on monotone time, including at lane
boundaries. Traverse high bits first in reverse, then finish the complete
timestamp tie. Check every page size against an in-test sort and add a
second independent comparison spanning two windows per image and a tail.

A cursor now identifies the parsed request and the immutable generations.
Dictionary growth can change a live prefix group between pages. It must
not invalidate the request. This preserves keyset paging without promising
a snapshot of concurrent writes. Reject misplaced range and group keys
before any store lookup. Normalize numeric comparison fields only where
declared, since folding decimal-looking identifiers would merge records.

Use `~search-index@1.0/` once per stored key. Rebuild and replay instead
of probing both namespaces. A second lookup would charge every miss and
could return another application's data. Compare closed files and live
trees on identical input before changing any tokenization. Reject conflicting
aliases on import because the export cannot establish which value is right.

The page migration owns browser calls on a separate branch. Remove the
old device, backend, writer programs and worker configuration in this tree.
The launcher owns its cache hooks and complete search policy. It must
produce a clean runtime configuration even when the root template still
describes the earlier route. Use the operator's read-only export only for
offline construction. Read the same snapshot for independent comparisons
so an external index change cannot move the reference mid-walk.

## Final image and standalone configuration

The [suggestion change](search-suggestions.md) supersedes marker 3
with marker 4 for the configured image. Measure summary bytes and
the final dictionary pass inside the timed build. Keep the original
generic targets, report file and active tree separately, and compare the
same six full-size builds, half from vectors and half with tokenization.
Count refusals separately from exact answers. A rejected request is not a
successful example of fast retrieval.

The checked-in configuration now owns both hooks, policy and writable
store so that a direct start has the same admission and revision rules.
The launcher supplies a frozen store and checks readiness. The snapshot
importer reads the policy from the same file.
