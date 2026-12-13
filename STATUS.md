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
