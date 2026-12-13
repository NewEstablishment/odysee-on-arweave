# Serve legacy reads from Forge archives

The [stock deployment](#stock-v0111-supersedes-the-adapter-deployment)
supersedes the original plan. No kernel patches are part of the build.

## Original task

Run the seed read path on HyperBEAM v0.11.1 with only the proposed generic
adapter added to the kernel. Keep the HTTP contract, the order of reads,
the evidence and its verification, the caches and the node's choice of
sources. Ship the legacy source and the LBRY commitment device through Forge.

## Survey at 38daba5

| Source in stack order | Accepted keys and result | Local data |
| --- | --- | --- |
| Odysee | `read` classifies bare claim IDs, outpoints, transactions and hashes, including immutable `ao:` forms. The `odysee/` namespace serves claim and channel lookups, streams, outpoints, transactions, descriptors, blobs, ranged media, display metadata and discovery. `list` returns claim IDs or outpoints for a channel. | The facade verifies and narrows evidence and writes to local scope. It warms live maps in the configured local store or local scope, linking only bare outpoints and their requested `ao:` form. |
| Claim output | `read` of `txid:nout` constructs claim, stream or channel evidence, optionally walking parent transactions. | Uses the transaction reader. |
| Transaction | `read` of a 64-digit hex txid returns transaction evidence. | Checks the optional local store first and links fetched evidence by txid. |
| Descriptor | `read` accepts bare SHA-384 and explicit descriptor paths under `lbry/` or `odysee/`. Only the bare form falls through on a parse miss. | Uses the blob reader. |
| Blob | `read` of a bare SHA-384 or a blob path under either prefix returns encrypted bytes with a commitment. | Rechecks local bytes, refetches if corrupt and links by hash in the optional local store. |

None implements match. The old type and resolve functions have no callers
in the pinned store API. The facade's lifecycle functions do nothing and
its mutation functions refuse writes. The adapter owns start, stop and
scope. The read access group includes list and match.

## Options and decision

Five devices would require five trusted implementations and repeat the
shared dependencies. Putting reads on the verifier would make peers load
the legacy HTTP client just to check evidence. Use one `odysee-store@1.0`
device with `read` and `list`, and keep `lbry@1.0` as the single verifier.
Move the shared LBRY helpers to Forge libraries. Each archive then has
private, renamed copies built from the same sources. The cost is a larger
store archive. Direct calls to another archive's helper module would work
only with application beams on the node's code path.

## Separate design review

The first proposal used one store entry. Reviewing `hb_store:do_call_function/5`
changed that choice. The facade already recognizes bare hashes as blobs,
but a miss or error can reach another source. Explicit descriptor aliases
also reach the lower entries. Keep five bases of the same device, selected
by `source`, so the kernel still handles fallthrough, retries and error
precedence, and each source can still have its own options. Only the
facade lists. The adapter removes all bases of its device from the options
during a call. Internal reads use private helpers, as the old stores did.

The first build carried the upstream store sources and tests from
2ef834121 and 25f61ee78. The stock build removes that patch entirely.

## Trust

Trust in executable archives comes from the operator's preload index or
device trust configuration. Separately, `trusted: true` lets path reads and
lists through. The adapter returns what the device says without requiring
a matching AO ID or filtering the answer. Only enable this for a source
implementation the operator trusts.

The transaction reader recomputes the reversed double SHA-256. The codec
parses the output and derives create IDs, channel keys and descriptor hashes.
Updates without complete verified ancestry retain an asserted claim ID.
The stream route verifies a signed envelope against embedded channel evidence
and binds its channel ID before attaching an attestation. A generic outpoint
read alone does not promise that attestation. Unsigned streams can be served.
Descriptors and encrypted blobs are checked by SHA-384, and descriptors are
parsed before reassembly. Media bytes are derived from these inputs.
Discovery, display metadata and name currentness remain source assertions.
A canonical header chain, inclusion and ClaimTrie proofs would be needed to
establish currentness independently. This change adds no verification.

## Stock v0.11.1 supersedes the adapter deployment

The node must run without kernel changes. Keep the same Forge devices and
the same evidence constructors. Remove the proposed patch from this build
and inherit HyperBEAM's store and match index. This restores native and
Arweave ID reads. A seed now runs the same kernel as a serving node.

Use `/~odysee-store@1.0/read?read=<encoded-key>` for legacy evidence and
`/~odysee-store@1.0/list?list=<encoded-key>` for channel listings. Both use
the facade by default. Retaining the existing key grammar keeps URI escaping,
bare-key classification, discovery POSTs and error handling in one place.
Separate per-kind evidence keys would duplicate that dispatcher. Keep
`lbry@1.0` a verifier. For whole encrypted blobs and descriptor JSON expose
the existing checked bytes directly via `blob` and `descriptor` with a
`hash` argument. The bridge remains until browser decryption replaces it.

The caller survey found legacy reads in browser hydration, playback and
debug URLs, the manifest materializer, development web helpers and the
homepage Lua computation. A second pass separated native IDs and linked
messages from source lookups. Use stock `cache@1.0/read` for those exact
IDs, including warmed commitment IDs. Search reads linked submessages,
analytics reads its own records and the file view importer queries totals
through its own client. None of those three fetches claim evidence through
the store stack.

### Implementation review

Three checks changed the implementation. The frontend's general ID test
also accepts hex txids and SHA-384 hashes. Only a 43-character AO ID
uses the cache route. A live list request returned numbered keys and
accepted `page-size`, so the development web helper decodes those keys.
Finally, running a descriptor alias through the facade warmed its
commitment a second time, replacing stream evidence at the same native
ID in the fixed sequence. Send `lbry/` aliases to their original readers.
That preserves the old write behavior. A later descriptor read can still
change the evidence selected by the shared ID. The codec is unchanged.

### If the adapter lands upstream

An operator could append these five bases to the stock stores. Each would
use the upstream `hb_store_device` module. This is a future option only.
The path trust described above applies only to that configuration.

```erlang
Adapter = hb_store_device,
[
    #{
        <<"store-module">> => Adapter,
        <<"device">> => <<"odysee-store@1.0">>,
        <<"source">> => Source,
        <<"scope">> => remote,
        <<"access">> => [<<"read">>],
        <<"trusted">> => true
    }
 ||
    Source <- [
        <<"odysee">>, <<"claim-output">>, <<"transaction">>,
        <<"descriptor">>, <<"blob">>
    ]
].
```
