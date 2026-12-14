# Suggestions over a large dictionary

The page sends a prefix after each pause in typing. A limit on matching
dictionary entries makes the most common requests fail before looking
at any postings. Raising that limit makes the work proportional to the
vocabulary. Taking the first few words in byte order on a frozen corpus
overrepresents unusual spellings.

Keep the 129-key probe per store. Up to 128 matches are exact. For a
broader frozen prefix retain the literal and eight longer words by local
document frequency, breaking ties by normalized bytes. Eight leaves room
for several interpretations of a short stem. A final pass over ordered
word keys can reduce a whole subtree to its population and nine best
words, dropping the literal when writing the eight. Emit a summary for
every broad prefix including those between branch points. Publish the
new format marker only after flushing summaries. Measure the pass
separately. There is no new posting per document.

The writable dictionary has no atomic counters and no single writer.
For more than 128 matches in that store take the literal and the first
eight longer words by byte order. Union the selected words across stores
before searching and apply filters afterwards. This makes the answer
reproducible without pretending that a locally frequent completion is
globally frequent. Rebuilding the frozen image can change selection.

Treat completions as alternatives for one position. Use the strongest
matching impact and the weight of the most common selected word. This
keeps a rare spelling from dominating every suggestion and supplies a
reachable upper bound for the existing top-K scan. Earlier words remain
required. Bind the cursor to the original query and frozen generations.
Keep every read within the existing budget. A filter, deep page or
many competing segments may still exhaust it. Measure those separately
from dictionary breadth. No new service, cache, lock or application rule.

## Quoted text and the first date group

The original phrase path fetched locators for rows that failed adjacency.
Check compressed positions first, retaining just the current group of
16 during the monotone lane traversal. The 256-row guard spends exactly
21 calls with two winning locator groups. One fewer call must fail.

A reverse scan of a long timestamp tie also spends a visibility check
for each successive improvement in ID order. The legacy `th` request
with `nsfw=0`, oldest first, spent 9,767 calls to fill its first page
of 20. When the first 256 dates in a longer range tie, seek to the start
of that date and walk the IDs forwards from the cursor. Scan the
remaining date range in reverse only if the page is short. The same
request then took 75 calls. Both changes use existing columns, the
original budget and the original cursor key.

## Reading the first full-size image

The five-page text matrix passed. Three other inventory cases still hit
the budget. The related query spent 16 million slots scoring windows
even after the weakest winner required the rare word. Shorts spent
16,384 calls opening duration groups before it ruled out low scores.
The channel amount sort loaded locators for ties which could not win
in ordinal order. The channel finder also spent hundreds of milliseconds
forming large sparse masks, even where only the highest impact could
improve its page.

Test a reader-only change on the same image. For ranked alternatives,
look for a necessary sparse term using the upper bound of all the other
terms. Charge its postings and screen on the word score before reading
attributes. For a single prefix position, use the weakest winner to
drop low impacts. Do not apply this transformation to an earlier word
which is also a completion. An amount tie arriving later can never
displace a full page because its time and locator follow the earlier
row. Keep every attempt and candidate charge under the same caps.
Compare every successful ordered digest before and after. Do not
change the format or request contract to supplement missing columns.

## Quoted pages near the limit

At 44 million, unfiltered `in go` at 100 per page reached the call cap
in both date directions. Twenty per page worked. Use completed posting
windows as checkpoints for date-ordered phrases. Read the live lists
first. Only the last frozen store can yield a shorter page, because an
unread store might precede every known hit. Discard the interrupted
window. In a reverse scan also discard the newest date among retained
hits because that tie may straddle the window. The smallest proven count
bounds the merged page. Send the ordinary cursor for its final hit. This
does not prove rank or numeric order. Keep the refusal for those orders
and when a date walk has no safe checkpoint.

On the extra sixth relevance page, the same phrase with `nsfw=0`
spent all 16 million candidate slots. For a full heap, bound the loss
from each mandatory word by the sum of the window maxima minus the
weakest winning score minus one. Use those minimum impacts to mask
out rows before charging or visiting a nonempty lane. All remaining
candidates still need actual adjacency, visibility and the full score.

The complete oldest-first `in go` walk exposed one more case at page
73. The export's timestamp 2147483647 occupied ordinals 6,305 through
1,346,118 in the generated image. It came after a gap with no matching
phrase. Discarding the first matching date as an incomplete tie left
no checkpoint. When the first reverse window with hits finds a tie
extending into the previous window, start again at that date in forward
ID order. This is safe only before retaining any earlier date. The
restart and tie seek share the original budget.
