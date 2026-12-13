# Historical write pipeline

Superseded by [stock writes](stock-writes.md). The application no longer
changes the request pipeline to return or persist signed IDs.

## Found along the way (fixed frontend-side)

- `target` is reserved at the HB HTTP layer (hook dispatch key, ANS-104
  base field): requests carrying it 500. The native comment/control
  schema now uses `claim-id` / `target-id`. Signature payloads are
  unchanged (the serializer's `target` label fills from `claim-id`).
- Header-encoded flat messages mojibake non-ASCII text (browsers decode
  headers as latin-1): `responseHeadersObject` reinterprets high-byte
  values as UTF-8, fail-open.
- `name:<43-char-id>` URIs (the post-publish redirect shape) now resolve
  through the immutable route.
- The upload index step targeted the dropped `~odysee-upload@1.0`
  device; it is now a plain committed native message (the comment
  pattern), then read back through the verified resolver so the published
  claim carries the node-checked committer and channel attribution.

## Deliberately out of scope

Upload **edit/delete** are append-only revision chains over the generic
`message@1.0/commit` path, mirroring comments (`ui/util/nativeUploadRevisions.ts`):
an edit appends a metadata revision, a delete appends a tombstone, and the
root id stays the claim id so URLs never change. The UI's upload form and
comment box remain login-gated (stock Odysee behavior;
`Lbry.channel_sign` needs a real account + channel), so those surfaces were
verified to the gate and the underlying native writes verified from the
browser context directly.
