# Search engine candidate

Branch `feat/search-engine` starts at `c6469f1`. Only the candidate
device, offline tooling, tests and documentation are in scope. No public
writes, production changes, kernel patches or frontend edits.

- Baseline Forge tests passed 14/14 on stock acb90b14, port 19400.
- Both local GET snapshots completed with unchanged update timestamps.
  There are 649,646 claim records and seven other messages.
- Store microbenchmarks and survey are in decisions/search-engine.md.
- Three fresh 100k prototype runs are in progress on port 19402.
- Next come the design review, build, independent checks, scale runs,
  HTTP and local ARLMDB evidence, then disk and listener cleanup.

## First build

- The second-pass review changed publication, cursor and work-bound rules.
- Real analysis finished on all 651 pages in 121.804 seconds. The offline
  builder packed 96,203,484 postings from 649,653 documents. The closed
  file was 1,100,922,880 bytes. Search correctness is still to be checked.
- Git object writes succeeded, but the original worktree's index.lock,
  COMMIT_EDITMSG and HEAD.lock all rejected writes. The commits and a
  verified incremental bundle are in the allowed agent-search-engine
  scratch folder. The checkout holds the same files.

## Packaged reader

- Port 19400, stock v0.11.1, Forge reports 22 tests passed. HTTP on a
  port-zero test node merged frozen and signed live IDs. Coverage includes
  score ties, Unicode, live publication, exact filters, budgets, 16
  concurrent signed writers, two frozen segments and window boundaries.
- All three real 100k, synthetic 100k and 1M builds are closed. Larger
  builds, the independent exhaustive reference and the prototype
  comparison are in flight. Timed queries must match IDs and scores.
- Scratch has scripts build.sh, bench.sh, ref.sh, proto.sh and test.sh.
  The input and stores live only in search-bench/engine. The scratch
  save script commits and updates the bundle with no other worktree.

## Scale and interoperability

- The independent scan agreed on 9,154 first and second pages so far
  (IDs and scores, 100k real and generated, 649,653 real and 1M).
- Stock hb_store_arlmdb matched local LMDB on nine queries against a
  closed 170,557,440 byte real 100k file. Its chunks were local and the
  transaction offset was served only on loopback port 19409.
- The first 10M store closed at 12,926,074,880 bytes, 7,151,665,152
  live, with 1,485,774,411 postings. Two repeat builds and the larger
  exhaustive scorer are underway. Compare ordered batches for disk use.
- The 100k generator reanalyzed from source text produced the same
  14,845,201 postings, 821,079 terms and first-page answers as the
  vector generator. The prototype hit two literal values with ao URI
  prefixes. Its comparison rerun prefixes a space before these literals.
- Repeated git add still fails on the linked checkout index.lock.

## Publication and input checks

- Three ordered 1M trials cut the median closed file from 1,595,981,824
  to 1,146,175,488 bytes. Adopt ordered 8192-key batches with flush.
  Each of 256 temporary partitions now has a 256 MiB cap and a checked
  length. A truncated run leaves the store marked building.
- Stock Forge reports 23 tests passed. The analyzer compiled its separator
  pattern once per split and capped normalized filters. Rechecking every
  real row found identical vectors on all 649,653.
- 21 scratch mutations each caused test failures. Additional mutations
  target the new rules. A real 100k bulk image served a three-ID page,
  then a new signed live write displaced the third ID. The HTTP cursor
  returned that exact displaced ID first. All three requests returned 200.
- Continue the ordered builds from raw source, exhaustively compare the
  fixed query set and report both stage and total times. Remove inspected
  stores between large trials so even the temporary runs fit the disk cap.
