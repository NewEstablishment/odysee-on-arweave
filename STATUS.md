# Homepage computation on stock v0.11.1

Tested on feat/homepage-compute against 9abe9a5. The [decision and review](decisions/homepage-compute.md)
explain the two input IDs, signature verification, storage and failure handling.
[DEPLOY.md](odysee-frontend/DEPLOY.md) covers local publication and the separate
operator action for Arweave. No public publication was performed.

## Chromium evidence

The private base node used its old HTTP options with automatic homepage work
disabled to bound legacy reads. The branch used the new HTTP options. Search
went through a read-only proxy. The three node ports were 19420–19422, the
test port was 19438 and the proxies used 19429 and 19439. All were stopped.

The final local build requested the two paths below once each per navigation.
No name lookup or structured homepage query appeared. Six of the 17 category
selections changed between the two hours. The rendered Artists and Comedy
links each matched all 12 signed IDs in order.

```text
/(R3tAudfXGVOR7Q_6ZKXU3msfj6g2mftYnSm-MFNhidk~lua@5.3a/homepage&language=en&hour+integer=499201)
/(R3tAudfXGVOR7Q_6ZKXU3msfj6g2mftYnSm-MFNhidk~lua@5.3a/homepage&language=en&hour+integer=499200)
```

| State | Observed from navigation |
| --- | --- |
| Neither stored | Loading text and spinner at 4.50 s. Previous rows at 134.91 s. Current selection at 136.58 s. |
| Previous stored | Restored the genuine previous entry into a fresh lookup store. Confirmed previous hit and current miss. Rows at 1.54 s, current selection at 106.80 s. One compute write. |
| Both stored | Three independent loads showed the current selection in 2.25, 1.65 and 1.33 s. No regression to the older hour. |

Ten cold executions total. The first publication exercised a previous fill,
a shared transport failure, the healthy retry, two hours on an empty node
and a shared missing-channel result. After aligning ANS-104 data fields,
one operator-signed run missed a featured channel and correctly refused
storage. The final local build computed both hours from empty and repeated
the mixed case. Both bodies matched the empty-node run byte for byte.

In separate ten-browser runs a featured lookup returning 404 gave ten
incomplete, non-storable responses. A 503 escaped stock Lua encoding as
HTTP 500. Every page kept the previous complete rows. The next healthy
request after the 500 computed successfully.

## Freshness and checks

| Probe | Base and branch |
| --- | --- |
| POST `/~odysee-preference@1.0/owner` | Alternating absent and present cookies returned 401, 200, 401, 200. |
| POST `//id?committers=all&%21` and `/~query@1.0/only` | Identical comment and upload queries went from no match to the new ID. Full file readback and Chromium SVG rendering passed. |
| POST `/~analytics@1.0/count` | Same subject changed from 0 to 1 after 30 active seconds of engagement. |
| POST `/~search@1.0/query` | Arweave, TechHut, Arweave returned A, B, A. The shared index was never written. |
| Browser | Created a disposable cookie identity, searched, played the same video, commented and followed a native test channel. Comment and follow survived reload. |

Of 1,482 same-origin requests in the branch lifecycle, none requested storage.
Only the eight hourly replies across four navigations granted it. The two
unique hour keys were present in the attested store. The other eleven
sampled computation keys were absent. Explicit `cache-control=store` on
`/(<ID>~lua@5.3a/id&committers=none&cache-control=store)` gave zero writes
on base and one on branch. The no-store form had no entry. No page opt-out
was needed. Signed writes and verified source warming remain separate.

The device test passed 2/2 on base and 1/1 on branch after deleting the old
module. Both TypeScript runs passed and both checks found six warnings and
zero errors. Static manifest tests passed 15/15 and 16/16. Homepage tests
passed 8/8 and 11/11. The branch rejected either missing input and an injected
node URL. Both cookie suites passed comments, subscriptions and reactions.

Both versions failed the upload smoke range assertion with 200 instead of 206,
returned 502 missing_node_wallet for historical view counts and showed
settings sync and JSON parsing errors. No live search indexing or permanent
publication was tested. The private run's logs and screenshots are in the
agent-homepage-build scratch directory.
