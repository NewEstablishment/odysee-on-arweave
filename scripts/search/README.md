# Reproducing the search-index measurements

Run from the repository root with OTP 28.5 and the unmodified v0.11.1
dependency. These are offline tools. A serving node only needs the Forge
archive and its stores. Use a fresh checkout directory or a fresh node
home with no existing signing identity. The examples start a local node
and generate local signatures. They do not publish the image.

```sh
export HB_PORT=19400
export HB_BUNDLER_ANS104=http://127.0.0.1:19401
export SEARCH_BENCH=/path/to/new/temporary/directory
mkdir "$SEARCH_BENCH"
mkdir "$SEARCH_BENCH/bin"
export HB_KEY="$SEARCH_BENCH/bench-key.json"
export HB_CONFIG="$SEARCH_BENCH/local.json"
cat > "$HB_CONFIG" <<'JSON'
{"match-index":false,"store":[{"store-module":"hb_store_volatile","ao-types":"atom=(\"store-module\")","name":"bench"}]}
JSON
rebar3 device test -m dev_search_index,hb_odysee_search_test
export HB_PRELOADED_STORE="$PWD/_build/device-test-store"
erlc -Werror -o "$SEARCH_BENCH/bin" src/dev_search_index_*.erl scripts/search/*.erl
export WORKERS=12
run_search_benchmark() {
    erl +S "$WORKERS" -noshell -pa _build/default/lib/*/ebin "$SEARCH_BENCH/bin" "$@"
}
```

## Candidate image, HTTP replay and complete sets

Use a new absolute `SEARCH_BENCH` directory. Run the setup above and
fetch a fresh snapshot once with `run_search_benchmark -s search_corpus
fetch -s init stop`. The candidate import, control measurements and
launcher read the same policy from `config.json`. The builder sorts the
export in memory and uses an unnamed ETS table during construction only.
The node does not need the export, Python, ETS table or loader.

```sh
export IMAGE=legacy
run_search_benchmark -s search_legacy run -s init stop
python3 -B scripts/search/sample.py
python3 -B scripts/search/parity.py controls > "$SEARCH_BENCH/controls.json"
run_search_benchmark -s search_controls run -s init stop
export CANDIDATE_ROOT="$SEARCH_BENCH/runtime"
export CANDIDATE_SEARCH_IMAGE="$SEARCH_BENCH/$IMAGE"
export CANDIDATE_BUNDLER_URL=http://127.0.0.1:19401
export CANDIDATE_LOCAL_STORES=1
BUNDLER_SINK_PORT=19419 scripts/candidate-bundler.sh start . 19401
export HB_PORT=19416
scripts/candidate.sh start . "$HB_PORT"
python3 -B scripts/search/parity.py > "$SEARCH_BENCH/parity.ndjson"
python3 -B scripts/search/scan.py > "$SEARCH_BENCH/scan.ndjson"
python3 -B scripts/search/lists.py > "$SEARCH_BENCH/lists.ndjson"
python3 -B scripts/search/parity.py check
```

The Python 3.9 tools use the standard library. Sample values are
pinned in `parity.py`. Check the sampler output against those constants
when changing the export. The independent scorer reads the same files
as the offline builder and writes an ordered locator file per complete
walk. The replay talks only to the node. Its four passes and all
cursor walks must match the independent scan. Use a fresh tail.

For live checks, generate fresh signed items and send them to the
candidate running against the held local bundler above. The original
word should appear, be replaced and disappear on withdrawal. Check
that an unrelated signed item never appears.

```sh
run_search_benchmark -s search_receipts run -s init stop
url="http://127.0.0.1:$HB_PORT"
for item in other root edit delete; do
    curl -fsS -H 'content-type: application/octet-stream' -H 'accept: application/json' -H 'accept-bundle: true' \
        --data-binary "@$SEARCH_BENCH/receipts/$item" \
        "$url/~ans104@1.0/deserialize&cache-control=no-cache,store/id&committers=all" | jq -er .body
    for word in ignoredtitleword winteririsoriginal winteririsedited; do
        curl -fsSG -H 'accept: application/json' -H 'accept-bundle: true' \
            -H 'cache-control: no-cache, no-store' --data-urlencode "q=$word" \
            "$url/~search-index@1.0/query" | jq .ids
    done
done
scripts/candidate.sh stop . "$HB_PORT"
scripts/candidate-bundler.sh stop . 19401
```

### Isolate the hook's cost

Build two ordinary Forge preloads locally. Only the test transaction
fixture requires `-DTEST`. Prepare the inputs once, then start a fresh VM
with each matching policy and archive. Leave the stores under
`SEARCH_BENCH` until all measurements have finished. Use the setup above
with a local config, a new key and six schedulers.

