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
