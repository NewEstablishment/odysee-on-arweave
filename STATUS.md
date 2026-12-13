# Wallet signers

Work on `feat/wallet-signers`, starting at `9fe4b3d`. Stock v0.11.1 only.
Use private loopback clients, ports 19300–19319, disposable wallets generated
during the run, and a non-dispatching local queue. No public writes or pushes.

- [x] Survey native and payment paths, wallet APIs and connector origins.
- [x] Base check (six warnings), TypeScript and static-manifest (15 passed).
- [x] Stock HTTP and ANS-104 probes including signers, query and exact bytes.
- [x] Capture the base Gateway browser behavior. Record design and review.
- [x] Implement signer selection, account ownership and all specified writes.
- [x] Run Chromium against the stock node with both identities, compare
      builds, verify stored comments and uploads and document manual checks.
- [x] Remove temporary identities and stop all private listeners.

The worktree dependency has local patches. The first wire probes used the
clean v0.11.1 build. Its source directory disappeared during testing.
Pivoting from the shared build to a private build because that path vanished.
Compiled the release sources from the tag in scratch with the stock
preloaded device store copied at launch. The scratch folder is
`agent-wallets/candidate`.

The [inventory](docs/wallet-inventory.md), [design and review](decisions/wallet-signers.md)
and [validation record](docs/wallet-validation.md) cover the candidate.
All four Chromium paths passed. Real wallets still need a manual check.
Gateway remains local. Two older cookie tests need application functionality
unavailable in the private stock setup. All test servers are stopped, the
sink received zero requests, and the disposable stores and keys were deleted.
The ignored candidate build remains under `odysee-frontend/web/dist/public`.

## Stock write merge with 37b91b2

The eleven conflicts are resolved in the working files. The lead owns
staging and committing this merge. The page uses one selected signer,
a client-held Gateway Wallet and cache device reads on both origins.
[Stock write evidence](decisions/stock-writes.md#selected-wallet-transport)
records the requests, signed IDs, signer checks and restart. The launcher
checks scored 9/12 on each host. Only the existing load, search and view
checks failed. The Gateway ANS-104 experiment changed one disposable
node's default codec. The application still uses HTTPSig for Gateway.
