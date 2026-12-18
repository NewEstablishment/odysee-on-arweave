# Legacy account migration

Branch `feat/legacy-migration` from `feat/self-custody`. A legacy Odysee
user (`auth_token` cookie) or beta Gateway Wallet user moves into a wallet
they hold without signing out, keeping the channel key; recovery kit and
welcome-email template so the wallet server can be turned off. See the
[decision](decisions/legacy-migration.md) and `odysee-frontend/AGENTS.md`
("Legacy account migration").

- Done: wallet module, guard exception, type-3 binding, prompt, kit,
  email template and script, stand-in, test node, browser run (4 of 4).
- Unverified: `sync/get` with the dummy hash against the production
  service; writes signed by the channel key (needs the type-3 signer from
  `feat/self-custody`); the embedded web wallet (`setEmbeddedKeyImporter`
  is unwired here).
- All test services stopped; fixture and node data removed.

# Reusable search device

Round 3 on `feat/search-wiring` is complete. [Node policy](scripts/search/odysee.json)
selects the native fields and revision rules. The existing store device
projects verified legacy claims. See the [decision](decisions/search-wiring.md#make-the-device-reusable-round-3)
and [evidence](docs/search-parity.md#configured-hook). The query contract
is unchanged from `9748f08`. The separate page migration needs to
[sign two fields](docs/search-index.md#what-the-page-writes). Start with
a fresh tail or replay roots and edits under this rule.

* Stock v0.11.1, 520 tests, 45 packaged search tests and seven verified
  archives. All 44 ordered comparisons and 24 complete walks passed.
  The 96 missing-reference writes produced 96 hits and no outbound calls.
* The browser and kernel were unchanged. All test services have stopped.
  Benchmark images, source exports, test keys and tails were removed.
  The linked index remains at `9748f08`. The branch was advanced by
  checked commits from a separate index.

# Store search wiring

Branch `feat/search-wiring` is based on `9eaf4fa`. Leave the browser and
kernel unchanged. The [inventory](docs/search-requests.md) records all
call sites. The [decision](decisions/search-wiring.md) covers the contract,
admission, visibility, live ranking, launcher and real parity checks.

- The [request contract](docs/search-index.md) and [comparison](docs/search-parity.md)
  are complete. The browser remains on the old route for the next round.
  The launcher needs a newly built image. No endpoint is left running.
- Local snapshot of 651,306 records, 649,090 distinct legacy outpoints.
  All 44 ordered comparisons and 24 complete cursor walks passed. The
  new tail took 41 store calls at 75,000 rows. The original refused at
  41,987. The benchmark directory is empty apart from its original
  zero-byte marker.
- Stock v0.11.1, 36 search tests, 500 in the full run, seven archives.
  The published page was not exercised. Only the local manifest check
  and the device's HTTP contract were in scope.
- Git cannot create the linked index lock. The shared branch is advanced
  with compare-and-swap from verified scratch commits and a separate index.

# Homepage under a name

The [hour request](decisions/homepage-compute.md#serving-a-manifest-under-a-name)
uses stock message and Lua devices on all hosts. Grouping the script lookup
also fixed a 500 reproduced with Chromium's `cache-control: no-cache`.
The signed inputs and receipt verification are unchanged.

On stock v0.11.1 the manifest URL, named root and a separate static origin
with `?hb-node=` showed the 12 Gaming links in signed order. Changing one
body byte, changing the signature or exchanging receipts between hours
left zero rows. Three cold selections ran once each across all requests
(English 499205 and 499206, Italian 499206). The last used the final path
cold with concurrent callers on both hosts. It took 64 s and returned
99,748 bytes. Three warm requests took 18 to 31 ms.

The unchanged candidate check passed 11/12 on each host. Only step 01
failed on external thumbnail hosts. Homepage tests passed 12/12 and
static manifest tests 21/21. Typecheck and lint passed with six existing
lint warnings. The local services are stopped. The lead owns the commit.

# Forward metadata through the configured bundler

[Stock routes and failure policy](decisions/stock-writes.md#where-a-write-goes)
replace local bundling. The four signers passed on both hosts. All 56 records
verified after restart. The separate held stock node received 48 identical
metadata items and none of the eight videos in that run. Two retained Gateway
sessions signed new profile revisions after restart.

The final browser run passed 9/12 plain and 8/12 named. Both failed load,
homepage and search. The named legacy range returned 502 and the same step
passed on repeat. All local test services have stopped. The lead owns staging
and committing.

# Candidate integration with 33829b4

The nine conflicts are resolved in the working files. The lead owns
staging and committing. Default stores serve all four signers on stock
v0.11.1. Browser wallets queue signed video and records through the local
bundler. Both Gateway sessions survived restart and signed new revisions.

[Stock write results](decisions/stock-writes.md#default-stores-on-the-merged-candidate)
record the store probes, IDs and verification. Both hosts passed 9/12.
Load, homepage and search failed. Legacy commitment handling stays with
`fix/legacy-exact-id`. Both hosts passed all signer and cookie checks.
The local test services have stopped.

# Wallet signers

Work on `feat/wallet-signers`, starting at `9fe4b3d`. Stock v0.11.1 only.
Use private loopback clients, ports 19300–19319, disposable wallets generated
during the run, and a non-dispatching local queue. No public writes or pushes.

- [x] Survey native and payment paths, wallet APIs and connector origins.
- [x] Base check (six warnings), TypeScript and static-manifest (15 passed).
- [x] Stock HTTP and ANS-104 probes including signers, query and exact bytes.
- [x] Capture the base Gateway browser behavior. Record design and review.
- [x] Implement signer selection, account ownership and all specified writes.
- [x] Run Chromium against the stock node with both identities, compare
      builds, verify stored comments and uploads and document manual checks.
- [x] Remove temporary identities and stop all private listeners.

The first wire probes used a clean v0.11.1 build. Its source directory
disappeared during testing.
Pivoting from the shared build to a private build because that path vanished.
Compiled the release sources from the tag in scratch with the stock
preloaded device store copied at launch. The scratch folder is
`agent-wallets/candidate`.

The [inventory](docs/wallet-inventory.md), [design and review](decisions/wallet-signers.md)
and [validation record](docs/wallet-validation.md) cover the candidate.
All four Chromium paths passed. Real wallets still need a manual check.
Gateway remains local. Two older cookie tests need application functionality
unavailable in the private stock setup. All test servers are stopped, the
sink received zero requests, and the disposable stores and keys were deleted.
The ignored candidate build remains under `odysee-frontend/web/dist/public`.

## Stock write merge with 37b91b2

The eleven conflicts are resolved in the working files. The lead owns
staging and committing this merge. The page uses one selected signer,
a client-held Gateway Wallet and cache device reads on both origins.
[Stock write evidence](decisions/stock-writes.md#selected-wallet-transport)
records the requests, signed IDs, signer checks and restart. The launcher
checks scored 9/12 on each host. Only the existing load, search and view
checks failed. The Gateway ANS-104 experiment changed one disposable
node's default codec. The application still uses HTTPSig for Gateway.

# Homepage computation on stock v0.11.1

Tested on feat/homepage-compute against 9abe9a5. The [decision and review](decisions/homepage-compute.md)
explain the two input IDs, signature verification, storage and failure handling.
[DEPLOY.md](odysee-frontend/DEPLOY.md) covers local publication and the separate
operator action for Arweave. No public publication was performed.

## Chromium evidence

The private base node used its old HTTP options with automatic homepage work
disabled to bound legacy reads. The branch used the new HTTP options. Search
went through a read-only proxy. The three node ports were 19420–19422, the
test port was 19438 and the proxies used 19429 and 19439. All were stopped.

The final local build requested the two paths below once each per navigation.
No name lookup or structured homepage query appeared. Six of the 17 category
selections changed between the two hours. The rendered Artists and Comedy
links each matched all 12 signed IDs in order.

```text
/(R3tAudfXGVOR7Q_6ZKXU3msfj6g2mftYnSm-MFNhidk~lua@5.3a/homepage&language=en&hour+integer=499201)
/(R3tAudfXGVOR7Q_6ZKXU3msfj6g2mftYnSm-MFNhidk~lua@5.3a/homepage&language=en&hour+integer=499200)
```

| State | Observed from navigation |
| --- | --- |
| Neither stored | Loading text and spinner at 4.50 s. Previous rows at 134.91 s. Current selection at 136.58 s. |
| Previous stored | Restored the genuine previous entry into a fresh lookup store. Confirmed previous hit and current miss. Rows at 1.54 s, current selection at 106.80 s. One compute write. |
| Both stored | Three independent loads showed the current selection in 2.25, 1.65 and 1.33 s. No regression to the older hour. |

Ten cold executions total. The first publication exercised a previous fill,
a shared transport failure, the healthy retry, two hours on an empty node
and a shared missing-channel result. After aligning ANS-104 data fields,
one operator-signed run missed a featured channel and correctly refused
storage. The final local build computed both hours from empty and repeated
the mixed case. Both bodies matched the empty-node run byte for byte.

In separate ten-browser runs a featured lookup returning 404 gave ten
incomplete, non-storable responses. A 503 escaped stock Lua encoding as
HTTP 500. Every page kept the previous complete rows. The next healthy
request after the 500 computed successfully.

## Freshness and checks

| Probe | Base and branch |
| --- | --- |
| POST `/~odysee-preference@1.0/owner` | Alternating absent and present cookies returned 401, 200, 401, 200. |
| POST `//id?committers=all&%21` and `/~query@1.0/only` | Identical comment and upload queries went from no match to the new ID. Full file readback and Chromium SVG rendering passed. |
| POST `/~analytics@1.0/count` | Same subject changed from 0 to 1 after 30 active seconds of engagement. |
| POST `/~search@1.0/query` | Arweave, TechHut, Arweave returned A, B, A. The shared index was never written. |
| Browser | Created a disposable cookie identity, searched, played the same video, commented and followed a native test channel. Comment and follow survived reload. |

Of 1,482 same-origin requests in the branch lifecycle, none requested storage.
Only the eight hourly replies across four navigations granted it. The two
unique hour keys were present in the attested store. The other eleven
sampled computation keys were absent. Explicit `cache-control=store` on
`/(<ID>~lua@5.3a/id&committers=none&cache-control=store)` gave zero writes
on base and one on branch. The no-store form had no entry. No page opt-out
was needed. Signed writes and verified source warming remain separate.

The device test passed 2/2 on base and 1/1 on branch after deleting the old
module. Both TypeScript runs passed and both checks found six warnings and
zero errors. Static manifest tests passed 15/15 and 16/16. Homepage tests
passed 8/8 and 11/11. The branch rejected either missing input and an injected
node URL. Both cookie suites passed comments, subscriptions and reactions.

Both versions returned 502 missing_node_wallet for historical view counts and showed
settings sync and JSON parsing errors. No live search indexing or permanent
publication was tested. The private run's logs and screenshots are in the
agent-homepage-build scratch directory.

## Candidate merge review

The merge from `21364b4` is for the lead to stage. The plan and program use
the publisher's ordinary signer lookup, byte comparison, pacing and retry
path. A script with identical bytes can still name a different plan or pool
size, so reuse also requires matching execution tags. A single worker keeps
the plan ahead of the program. The static check enforces both build IDs and
the serving-origin rules.

A second pass found two more integration points. Vite had duplicate node
defines, and the beta UI and check stages still expected a precomputed page.
Both launchers now use the same local publication step. The beta check asks
for the current hour, checks the plan and rejects an incomplete answer.
Its positive and wrong-plan cases ran locally. The beta deployment itself
and permanent publication were not run.

### Cold reads

Call and return traces of `hb_store_odysee:read/3` and
`lib_odysee_client:call/3` on stock v0.11.1 isolated each computation by
process. At hour 499201, 519 store reads led to 774 sequential legacy RPCs.
746 transaction reads took 84.52 s, 23 searches took 17.16 s and five
resolves took 0.60 s. The slowest individual RPC took 2.96 s during the
TechHut lookup. The other 33.45 s includes store work, verification, Lua and
response processing. In another run three five-second search timeouts cost
15.02 s.

Stock Lua's `ao.resolve` executes a sequence through `hb_ao:resolve_many`.
A smaller pool would change the selection. The program now shares the
verified ID for an identical outpoint and kind across categories and
featured items within one evaluation. It still checks the source item and
reads the exact immutable ID. It retains no failed reads or cross-hour state.
The store itself may fetch a channel transaction twice while trying stream
and channel evidence in order. That separate issue is outside the Lua change.

Against the same plan ID and hour, the revised program made 433 store reads
and 637 RPCs, including 609 transaction reads. The 456,240-byte JSON bodies
compared equal. Node time fell from 135.73 s to 82.72 s in that pair.
Network time varied substantially. The 86 duplicate outpoint reads in the
original trace accounted for 15.45 s, so attributing the entire difference
to the code would overstate the saving.

The second pair used a fresh node and its own plan ID, again held fixed for
both programs. At 499201 the same JSON took 88.73 s and 772 RPCs before,
77.25 s and 638 RPCs after. The original spent 10.71 s rereading the same
86 outpoints. At 499200 the bodies also matched across the two launches.
The two hours run concurrently when both are absent.

### Candidate evidence

Seven cold hour computations in this round, three original and four
revised. The launcher ran on 19420 with a read-only Meilisearch proxy on
19439. The publisher tests used 19438. The kernel was stock.
The first load used the empty store. The mixed run pointed just the
computation index at a fresh directory with the real previous-hour entry.
The shell confirmed hit/miss before the load and restored the original
index before the twelve-step check.

| Chromium on the revised build | Observed from navigation |
| --- | --- |
| Neither hour stored | Loading at 2.07 s, previous tiles at 104.72 s, current selection at 110.01 s |
| Both stored, three loads | Both replies in 21–102 ms from request, current tiles at 2.05, 2.61 and 2.33 s |
| Only previous stored | Previous tiles at 1.57 s, current selection at 78.29 s. All 12 Gaming links matched each response in order and seven positions changed. |

Every load issued two parenthesised GETs, one for each typed hour.
Publisher 16/16, static manifest 21/21 including the publisher, homepage
11/11. Routing, legacy boundary and thumbnail checks passed. TypeScript
passed and check found zero errors and six livestream warnings. The build
rejected missing IDs. The static check rejected wrong pins, an injected
loopback or configured URL and a nonempty node meta field.

The unmodified candidate check passed eight of twelve steps. Homepage,
signup, profile, upload, native playback, comment/reaction, follow and
sign-out passed. The native clip played from a full 200 response. Load
saw external English strings and images. Keyword search worked, but the
read-only proxy refused the upload index write with 405. Legacy playback
showed no progress for 45 seconds. Views timed out before and after reload
despite 32.25 seconds watched. The analytics script and count both returned
multipart bodies, byte-identical when replayed with the old HTTP options.
The node, worker and proxy were stopped. The report, screenshots, network
logs and call traces are under `agent-homepage-build/round2` in scratch.
