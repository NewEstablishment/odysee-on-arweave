# Legacy read comparison against 38daba5

The branch and the isolated kernel each matched **43 of 44** raw bodies
and **44 of 44** status codes and content header sets. The first response
had a different node signature. The same eight distinct EUnit tests fail
on both revisions. Two of those failures concern native verification.

## Nodes and data

OTP 28.5, HyperBEAM v0.11.1 (`acb90b1419a427543cd46a1f4c05dd45a20b6801`).
The base used its four existing kernel proposals. The candidate added
the [adapter](../patches/hb-store-device.patch). Both ran with private
local stores, separate generated node identities and the usual Forge preload.
The candidate omitted the application ebin directory.

For a third node, a separate kernel build had only the adapter proposal.
Its four changed store files compared byte for byte with 25f61ee78.
Forge preloaded 74 kernel devices plus `odysee-store@1.0` and `lbry@1.0`
as in the [seed instructions](node-operators.md#seed-node). The application
was absent from the build's library directory. The VM reported the
application modules missing before boot, then loaded both archives as
`_hb_device_*` modules from the index. The candidate and isolated node
loaded the same two module names. No publisher or gateway was involved.

All three omitted the homepage startup job and used a closed search
endpoint. The isolated kernel also omitted the search and reply-ID hooks.
The public SDK uses JSON-RPC POST. With public traffic restricted to GET,
a loopback HTTP server supplied the SDK response shape from Chainquery
rows and served captured CDN bytes. Seven transactions were reconstructed
from ordered inputs and outputs, version and lock time. Every reversed
double SHA-256 matched its txid. Five descriptors and two encrypted final
blobs matched their SHA-384. Public collection was paced below two GETs
per second. No store fixtures were used in the HTTP comparison.

## HTTP matrix

One GET per input per node, in the order below. Inputs 1–41 use
`/~cache@1.0/read?read=<percent-encoded key>`. Inputs 42–44 use `/<key>`.
Append `accept-bundle=true` as a query parameter and send
`Accept: application/json`, except for 38–39, which omit that parameter
and send `Accept: */*`. Those two carry bytes in headers. Input 35
returned a multipart body.

| Inputs | Read | Status | Branch bodies equal | Kernel bodies equal |
| --- | --- | --- | --- | --- |
| 1–6 | Outpoint, including a channel | 200 | 5/6 | 5/6 |
| 7–11 | Claim ID | 200 | 5/5 | 5/5 |
| 12–13 | Channel by ID, both forms | 200 | 2/2 | 2/2 |
| 14–18 | Stream by outpoint | 200 | 5/5 | 5/5 |
| 19–25 | Transaction | 200 | 7/7 | 7/7 |
| 26–30 | Descriptor | 200 | 5/5 | 5/5 |
| 31–32 | Blob | 200 | 2/2 | 2/2 |
| 33–35 | Claim output, metadata, discovery | 200 | 3/3 | 3/3 |
| 36–37 | LBRY descriptor and blob paths | 200 | 2/2 | 2/2 |
| 38–39 | Transaction and descriptor as headers | 200 | 2/2 | 2/2 |
| 40 | Missing | 404 | 1/1 | 1/1 |
| 41 | Malformed | 400 | 1/1 | 1/1 |
| 42–44 | Direct commitment IDs | 200 | 3/3 | 3/3 |

Input 1 used normal response signing. Removing only the RSA-PSS
`httpsig@1.0` commitment (committed keys exactly `["hashpath"]`) left
byte-identical JSON. Each node had its own signing identity and PSS salt.
The remaining inputs ran with `force-signed` switched off in the running
test nodes. No product setting changed. The only header difference was
`Date` from serving requests at different times, 28 times on the branch and
42 on the isolated kernel. Content lengths, types, boundaries, payload
headers, `signature` and `signature-input` all matched when present.

The cache paths can return only transport commitments. For example,
38–39 exposed an HMAC. Direct IDs 42–44 returned native `lbry@1.0`
transaction, stream and blob commitments. The ID derived from the first
descriptor hash returned stream evidence on all three nodes. Stream and
descriptor commitments can use the same native hash. Do not infer the
evidence kind from that hash alone.

Separately, direct `hb_store` calls on the base and isolated kernel
selected each of the five entries alone. Reads used an `ao:` txid,
a bare outpoint, a bare transaction ID, a bare descriptor hash and a
bare blob hash. Each message had a commitment and passed
`hb_message:verify(Msg, all, Opts)`. Channel `claims` and `claim-outputs`
lists each returned five items. The seven results compared byte for byte
after deterministic Erlang term encoding.

## Device tests

Run `HB_PORT=<private-port> rebar3 device test -m <selection>`. The first
six modules in each selection below form the focused suite. The wider
run includes all listed modules. Counts are EUnit summaries.

| Selection | Base passed / failed / skipped | Branch passed / failed / skipped |
| --- | --- | --- |
| Sources and bridge | 54 / 1 / 0 | 54 / 1 / 0 |
| Plus node, codec, libraries and client | 238 / 10 / 0 | 374 / 13 / 0 |

Base selection

```text
hb_store_odysee,hb_store_lbry_claim_output,hb_store_lbry_transaction,hb_store_lbry_stream_descriptor,hb_store_lbry_blob,hb_odysee_bridge,hb_odysee_node,hb_lbry_codec_test,dev_lbry,dev_lbry_ancestry,dev_lbry_attestation,dev_lbry_claim_proto,dev_lbry_commitment,dev_lbry_stream_descriptor,dev_lbry_tx,lib_odysee_client
```

Branch selection

```text
dev_odysee_store,dev_odysee_store_claim_output,dev_odysee_store_transaction,dev_odysee_store_descriptor,dev_odysee_store_blob,dev_odysee_store_bridge,hb_odysee_node,hb_lbry_codec_test,dev_lbry,lib_lbry_ancestry,lib_lbry_attestation,lib_lbry_claim_proto,lib_lbry_commitment,lib_lbry_stream_descriptor,lib_lbry_tx,lib_odysee_client
```

The wider selection executes source modules and archive-private copies.
The branch adds a packaged copy of the store tests and a second archive
containing the shared LBRY libraries. The new JSON store config test passed.

- Both focused runs got 404 in
  `direct_hash_http_get_exposes_native_signature_input_test` before checking
  the native signature header. The wider run counts this once on base and
  twice on the branch.
- `dropped_stream_commitment_fails_claim_verification_test` and
  `attestation_commitment_rejects_tampered_channel_params_test` expected
  false and got true. Each runs twice on base and three times on the branch.
  These failures limit what can be claimed about verification.
- Five node tests failed once each on both builds. They cover blob
  addressability, transaction serving, the error shape for tampered bytes,
  uploaded video ownership and channel listing.

## Timing

Microseconds per `hb_store:read/3`, excluding startup and warmup.
Each cell gives the three round means and their **median**. The order
was base then branch, branch then base, base then branch. A miss uses
an unknown path with no network. The descriptor case reads captured
descriptor bytes through the existing fixture option and runs the hash
and parse checks each time. The last case uses the normal local LMDB
cache populated by the loopback blob source. Each timed result was
checked against its warmup result.

| VM lifetime | Work per round | Base | Branch |
| --- | --- | --- | --- |
| Kept warm | One facade miss × 200,000 | 0.304, 0.296, 0.492 · **0.304** | 1.476, 1.438, 1.440 · **1.440** |
| Kept warm | Miss across five sources × 40,000 | 1.451, 1.360, 2.734 · **1.451** | 7.615, 7.098, 7.538 · **7.538** |
| Kept warm | Descriptor in memory × 10,000 | 40.356, 43.348, 87.284 · **43.348** | 40.440, 40.889, 45.684 · **40.889** |
| Kept warm | Cached descriptor × 1,500 | 1768.932, 1861.847, 2581.803 · **1861.847** | 1491.899, 2541.141, 951.695 · **1491.899** |
| Fresh per round | One facade miss × 50,000 | 0.498, 0.296, 0.317 · **0.317** | 1.408, 2.209, 1.453 · **1.453** |
| Fresh per round | Miss across five sources × 10,000 | 1.798, 1.263, 1.221 · **1.263** | 7.230, 7.156, 7.282 · **7.230** |
| Fresh per round | Descriptor in memory × 5,000 | 73.168, 38.836, 41.156 · **41.156** | 40.041, 41.164, 39.844 · **40.041** |
| Fresh per round | Cached descriptor × 500 | 1960.786, 1105.926, 1021.680 · **1105.926** | 2307.014, 1995.798, 2441.720 · **2307.014** |

The most repeatable difference was an extra 1.1 µs per facade miss.
The cached descriptor medians reversed order between runs. These
measurements do not establish a cache speedup or a stable cache penalty.

## Fixed inputs

The last column is the first 16 base64url characters of the baseline
SHA-256 body digest. The comparison used the complete bodies and headers.
The signed control's digest depends on the test key and salt.

```text
01 odysee/outpoint/51d3cd6a27420addb648347410233931b862ab52660c1dba58806b5b0f38a460/0 kgBOD-ifvLs45tyI
02 odysee/outpoint/3c99f2b20eea3276b4c1e42b7cc38bf216ac14983703257c1715c729c7fa0fa9/0 G0DHNP-9rwlx5m3C
03 odysee/outpoint/46da0ca735fd62bd11e93e06445f0f5a45f5eded556c01f7ec7972b861433a3d/0 1ScE7r8YRXVL1u3_
04 odysee/outpoint/f422c064a840d34960774a10dba6fd612a3914643be862c778447aeffd18caea/0 SvIrVkabcAgirck_
05 odysee/outpoint/333b8d07d5f02a2557228f1828e7249cd3772d6fa2584843dd79d45f20f0dd45/0 T1_av0eR_QNOk8lF
06 odysee/outpoint/e6ec5e793df17162d005bd1953681474d63e3bcee1c076fac8bf289bb6028b3e/0 DiUfdAo-rQbxtyfO
07 odysee/claim-id/9cc7f0e3de8db3b2ffd6dc0b4f1a0f0ca48a6b49 G-jfhzfPcCZ_6fu1
08 odysee/claim-id/8a8aa09248c3300513779c1d6bbbc81f5881253e Fx90UIDyDQEsWWR0
09 odysee/claim-id/3da91ed4e017684beab49c142b2e953724614246 UEZWO-uMFW6c8m7q
10 odysee/claim-id/b718bd9d32acbb4e9679cc210f44fb9108eba601 vTrn1L_2G3XSMJXE
11 odysee/claim-id/ff65672ead60fafdbf7e34aacf22bff7986507dd ebK05IZJVgKGA_mQ
12 odysee/channel/585d54c7b82fd92043ed583c5aea18a9547028aa DiUfdAo-rQbxtyfO
13 odysee/channel-id/585d54c7b82fd92043ed583c5aea18a9547028aa DiUfdAo-rQbxtyfO
14 odysee/stream-id/51d3cd6a27420addb648347410233931b862ab52660c1dba58806b5b0f38a460:0 G-jfhzfPcCZ_6fu1
15 odysee/stream-id/3c99f2b20eea3276b4c1e42b7cc38bf216ac14983703257c1715c729c7fa0fa9:0 Fx90UIDyDQEsWWR0
16 odysee/stream-id/46da0ca735fd62bd11e93e06445f0f5a45f5eded556c01f7ec7972b861433a3d:0 UEZWO-uMFW6c8m7q
17 odysee/stream-id/f422c064a840d34960774a10dba6fd612a3914643be862c778447aeffd18caea:0 vTrn1L_2G3XSMJXE
18 odysee/stream-id/333b8d07d5f02a2557228f1828e7249cd3772d6fa2584843dd79d45f20f0dd45:0 ebK05IZJVgKGA_mQ
19 odysee/transaction/333b8d07d5f02a2557228f1828e7249cd3772d6fa2584843dd79d45f20f0dd45 FiGvv5agrbsRO4fq
20 odysee/transaction/3c99f2b20eea3276b4c1e42b7cc38bf216ac14983703257c1715c729c7fa0fa9 32H3m-PwflLUpg6V
21 odysee/transaction/46da0ca735fd62bd11e93e06445f0f5a45f5eded556c01f7ec7972b861433a3d uYK0Cwn-wvnr5iNw
22 odysee/transaction/51d3cd6a27420addb648347410233931b862ab52660c1dba58806b5b0f38a460 F0b_F323hkoXLWjl
23 odysee/transaction/e6ec5e793df17162d005bd1953681474d63e3bcee1c076fac8bf289bb6028b3e eDtmQ3LWXgQlUovl
24 odysee/transaction/f422c064a840d34960774a10dba6fd612a3914643be862c778447aeffd18caea jbawz_BwnGgYGkmi
25 odysee/transaction/fd74bb39e2118066f852e97899bae963b179bd2245dca3dcc6b1ff6d626d6188 F2TQ4SbBkxpmaI4o
26 odysee/descriptor/3da16b833f169c21caeb62ca66111227413f30f63c9d2f52f2a787643e086c334ee6949e05875cfe94a816aba02e492e z1xirJwN0LqAX94M
27 odysee/descriptor/fa184a589eaa28298a99e289b9cf1d3a9854cddfb56c96621ecca04f06145a38c5a3934001a0ffd921adc013550fc885 72pOZ_fYnoeP9reW
28 odysee/descriptor/f3ffe44cdf912b7827117e3861576c92e3bc5e2c4ed4a2ac53a6abbde007f4302bbde59d31d4979af8ed4a0bfa8ca360 PovHovCIN5pBF0kz
29 odysee/descriptor/0b8245a50907d4e3c18e7a0b9d8fbf7cd9ba733fa205cae82bcf2a143ec61ab9a3d9dab63e2c96a4010dd1e98430d5a2 YjhxmiJYU0x6ngH5
30 odysee/descriptor/8be5b404e9818aab9a16b87d3903582cb4587e52b06bac2abed6df17f607d434a632948f743eabdb72bd0203affee767 a1EtDUNprqG8gSu4
31 odysee/blob/c969d9b126498f5e71cbcfb906221f0acc8715bde5edca18094ac294b57e0dcf4538874714ea7c2e036945689da8d5e8 -z3iM4HG8yJg_OyS
32 odysee/blob/472e3c417069950e0133ca2becb041e74965fbb821869914748ad8113a1d266b4f9d5c7373ccdedb9676b3241c8fd170 ul0JCghmI70tadKF
33 odysee/claim-output/51d3cd6a27420addb648347410233931b862ab52660c1dba58806b5b0f38a460/0 hVi05a0n_KJJR-c5
34 odysee/claim-meta/3da91ed4e017684beab49c142b2e953724614246 PjVJt-qJxD80gECV
35 odysee/source-claims/{"claim_ids":["3da91ed4e017684beab49c142b2e953724614246"],"page_size":1} XTpfawKpV6e-McHJ
36 lbry/stream-descriptor/3da16b833f169c21caeb62ca66111227413f30f63c9d2f52f2a787643e086c334ee6949e05875cfe94a816aba02e492e VwGwoCT_3L6m4frk
37 lbry/blob/c969d9b126498f5e71cbcfb906221f0acc8715bde5edca18094ac294b57e0dcf4538874714ea7c2e036945689da8d5e8 -z3iM4HG8yJg_OyS
38 odysee/transaction/46da0ca735fd62bd11e93e06445f0f5a45f5eded556c01f7ec7972b861433a3d 47DEQpj8HBSa-_TI
39 odysee/descriptor/fa184a589eaa28298a99e289b9cf1d3a9854cddfb56c96621ecca04f06145a38c5a3934001a0ffd921adc013550fc885 47DEQpj8HBSa-_TI
40 odysee/missing-key -gh_IHfzmgEvTHek
41 odysee/outpoint/bad/0 qrRBZq0SKMwxJ3v1
42 UdPNaidCCt22SDR0ECM5Mbhiq1JmDB26WIBrWw84pGA a_hrW8eRdB2a70gP
43 RQqeA8EI7jTdET4aWxp3MGWsvbEl55DhMNl4ymEdl60 SummMk2XsPF1H1Vd
44 3WwDzSOagOu-Mo-rnRG5tpuKHflV27frDNpcqPyXpH4 J9X5UkVEhsRi_Vu6
```
