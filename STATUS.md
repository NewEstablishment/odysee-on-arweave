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
