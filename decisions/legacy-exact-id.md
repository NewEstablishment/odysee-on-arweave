# Verify the exact LBRY output selected by discovery

## Task and diagnosis

Home, search, direct links and channel hydration must agree on identity and
refuse corrupted evidence on stock v0.11.1. Keep the wallet checks for native
messages. Never turn a legacy output into a node-owned record.

At ab8e9c4 an exact ID went through a cache device invocation. Stock AO-Core
normalizes unsigned device results. The bare resource still contains the
selected LBRY proof. An outpoint commitment has no wallet committer. The old
page recognized the proof by shape and never needed a committer for it.
On the same channel, adding a resolution step stripped that proof. The
native branch then asked for an owner and correctly failed. Stock message
verification selects `ids`. The page's `commitment-ids` selects nothing
specific and verifying an empty collection succeeds.

## Choice

Use `~odysee-store@1.0/outpoint?outpoint-id=<ID>` for exact legacy outputs.
The original bare read returns the site manifest under a name. The source
device reads only local stores and carries the selected commitment as
`proof` alongside its committed fields in `output`, so both survive device
resolution. Keep discovery and legacy locators on the source device.
The browser can bind the transaction bytes and output
number to the requested ID with WebCrypto. Replay the selected fields and
their proof through the single LBRY codec before using them. Never render
uncommitted extensions. Native records still require the exact wallet
commitment and its owner. Replacing the store with a node signature would
give the signer the wrong authority. Merely restoring the old GET would
restore an unchecked proof-shape test.

## Separate review

The first design replayed the evidence directly through the existing
`verify` key. That worked for plain outputs and correctly refused an edited
claim name. A signed stream failed even unedited. Reading its outpoint
selected the parent proof but left the embedded channel without its own
unsigned commitment. Passing a nested commitment through HTTP also strips
it. Add a pure outpoint entry point on the same codec. Reconstruct only the
embedded channel's proof from its raw transaction and index, retain its
supplied fields and run the existing recipe including attestation. Do not
relax the commitment verifier. The SDK-shaped direct JSON shortcut can
bypass the common decision, so use the same bundled read for that call too.

The browser checks byte identity locally. The codec executing on the node
checks the output, protobuf, displayed value and available channel evidence.
This still depends on the serving node executing the selected codec honestly.
A valid output alone proves neither a current name nor the canonical chain.

## Browser pass

The first pass fixed the committer requests but left the Local content grid
empty. This grid discovers channel outpoints through source search. The
browser sent `txid:nout` to `odysee/claim-output`, which requires
`txid/nout` (`dev_odysee_store.erl`, line 1087). Correct the address and
require channel evidence there. A failed stream read must stay failed.
The source already handles missing media on a genuine non-stream claim
at lines 373–389. Retrying a failed replay against generic output evidence
could lose the channel attestation. Select the proof on the exact response
before generic payload unwrapping so a nested data field cannot select a
different trust path.

The first keyword run reached replay at 15 seconds under the paced relay
and then did a fresh mutable channel lookup for each already attested
stream. The codec had just verified that channel against the signature
(`lib_lbry_commitment.erl`, lines 821–872). Use the embedded channel when
there is no independently selected channel version. Honour explicit
channel outpoints and IDs as before. The candidate test then found the
Bitcoin result inside its 20-second deadline.

Channel outputs can contain the claim bytes without a separate decoded
`value`. On the direct channel page this left the handle visible and the
avatar and description empty. Use the same protobuf decoder as immutable
hydration, after verification. Limit exact resource reads to 43-character
AO IDs. The more permissive route parser also accepts raw transaction and
media hashes, which belong to the source device and must never select the
outpoint proof branch by shape alone.
