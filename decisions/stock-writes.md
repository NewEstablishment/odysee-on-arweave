# Signed writes on stock HyperBEAM v0.11.1

## Acceptance and plan

A static page must learn the exact signed ID of each stored message. The
same browser must own the same records after a node restart, without an
operator keeping its key. Both a manifest URL and a named root must work.
Keep the generic match index, exact verification and append-only records.

Compare the node at candidate 1f94232 with the pinned dependency at acb90b14
after reverting all four changes. Use a local manifest, fresh wallets,
a read-only search proxy, a plain host and a local name for the same manifest.
Try the stock cookie hook, direct wallet operations and verified inbound
writes. Check IDs against cache reads, the selected committer and discovery.
Prefer a single request if it meets all of those conditions. Check reference
operations against the exact signed record even when its value is unavailable.
