# Search engine candidate

Branch `feat/search-engine` starts at `c6469f1`. Only the candidate
device, offline tooling, tests and documentation are in scope. No public
writes, production changes, kernel patches or frontend edits.

## Final result

The [candidate](docs/search-index.md) met the
[decision targets](decisions/search-engine.md) on stock HyperBEAM
v0.11.1. See [measurements](docs/search-index-results.md) for all
trials, load, guard mutations, VM shutdown faults and the prototype
comparison. The [harness](scripts/search/README.md) is reproducible
from a fresh local snapshot.

- Three raw 44M builds and three vector 44M builds passed. Median raw
  time including setup was 4,796.378 s and median file size 29.776 GB.
  The corpus is generated from the local distribution. Both full local
  snapshots were also checked separately.
- Rechecked all 21,978 benchmark pages against the exhaustive reference.
  Every 44M mixed-store HTTP test passed. Local ARLMDB matched LMDB
  on both small images. Forge passed 24 tests, final exit zero.
- Removed the stores, source copies, temporary keys and mutation builds.
  All workers stopped. No listeners remained on the test range or
  recorded dynamic HTTP ports. The stock build and small scratch logs,
  scripts, alternate index and verified Git bundle remain.
- The branch contains the candidate. This runner cannot create the
  original linked Git index lock. The linked index still matches
  c6469f1, so review the committed range against that base. The
  alternate index matches the committed tree and working files.

## Chronological build log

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

## Reproduction and end-to-end evidence

- Stock Forge 24 tests passed after rejecting linked scalar parameters.
  A JSON-configured node on port 19414 served the 100k ordered image and
  a signed live write in order. Include ao-types on store-module.
  Local ARLMDB matched all nine cases on this 156,221,440 byte image too.
- All 2,748 timed, warm-up and continuation pages in the three 10M
  vector trials agreed with the exhaustive oracle. Median size 12.907 GB,
  median build 486.333 s including source load. The initial writer was
  used at this stage. All 5,490 pages of the new 100k raw comparison
  agreed as well. The completed 10M and 100k stores were removed.
- For the raw comparison, real 100k had 13,231,701 postings and the
  generated sample had 14,845,201. A 100k shuffle of the complete real
  population had 14,805,734. Both shuffled and generated medians were
  114 word terms. Timings use 100 interleaved rounds per store.
- Scratch measure.sh builds one size, checks all answers including
  scores, samples three live pairs, tests mixed HTTP and removes that
  store. Continue with 1M, 10M and 44M and the prototype baseline.

## Branch and stress checks

- Shared Git plumbing advanced only refs/heads/feat/search-engine.
  The scratch index matches the committed tree. The sandbox still
  refuses the normal linked-worktree index.lock. Its old index matches
  c6469f1 exactly, so normal git status shows the inverse staged diff.
  Save via scratch save and advance.sh and verify the branch each time.
- All 34 distinct isolated mutations were caught. Scratch guards.md
  records the rule and failed tests. The reference covers IDs and
  scores for both first and continuation pages.
- The next stage interleaves three sizes from the exact analyzed vectors
  with the same ordered writer. Source reanalysis runs are reported
  separately. Scratch next.sh runs ten11 after the raw 1M trial.
  cycles.sh waits for the prototype to be checked and its stores removed
  before the first 44M image. Record a marker proto-clean only then.

## First full-size cycle

- The prototype completed all three signed 100k replays, 7,903,212
  postings each. Two sets of 300 query samples per predicate are in
  scratch. The second records load before and after. Fresh paired
  candidate and prototype live writes are in pair.log. Prototype stores
  were removed after verification.
- The exhaustive scorer finished all 44M rows. A separate deterministic
  differential test checked 530 pages over three real LMDB stores,
  57,912 rows, 54 predicate and sort combinations and variable page sizes.