```sh
export WORKERS=6
before="$SEARCH_BENCH/before"
mkdir -p "$before"
git archive 9748f08 src scripts/search/odysee.json | tar -xf - -C "$before"
rebar3 device preload --device-src "$before/src" --output-dir "$SEARCH_BENCH/before-devices"
rebar3 device preload --output-dir "$SEARCH_BENCH/after-devices"
erlc -DTEST -o "$SEARCH_BENCH/bin" src/lib_lbry_tx.erl
export HB_PRELOADED_STORE="$SEARCH_BENCH/after-devices"
run_search_benchmark -s search_hook prepare -s init stop
for round in 1 2 3; do
    order="before after"
    if [ "$round" = 2 ]; then order="after before"; fi
    for version in $order; do
        export HB_PRELOADED_STORE="$SEARCH_BENCH/$version-devices"
        export POLICY="$PWD/config.json"
        if [ "$version" = before ]; then export POLICY="$before/scripts/search/odysee.json"; fi
        export RUN_NAME="$version-$round"
        run_search_benchmark -s search_hook run -s init stop
    done
done
```

The harness compares separate fresh LMDB source and tail pairs. It
alternates hook-on and hook-off batches of 16 after 64 warmup writes,
then reports the difference of the means over 1,024 cache writes per
arm. It checks that on returns the intended documents and off has no
hits. It excludes signing, shutdown and reading back results. No image
is attached, so the legacy number excludes membership reads. The
legacy case replays one genuine transaction output. The native case
uses distinct signed ANS-104 metadata with an absent channel reference.
See the [measurements](../../docs/search-parity.md#configured-hook).

### Live ranking

For the live-tail comparison, build the previous reader in a separate
temporary directory. Only the previous query and live modules are loaded
so the input text analyzer and source records are identical. Each run
creates its own fresh LMDB. Check space first.

```sh
previous="$SEARCH_BENCH/previous-reader"
mkdir "$previous"
for name in dev_search_index_live dev_search_index_query; do
    git show "9eaf4fa:src/$name.erl" > "$previous/$name.erl"
done
erlc +export_all -o "$previous" "$previous"/*.erl
PREVIOUS="$previous" run_search_benchmark -s search_tail run -s init stop
run_search_benchmark -s search_tail run -s init stop
```

See the [results and guard tests](../../docs/search-parity.md).
The remaining commands use the current configured image format.

## Data and construction

Only the offline test corpus snapshot uses `fetch`. It makes anonymous document GETs on loopback port 7700 for
`odysee_claims` and `hyperbeam_messages`. It checks page lengths and
unchanged index metadata. The retained JSON, vectors, dictionaries and
stores contain actual source data. Keep them out of git. `prepare`
analyzes every eligible legacy row. The importer rejects conflicting
spellings of the same normalized field. `run` in `search_sample` measures the shuffled
vocabulary curve, tags singleton terms, and finds disjoint terms by
testing co-occurrence independently of the index.

```sh
run_search_benchmark -s search_corpus fetch -s init stop
run_search_benchmark -s search_corpus prepare -s init stop
run_search_benchmark -s search_sample run -s init stop
run_search_benchmark -s search_bench prepare -s init stop
python3 -B scripts/search/selections.py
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

### Two million rows and quoted pairs

Use the population prepared above with the matching node policy. Rebuild
the population when the exact key format changes. The first command
group builds a fresh image and scores the pair sample with an exhaustive
scan of the original ordered input vectors. The scan reads no postings.

```sh
export CORPUS=2000000 RUN_NAME=pairs1 ANALYZE=0 WORKERS=10
df -k "$SEARCH_BENCH"
du -sk "$SEARCH_BENCH"
run_search_benchmark -s search_build run -s init stop
python3 -B scripts/search/pairs.py sample
run_search_benchmark -s search_pairs run -s init stop
```

Start a fresh candidate as above with the stand-in bundler and
`CANDIDATE_SEARCH_IMAGE="$SEARCH_BENCH/$RUN_NAME"`. Set `HB_PORT` to
that node's port. Use Python 3.9 with assertions enabled. The checker
reports first-page refusals separately, compares every returned ID and
score and rejects any change of outcome between three shuffled trials.
The walk checks all 19 reported pairs through the last page, counting
an early refusal as a failure. The reference stores complete results for
up to 512 hits, sufficient for all 19 on this snapshot.

```sh
python3 -B scripts/search/pairs.py check > "$SEARCH_BENCH/pair-pages.ndjson"
python3 -B scripts/search/pairs.py walk > "$SEARCH_BENCH/pair-walks.ndjson"
scripts/candidate.sh stop . "$HB_PORT"
scripts/candidate-bundler.sh stop . 19401
```

To reproduce the [cutoff case](../../docs/search-fields.md#quoted-pairs)
separately, check free space and run
`run_search_benchmark -s search_pairs boundary -s init stop` with a fresh
`pair-boundary` store name available. This builds two million synthetic
rows and counts LMDB reads and lists inside the query, excluding device
resolution. Each line reports phrase, sort, status and calls.

## Verification

```sh
export NAMES="$RUN_NAME" IMAGE="$RUN_NAME" ROUNDS=100 WORKERS=4
run_search_benchmark -s search_reference run -s init stop > "$SEARCH_BENCH/ref.log"
run_search_benchmark -s search_bench run -s init stop > "$SEARCH_BENCH/query.log"
run_search_benchmark -s search_report run -s init stop -extra \
    "$SEARCH_BENCH/ref.log" "$SEARCH_BENCH/query.log"
run_search_benchmark -s search_reference check -s init stop
ROUNDS=3 CASES=requests.json run_search_benchmark -s search_bench run -s init stop
NAMES="$RUN_NAME $RUN_NAME $RUN_NAME" run_search_benchmark -eval 'search_bench:samples(string:tokens(os:getenv("NAMES")," ")),init:stop().'
run_search_benchmark -s search_http run -s init stop
```

Interleave same-corpus builds by giving `NAMES` several space-separated
store names or combine successive query logs in `search_report`.
Round zero warms up each case and follows any cursor once. The reference
scores the same input vectors by exhaustive scan and retains the first
forty members of each distinct evidence group. Every member of a group
has the same score, so later members cannot affect the first two pages.
Comparison uses SHA-256 of the ordered IDs and scores. Timed rounds each
run all twelve core cases through AO-Core, with call counters on LMDB read and
list. A fixed case set is specific to the recorded sample. Recheck it
when the source changes.

Run `search_reference:ties/0` once in a new directory for two 16,500-row
images and a live store. Check 300 matched rows per walk across five
sorts and five limits. The ordinary `check` run covers six complete
walks per measured image. Require a timed page one for every image
and case, plus the actual continuation of each full first page.
The offline guard tests are separate from the device suite.

```sh
run_search_benchmark -s search_reference ties -s init stop
mkdir "$SEARCH_BENCH/tests"
erlc -DTEST -Werror -o "$SEARCH_BENCH/tests" scripts/search/*.erl
erl -noshell -pa _build/default/lib/*/ebin "$SEARCH_BENCH/tests" \
    -eval 'ok = eunit:test([search_report, search_corpus], [verbose]), halt().'
(cd scripts/search && python3 -B -m unittest test_scan)
```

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

## Search bar and five-page requests

Draw once from the original export on Python 3.9.6. Keep the same file
when restarting the node on the large image. The hash seed fixes the
order of distinct words from a title. The sampler uses the reference
probe's address pattern before document caps. Its breadth count belongs
to the **original** vocabulary. Actual refusals come from HTTP status
and body. They are never inferred from that count.

```sh
PYTHONHASHSEED=0 python3 -B scripts/search/suggestions.py draw > "$SEARCH_BENCH/stems.json"
export HB_PORT=19416
python3 -B scripts/search/suggestions.py sample "$SEARCH_BENCH/stems.json" > "$SEARCH_BENCH/$IMAGE.stems"
python3 -B scripts/search/suggestions.py examples > "$SEARCH_BENCH/$IMAGE.examples"
python3 -B scripts/search/suggestions.py text > "$SEARCH_BENCH/$IMAGE.text"
```

Use a running loopback node with a fresh writable store and no concurrent
writes. Each command shuffles all cases in each of three rounds. It
checks status, reason and ordered ID digest on repeat, rejects duplicate
IDs across pages and reports elapsed microseconds per POST. The sample
and examples use four limits and four combinations of type and mature
content filters. The text run requests up to five pages of 20, stopping
on exhaustion or refusal. It crosses three modes, three sorts and
three filters, keeping the newest cutoff at Unix second 1797173915.
The full samples include slow requests and repeats of the same stem.

### Full-size controls

With the generated population and `requests.json` still available,
prepare an independent answer file before disposing of the inputs.
Then start the candidate on the 44 million image with a clean tail.
The check talks only to that loopback node. It expects the weights,
fields and request examples from this snapshot.

```sh
run_search_benchmark -s search_page_reference run -s init stop
HB_PORT=19413 python3 -B scripts/search/suggestions.py check
```

Check related and Shorts recommendations, the first ten ranked pages
of `in go` with the mature-content exclusion, and both unfiltered date
walks at 100 per page. The latter may be short with a cursor. An error,
a non-advancing cursor, any extra or missing ID, or an incorrect score
fails the comparison. The input scan also counts the groups whose
numeric columns the channel amount sort needs.
