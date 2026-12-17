# Building and checking a search-index image

Run from the repository root with OTP 28.5 and the unmodified v0.11.1
dependency. These are offline tools. A serving node only needs the Forge
archive and its stores. The examples start a local node with a fresh
signing identity and publish nothing.

Every row of the operator's Chainquery export becomes the LBRY
transaction message that holds the claim (`search_legacy:message/1`),
with the claim under `outputs/<nout>`. The image and the cache-write hook
project messages with the same function, `dev_search_index_text:project/2`,
so no key is named here either. The document ID is the transaction ID.

## The full build

`build-full-index.sh` in the operator's tools runs one step per call, in
this order: `bucket`, `sort`, `reference`, `build`, `bench`, `report`,
`check`. Set `SEARCH_FULL` to a directory holding `export/pages` (the
gzip pages, read only) and `SEARCH_CODE` to a checkout prepared with
`rebar3 compile && rebar3 device preload`. `SEARCH_PORT` and the next
port are the node and bundler ports.

| Step | Module | Does |
| --- | --- | --- |
| bucket | `search_full:bucket/0` | Reads every page and writes rows to 30-day buckets. |
| sort | `search_full:sort/0` | Writes the rows in build order, one compressed block per 16,384-row window. Refuses a repeated ID. Checks the row count and an order-free sum of the IDs. |
| reference | `search_reference:run/0` | Scans the sorted rows without any index code and keeps the answers of the walks. |
| build | `search_build:run/0` | Inverts the windows into a fresh LMDB image. |
| bench | `search_bench:run/0` | Times the twelve cases through AO-Core and counts LMDB calls. |
| report | `search_report:run/0` | Verifies every benchmarked page against the reference and prints percentiles. |
| check | `search_reference:check/0` | Walks every reference query through its last page. |

Check disk usage before each build. The builder publishes only after all
runs have merged. After a failure discard the incomplete image and its
`-runs` directory. The sorted blocks can go once the build has read them
all; the script removes them when merging starts.

## Other checks

Run `search_reference:ties/0` once in a new directory. It builds two
16,500-row images and a live store and checks complete walks across
three sorts and five limits.

`search_http:run/0` starts a port-zero node over an image, reads a page
over HTTP, writes a signed message through the cache and follows the
merged page's cursor.

For a **small** closed image, `search_arlmdb:run/0` loads the whole image
into memory, fills a local chunk store and binds a single offset
responder on loopback port 19409.

```sh
export SEARCH_BENCH=/path/to/the/directory/holding/the/image
export IMAGE=full NAMES=full RUN_NAME=full CORPUS=full
export HB_PRELOADED_STORE="$PWD/_build/preloaded-store"
mkdir -p "$SEARCH_BENCH/bin"
erlc -o "$SEARCH_BENCH/bin" -pa _build/default/lib/hb/ebin scripts/search/*.erl
run() { erl -noshell -pa _build/default/lib/*/ebin "$SEARCH_BENCH/bin" "$@"; }
run -s search_reference ties -s init stop
run -s search_http run -s init stop
run -s search_arlmdb run -s init stop
```

The offline guard tests are separate from the device suite:

```sh
mkdir "$SEARCH_BENCH/tests"
erlc -DTEST -o "$SEARCH_BENCH/tests" -pa _build/default/lib/hb/ebin scripts/search/*.erl
erl -noshell -pa _build/default/lib/*/ebin "$SEARCH_BENCH/tests" \
    -eval 'ok = eunit:test([search_report, search_corpus], [verbose]), halt().'
```
