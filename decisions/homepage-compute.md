# On-demand homepage by immutable ID

## Plan

Move the Lua and editorial JSON into the frontend publisher. Sign the plan first
and put its ID on the signed Lua item. Use the same two ANS-104 messages locally
and in the operator's explicit Arweave publish step. Pin both IDs in the bundle.
A new selection policy or editorial plan requires a new build. There is no
mutable authority to advance between builds.

Resolve the script with stock Lua on the serving node. The request contains
only language and typed epoch hour inside parentheses so browser headers do
not split the computation. Join concurrent executions and allow the result
to request storage. This affects the whole node. Check actual cache writes,
signed writes and freshness on the old and new settings.

Request the two eligible hours concurrently. A cache-only probe would change
the request identity. Render each verified complete result only if newer.
Show loading until one arrives and offer retry if both fail. Keep partial
results out of the cache. Prefer the last complete hour over an incomplete
selection. Verify the signed response and bind it to the expected execution
and plan before parsing the selected rows.

## Survey pass

The manifest generator baked only a demo Local content row into an ignored
module and required live search at build time. The selection already includes
category presentation fields. Keep the independent Local content row through
the application's normal discovery path. Remove the generated selection,
unused server copies, device, schedule and previous discovery machinery
together. The old native verifier delegates to an immutable message's verify
route. A computed HTTP response needs verification against its actual bytes.

## Review pass

The review changed two parts of the plan.

1. Verifying only the signature over the supplied hashpath would leave a
   substituted response body unchecked. Request the HTTP signature codec,
   which keeps the JSON as bytes and exposes the complete atom as the header
   `complete: true`. Reconstruct the entire hashpath before checking the
   RSA-PSS signature. Its base is the unsigned ID of the local Lua bytes
   with the device, pool size and pinned plan set. Its second part is the
   typed request ID and its last part is the result ID, including a fresh
   SHA-256 of the body. Use the public constant in stock `httpsig@1.0` for
   unsigned IDs. The signature key's address must agree with the key ID and
   the serving node's advertised address. The browser trusts the origin
   serving the bundle and the address. A receipt binds the answer to that
   node. It cannot prove that the node executed the selection honestly.
2. Reading signed items through the stock ANS-104 decoder showed that the
   JS publisher's bytes have the key `data`. Committing them under `body`
   locally changed the unsigned ID and the plan lookup. Use `data` in both
   places and include the resulting `ao-body-key` field in the build's base
   calculation. Both publishers now agree with the stock Lua ID route.

## Serving a manifest under a name

The name hook prepends the manifest. A leading subresolution then becomes
a request on that manifest, which returns 404 for a successful Lua result.
Use stock `message@1.0` to carry the Lua base in a field and read that
field before applying the hour request. Group both steps to exclude HTTP
headers. Chromium's `cache-control: no-cache` on the field lookup can
otherwise cause a stock codec error. Including headers on the Lua call
would split the cache by caller. Each group's query sets `path` after
parsing, producing a request to apply to the preceding message.

The node still looks up `<Lua base ID>/<request ID>` and signs the final
Lua hashpath. Neither the outer message nor the serving name enters those
IDs. Existing signed items and stored hours still work.

## Operation

```text
GET /~message@1.0&script=(<ScriptID>~lua@5.3a)/(&?path=script)/(&language=en&hour+integer=<epoch-hour>?path=homepage)
Accept: application/x.ao.httpsig
```

The page requests both hours once per load. The request paths are isolated
from cookies and browser headers. A cache-only directive would name a
different computation. Only the current and preceding integer hours of a
plan language can start work. A previously stored result can still be read
later. Its HTTP max-age does not evict it from the node. One page load on
an empty node can start two different computations.

The complete selection grants storage. A missing required source leaves
any selected rows marked incomplete with `no-store`. No usable rows gives
an error. A transport failure can instead raise a stock Lua codec error
when the store returns an Erlang tuple. Neither failure advances the
page or fills the lookup entry. A later visit retries. The browser allows
five minutes per request and offers retry if both hours fail.

The HTTP options apply to every device. Equal computations can share work.
The default store decision is false, but a result or eligible request
can grant storage. A caller can create distinct stored computations beyond
this program. The script's guards bound its ordinary inputs only. Operators
need to account for general compute storage separately from signed message
storage and evidence warming.

## Rows from the generic API

Nothing on the node knows about a home page. The script lists with
`~search-index@1.0/query` and reads by ID with `~cache@1.0/read`, as any
application on the node could.

- A category is one listing, newest first, of what was released in its
  days before the hour (`sort=newest`, `since`, `until`); a short row goes
  on to the year before. `where` holds the plan's channels
  (`signing-channel-id`), tags (`tags`) and languages (`languages`), and the
  kinds of stream a row shows (`stream_type`); `not` holds the excluded tags,
  which stay in the script, and the plan's excluded channels.
- Each hit is an LBRY transaction, read by its ID. Its one stream output
  must have a playable media type and a thumbnail, no excluded tag, must not
  be a portrait short, and must have been released before the hour and
  within the category's days. A row takes one stream per channel.
- A row's channel and a pinned claim are read through the claim table
  (`~lbry@1.0/claims/<claim-id>`). Lua is not given the unsigned `lbry@1.0`
  commitment, so the script derives the transaction's ID from its bytes
  (double SHA-256 of `raw`, in display order).
- A featured channel address (`@name:prefix`) is found by its exact
  `claim-name` and claim ID prefix, then its streams by
  `signing-channel-id`.

Rows name transactions by ID; the page hydrates and verifies them as it
does any other ID. Not available from generic data: the legacy trending and
staked-amount orders, so every row is newest first. A transaction carries
no time of its own, so a dated row needs the claim's `release_time`.
