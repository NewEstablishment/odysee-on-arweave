# Field policy and quoted pairs

The device has two jobs here. Index an unfamiliar signed public message
without knowing its schema. Serve the candidate's existing requests when
the operator supplies that schema. Keep the same work budget, page order
and cursor contract. Leave admission and revision semantics alone pending
a separate decision.

## Field policy

* Count each public key and each value once by default, including typed
  numbers. Keep the privacy, identifier, token length and work limits.
  Treat repeated occurrences as evidence under the existing saturation
  and short-message rules. Keep the separate key and value allowances.
* Give the operator an optional table of integer weights for value
  fields. Preserve the candidate's existing two-count title explicitly
  in the node configuration so its scorer and callers can stay put.
* Use the same length-delimited exact keys for every field, including
  the verified signer. Default to public top-level scalars. Configure
  the whitelist, which values to fold and which scalar shorthands are
  allowed outside the JSON predicates. Bind aliases at projection time.
  Guessing singular forms or folding every value would conflate distinct
  identifiers. Keep a way to express literal keys that look like operators.
* Bind a date key and an ordered list of numeric keys in configuration.
  Compile range and order names against that list once per request.
  Pack the values at fixed offsets in each 64-row group. A per-hit map
  of field names would repeat the same bytes in every row. Check the
  image layout at open and require a new image and replayed tail.
* Keep application fixtures and codec calls in application tests. Exercise
  the same policy primitives on unrelated data in the packaged device.

## Quoted pairs

On the untouched tip, 19 of the 24 named controls on two million generated
rows exhausted the budget by relevance at 20. Most of the date requests
now give a short, exact prefix. The remaining failures include pairs
with no early hit, where there is no useful checkpoint. Ranking needs
proof across the whole segment.

Index adjacent pairs of frequent tokens in each frozen window. Frequency
is local document frequency from the actual inverted lists, independent
of language and corpus order. Readers can tell from the same lists
whether a pair is covered. Intersect this extra posting before consulting
positions. Bound the per-row extra work and keep a fallback for overflow
and sparse words. Never let an omitted posting remove a possible match.
Keep the original word scores, field boundaries, position check, live
path and single budget. This avoids an extra pass over a potentially
one-shot source, a language-specific stop list, and a positional read
for every unrelated co-occurrence. Indexing every pair would add many
singleton keys for rare words already cheap to verify.

Measure a fixed sample of 1,024 ordered English pairs through HTTP on
the two-million-row build. Separate the cost of the field layout from
the extra postings. The earlier full-size images were removed. This
round forbids a new full-size build, so keep the old six-pair observation
separate from any new results.

## Decisions still open

Neither alternative below is implemented. Counts use physical lines at
`5b8224e3` including comments and whitespace. They measure the current
regions a change would remove or replace, before any replacement code.
They overlap because the revision rule belongs to an admission rule.
Module names below omit `dev_search_index_`.

### Index every signed write

| Choice | Effect |
|---|---|
| Omit the node option | Zero source lines. With no admission rules the hook takes signed IDs only. Text and filter lists are independent. Omit them too for all public keys and values. |
| Drop the mechanism | `live` 53 lines (17–21, 41–70, 83–100) and its dispatch call, `document` 205 lines, plus the revision directory below. Keep signed-ID handling, the committer and local store scoping. The frozen membership check used by projection alone would also release `column` 48 lines (122–169) and `build` 10 lines (93–96, 190–195). |
| Tests | Move or replace `signed_rule`, `simple_map`, `mapped_fields`, `numbered_values`, `mapped_reference`, `local_reference`, `verify_reference`, the application admission, signed-facet and claim guards, and the revision tests below. Keep the generic hook tests. Change the fixtures of four query tests and remove only the membership assertions from `columns_test`. |
| Guarantees | The kernel still verifies commitments. The page must verify the specific hit, signed field coverage, schema, ownership of the referenced channel, dependent fields, filter values and current version. Other public writes can occupy ranked slots. Unsigned legacy proofs lose the live projection path. Offline legacy projection remains possible. Client verification cannot restore unindexed facets or guarantee full ranked pages. |

### Use complete reference updates

| Area | Effect |
|---|---|
| Existing code | `document` 63 lines of revision helpers (143–205) and 11 of integration, `versions` 79 lines for the directory and chain including module declarations (1–10, 12–80), `live` five lines for root extraction and visibility (218–221, 230). Keep independent operator withdrawals. |
| Tests | Replace `mapped_versions`, `publication_order`, `equivalent_edit`, `predecessor` and application `numeric_binding`, `revisions`, `candidate_numbers`, `candidate_compare` with tests of authority, complete snapshots, ordering, equal times, replay and deletion. |
| Guarantees | The page would bind each complete signed set to its immutable init, check authority, fixed ownership and channel data, determine the newest valid committed update and honor a signed tombstone. No predecessor alias, gap check or inheritance of omitted fields remains. Search still needs a current-head decision **before** ranking to suppress old and deleted hits. |

Stock v0.11.1 `preloaded/name/dev_reference.erl` lines 72–86 distinguish
local state from polling. A set can supply its own fields. Authority can
be explicit or default to the init signer (241–257). Among equal times
the first valid update in Arweave order wins (273–276, 335–360). A
local pending update has no confirmed Arweave order. The browser and
node would need to agree on how to handle that interval.
