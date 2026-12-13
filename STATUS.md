# Wallet signers

Work on `feat/wallet-signers`, starting at `9fe4b3d`. Stock v0.11.1 only.
Use private loopback clients, ports 19300–19319, disposable wallets generated
during the run, and a non-dispatching local queue. No public writes or pushes.

- [x] Survey native and payment paths, wallet APIs and connector origins.
- [x] Base check (six warnings), TypeScript and static-manifest (15 passed).
- [x] Stock HTTP and ANS-104 probes including signers, query and exact bytes.
- [x] Capture the base Gateway browser behavior. Record design and review.
- [ ] Implement signer selection, account ownership and all specified writes.
- [ ] Run Chromium against the stock node with both identities, compare
      builds, verify stored comments and uploads and document manual checks.
- [ ] Remove temporary identities and stop all private listeners.

The worktree dependency has local patches. The first wire probes used the
clean v0.11.1 build. Its source directory disappeared during testing.
Pivoting from the shared build to a private build because that path vanished.
Compile the unmodified release sources from the tag in scratch and reuse the
stock preloaded device store copied at launch. The scratch folder is
`agent-wallets/candidate`.
