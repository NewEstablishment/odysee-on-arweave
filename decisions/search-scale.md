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
