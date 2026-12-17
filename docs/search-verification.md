# Search review checks

Start at `218e3b0` with the earlier limit, generator, compact columns and
measurement tools. The [decision](../decisions/search-scale.md#review-before-rebuilding)
explains the revisions. The [request contract](search-index.md#page-request-contract)
through the coverage table was byte-identical to `b01f606` at `1f50ba5`.
The later [suggestion rule](search-index.md#prefix-suggestions) supersedes
the dictionary refusal. See the [additional guards](search-suggestions.md#guards)
and [full-size runs](search-format4.md) on the final format.

These checks predate the generic projection. The tests below for
numeric fields, flat predicates, revisions, admission, import aliases
and the Python scan were removed with that behaviour:
`equivalent_edit_test`, `candidate_numbers_test`, `flat_predicate_test`,
`missing_duration_test`, `predecessor_test`, `candidate_compare_test`,
`search_corpus:alias_test`, `test_last_token_only`,
`test_retained_frequency` and `test_selection`.

## Defect reproductions

All four initial reproductions failed on the unchanged implementation
(48 passed, four failed). The six tests below passed with the fixes.
Restoring one original helper at a time in a disposable source directory
and running the packaged suite produced these results.

| Removed change | Tests that failed | Other tests passing |
| --- | --- | ---: |
| Reverse bit order inside an oldest lane | `frozen_oldest_test`, `tied_walks_test_` | 52 |
| Bind cursor to parsed prefix | `prefix_cursor_test` | 53 |
| Compare declared numeric fields as integers | `equivalent_edit_test`, `candidate_numbers_test` | 52 |
| Reject nested-only predicates at top level | `flat_predicate_test` | 53 |

Restoring all four together failed the same six tests. The small oldest
case has 65 rows, including two tied oldest rows in different lanes. The
model independently orders the input by the requested primary key, time
and locator. With a fixed random seed it checks every page and the entire
walk at limits 1 through 100, for five sorts, on a 300-row frozen store,
a 100-row live store and the union of two 100-row images with that tail.
That is 1,500 complete walks over five timestamps. The prefix control
also rejects a different prefix which currently expands to the same
words. The edit controls distinguish a real fork from a decimal encoding.

The offline `search_reference:ties/0` check used a different seed. It
placed 100 selected records among 16,500 rows in each of two LMDBs,
with 100 more on the live store. All 25 walks through the packaged device
matched independently sorted IDs and scores, including page sizes
1, 2, 7, 24 and 100. All five sorts covered 300 hits each. The terminal
empty page was required when the last page was full.

## Additional checks

| Guard | Evidence |
| --- | --- |
| `device_info_test` | Stock `hb_device:device_info/2` did not see the old callback. Replacing it with `device_info/0` made both exports visible. The one failure became 55 passes. |
| `namespace_test` | A foreign bare state key survives a frozen build and the resulting query. Publication, interrupted-write, exact column, revision and prefix tests exercise the qualified keys. |
| `frequency_limit_test` | A repeated word after the 1,001st distinct word still gains impact. The excess word stays absent. |
| `missing_duration_test` | A zero maximum admits decimal zero and excludes absent, blank, malformed and negative values. |
| `numbered_values_test` | A numbered field at position 8 survives a gap after position 1. A named field does not become a list value. |
| `search_corpus:alias_test` | Adding 40 unrelated fields used to change the winning time from 20 to 10 and media from audio to video. Both inputs now fail import. Equal aliases coalesce. |
| `search_report:continuation_test` | The two-first-pages fixture exits with `missing-pages` for sample, common, page 2. A second image cannot borrow a continuation from the first. |
| `test_last_token_only`, `test_retained_frequency` | The Python scan expands only the last word in “Green TE”, requires the exact first word, and keeps counting retained words. |
| `predecessor_test` | No published predecessor means replay. A published entry missing its metadata raises a store error on the hook. |
| `candidate_compare_test` | A thumbnail or licence edit must distinguish siblings without adding that value to the inherited search document. The original replacement policy failed this check. |

The three medium device guards failed together before the changes
(56 passed) and all 59 passed afterward. The separate importer guard
failed before the collision check. The two Erlang offline tests and all three
Python tests passed, including `test_selection` for broad prefixes. Reproduction commands are in the
[measurement guide](../scripts/search/README.md#verification).

## Storage cost of the device path

Alternate three fresh pairs of 100,000 identical generated vectors.
The only storage difference between builds was the device prefix. All
six produced 717,157 terms, 8,664,126 postings and 797,331 LMDB keys.
The prefix adds 18 bytes per key, or 14,351,958 logical bytes here.
Tree bytes count branch, leaf and overflow pages in the closed main
database. The full file also depends on page reuse during bulk writes.

| Layout | Live tree bytes, three runs | File bytes, three runs |
| --- | --- | --- |
| Bare | 126517248 / 128155648 / 127483904 | 219201536 / 242974720 / 195346432 |
| Device path | 148750336 / 147456000 / 148668416 | 254672896 / 282279936 / 245006336 |

The medians increased by 21,184,512 live bytes (16.6%) and 35,471,360
file bytes (16.2%). The [scale results](search-scale.md) include the
prefix throughout the current format.

## Retirement of the previous search device

Stock v0.11.1 compiled the application, emitted six Forge archives and
passed verification and the self-containment check. The complete candidate
module list with `dev_search_index` and without the two retired modules
passed **525 tests** at `1f50ba5`. The final count was **560** with
the new guards and standalone configuration check. The first combined
run failed 23 tests starting with `local_reference_test` in the
packaged copy. LMDB returned `io_error` at
environment open. The source and package suites share a VM. Each default
fixture reserved a 2 TiB map. Limiting the test maps to 512 MiB made the
combined run pass without changing assertions or serving stores.

The original 520 included 14 tests from the old modules run as both
source and package. Their 28 invocations went away. Sixteen new search
tests run twice. One new node test checks the exact-only and combined
cache-write pipelines. The 14 retired tests were as follows.

* Device tests were `write_is_transparent_without_backend`,
  `unauthorized_write`, `markers_match_on_presence`,
  `markers_match_on_value`, `node_markers_admit_products_only`,
  `query_options_are_bounded_and_validated` and `live_write_then_query`.
* Backend tests were `indexable_fields_selects_text`,
  `operator_skip_fields_are_dropped`, `schema_restricts_indexed_fields`,
  `identifier_fields_are_not_indexed`, `field_name_is_backend_safe`,
  `query_body_forwards_generic_controls` and `live_index_and_query`.

### Remaining references

The requested case-insensitive audit of source, scripts and documentation
has 18 matching lines. None selects a search service at runtime.

| File | Lines | Reason retained |
| --- | --- | --- |
| `src/hb_odysee_node.erl` | 555 | Negative host policy test for a loopback URL. No request. |
| `src/lib_lbry_ancestry.erl` | 962 | Four digits inside serialized transaction evidence. |
| `scripts/search/search_corpus.erl` | 34 | Offline, anonymous loopback GET with redirects disabled. |
| `scripts/search/README.md` | 150 | Documents that input. |
| `docs/search-parity.md` | 16, 33, 148, 152, 168, 211, 216, 225, 229, 336, 338 | Historical comparison. Summary and scope, paired query and offset method, table interpretation, two relevance examples, ranking settings, timestamp counterexample and two socket observations. |
| `docs/legacy-parity-audit-2026-09-09.md` | 27 | The route on the dated audit baseline. |
| `docs/store-device-validation.md` | 107 | Earlier test's database lock failure. |
| `docs/wallet-validation.md` | 175 | Exclusion from an earlier wallet test. |

The checked-in configuration installs both hooks and the writable tail.
The launcher supplies the image. The standalone demo instructions use
the same configuration and a search query for the preflight check.
