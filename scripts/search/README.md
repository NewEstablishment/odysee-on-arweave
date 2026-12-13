# Reproducing the search-index measurements

Run from the repository root with OTP 28.5 and the unmodified v0.11.1
dependency. These are offline tools. A serving node only needs the Forge
archive and its stores. Use a fresh checkout directory or a fresh node
home with no existing signing identity. The examples start a local node
and generate local signatures. They do not publish the image.

```sh
export HB_PORT=19400
export SEARCH_BENCH=/path/to/new/temporary/directory
mkdir "$SEARCH_BENCH"
mkdir "$SEARCH_BENCH/bin"
export HB_CONFIG="$SEARCH_BENCH/local.json"
cat > "$HB_CONFIG" <<'JSON'
{"match-index":false,"store":[{"store-module":"hb_store_volatile","ao-types":"atom=(\"store-module\")","name":"bench"}]}
JSON
rebar3 device test --devices dev_search_index
export HB_PRELOADED_STORE="$PWD/_build/device-test-store"
erlc -Werror -o "$SEARCH_BENCH/bin" src/dev_search_index_*.erl scripts/search/*.erl
export WORKERS=12
run_search_benchmark() {
    erl +S "$WORKERS" -noshell -pa _build/default/lib/*/ebin "$SEARCH_BENCH/bin" "$@"
}
```

## Data and construction

`fetch` requires anonymous document GETs on loopback port 7700 for
`odysee_claims` and `hyperbeam_messages`. It checks page lengths and
unchanged index metadata. The retained JSON, vectors, dictionaries and
stores contain actual source data. Keep them out of git. `prepare`
analyzes every real row. `run` in `search_sample` measures the shuffled
vocabulary curve, tags singleton terms, and finds disjoint terms by
testing co-occurrence independently of the index.

```sh
run_search_benchmark -s search_corpus fetch -s init stop
run_search_benchmark -s search_corpus prepare -s init stop
run_search_benchmark -s search_sample run -s init stop
```

Use `CORPUS=real` for the first 100k, `all` for every real row, or a
decimal count for a deterministic synthetic population. With
`ANALYZE=1`, every generated occurrence goes through Unicode analysis. While
analyzing a window the producer holds the existing compact term vector
for each row. It expands them only when the window is ready. With
`ANALYZE=0`, construction starts from the measured field vectors.
`built` records name, rows, distinct terms, postings, closed file size in
bytes, milliseconds from store startup through store shutdown, milliseconds
including source preparation, and uptime. The generator adds a pair of
mutually exclusive words to separate quarters of the rows for a dense
negative test. The real data is unchanged.

```sh
export CORPUS=real RUN_NAME=real1 ANALYZE=1
df -k "$SEARCH_BENCH"
du -sk "$SEARCH_BENCH"
run_search_benchmark -s search_build run -s init stop
```

Check disk usage before **each** build. Use one unused store name and
scratch directory per run. The 55 GB capacity is a map limit for one
LMDB environment. Leave space for the separate temporary partitions,
input, other stores and the OS. The builder publishes only after all
runs have merged. After failure discard the incomplete output and the
corresponding `-runs` directory. Before removing any store, close every
reader and retain the measurements and reference comparisons.

## Verification

```sh
export NAMES="$RUN_NAME" IMAGE="$RUN_NAME" ROUNDS=100 WORKERS=4
run_search_benchmark -s search_reference run -s init stop > "$SEARCH_BENCH/ref.log"
run_search_benchmark -s search_bench run -s init stop > "$SEARCH_BENCH/query.log"
run_search_benchmark -s search_report run -s init stop -extra \
    "$SEARCH_BENCH/ref.log" "$SEARCH_BENCH/query.log"
run_search_benchmark -eval 'search_bench:samples(string:tokens(os:getenv("NAMES")," ")),init:stop().'
run_search_benchmark -s search_http run -s init stop
```

Interleave same-corpus builds by giving `NAMES` several space-separated
store names or combine successive query logs in `search_report`.
Round zero warms up each case and follows any cursor once. The reference
scores the same input vectors by exhaustive scan and retains the first
forty members of each distinct evidence group. Every member of a group
has the same score, so later members cannot affect the first two pages.
Comparison uses SHA-256 of the ordered IDs and scores. Timed rounds each
run all nine cases through AO-Core, with call counters on LMDB read and
list. A fixed case set is specific to the recorded sample. Recheck it
when the source changes.

The write measurement alternates the same 500 newly signed messages
between fresh source stores with and without the hook. Avoid reusing a
name and round number across invocations. The timer includes the final
flush and excludes signing and the subsequent mixed-store query.
`search_http` starts a port-zero test node, makes three real HTTP GETs
and verifies the page boundary across a live cache write.

For a **small** closed image, run the following separately. This rehearsal
loads the entire image into memory, fills a local chunk store and binds a
single offset responder on loopback port 19409. Do not use the 44M file
for this memory-only test.

```sh
export IMAGE=real1
run_search_benchmark -s search_arlmdb run -s init stop
```