- The first ordered 10M trial was 7,404,011,520 bytes in 737.989 seconds
  with 916 matching pages and successful mixed HTTP. The first ordered
  1M vector build took 69.070 seconds. The first 44M store is building.
- The build identity now covers author and committer metadata for every
  unpublished candidate commit. The original base and file trees stayed
  unchanged. The verified bundle and shared branch point to the same tip.

## First 44 million document result

The first sorted vector-input run completed in 2,569.097 seconds on
stock v0.11.1. It wrote 6,537,738,458 postings for 68,009,017 distinct
terms in a 29,930,504,192 byte closed file. The LMDB live tree was
29,492,314,112 bytes. All 916 first and continuation pages matched.
The common word, common pair, rare pair, natural disjoint and dense
disjoint p95 observations were 0.749, 36.818, 8.134, 110.847 and
50.118 ms. Newest in the selected channel and tag measured 0.657 and
0.607 ms. Three paired write trials averaged 142 µs of added work.
The mixed HTTP continuation test passed. That image was removed after
the checks. Two further interleaved cycles and raw input control
measurements follow. The scratch formatter report.py verifies all page
hashes again when generating the final tables.

## Three complete primary cycles

- Three independent 44M stores closed at 29.931, 29.898 and 29.736 GB.
  The measured median including vector source setup was 2,158.137 s.
  All fixed cases met the declared p95 goals and nine paired write
  samples averaged 140 µs added per write.
- The standalone Erlang checker and separate scratch script both found
  zero mismatches across 13,734 pages. All mixed HTTP continuations
  passed. The large stores are gone. See docs/search-index-results.md.
- The local indexes grew while benchmarking. A second stable GET snapshot
  at 23:08 EST captured 650,595 claims and nine other messages. All 652
  pages were analyzed in 120.393 s. Its complete comparison and the
  supplemental per-document raw analysis controls are running.

## Supplemental checks and raw producer

- The second 650,604-row real snapshot yielded 96,215,327 postings.
  It closed at 796,131,328 bytes and passed 916 reference pages and
  mixed HTTP. Its local input and stores were removed.
- Pivoting from a full window of retained Erlang pair lists to a packed
  binary per generated row during analysis because the same 16,384
  templates took 44.901 / 46.417 / 50.131 seconds with the original
  representation and 8.127 / 8.518 / 9.929 seconds with packed rows.
  The row is expanded before inversion. No result is reused and there
  is no change to the serving or builder format.
- Exact comparison passed on 49,152 synthetic rows covering the first
  window, population wrap and last window at 44M. A further 2,653 real
  records matched the original extracted vector maps.
- Raw runs continue separately. The original 10M control remains active
  to completion. The current producer runs carry names million31–33,
  ten31–33 and large4–6. Scratch repeat-raw-later.sh sequences larger
  runs after raw-loop.sh and million-raw.log have completed.

## Raw controls

- All three raw 1M images passed the reference (2,748 pages) and mixed
  HTTP. They used six workers alongside the first 10M control.
- The 10M control completed in 6,673.249 seconds with 916 matching pages
  and three verified HTTP requests. The VM exited with signal 11 after
  HTTP success. The same HTTP test on the same image passed again and
  exited cleanly. The store has been retired.
- The packed producer is building the 44M raw images with 12 workers.
  Interleave fresh 10M trials, validate every page and mixed HTTP before
  removing each store, then report the whole raw matrix separately.

## First full raw 44M check

The first build from raw text with per-occurrence Unicode analysis took
4,930.969 seconds including setup, 4,893.435 seconds excluding it. The
29,776,330,752-byte file had 68,009,017 terms and 6,537,738,458 postings.
All 916 page comparisons and the HTTP continuation passed. Sampled disk
usage across inputs, spills and output peaked at 34,153,443,328 bytes.
The common pair and natural disjoint p95 were 27.538 and 79.726 ms.
The first image has been removed. The remaining raw runs are sequenced
by repeat-raw-later.sh in scratch.
