# PermawebOS wallet harness

Drives the real PermawebOS wallet in Playwright's Chromium, in two forms:

- **extension**: the unpacked MV3 extension, injected into a plain local page;
- **web**: the hosted web wallet, embedded in that page through `@permawebos/web-wallet`
  (`createWebWalletClientProvider({ walletUrl })` and `attachFrame`), on a different site from the page.

Each form gets a fresh profile and a new RSA key, set up through the wallet's own screens. The checks then run
against a local bundler and gateway that record what they receive.

## Running

Build PermawebOS first. `PERMAWEBOS_DIR` names its checkout; by default, `permawebos` beside this repository.

```sh
npm --prefix "$PERMAWEBOS_DIR" run build:extension   # the extension and the web-wallet SDK
pnpm test:wallet-permawebos                            # both forms, from odysee-frontend
node tests/e2e/wallet/permawebos.smoke.mjs --only=web --check-dev-server --headed
```

| Flag                 | Effect                                                                  |
| -------------------- | ----------------------------------------------------------------------- |
| `--only=extension`   | One form only (`extension` or `web`).                                   |
| `--headed`           | Shows the browser. Headless is the default.                             |
| `--check-dev-server` | Also checks that `npm run dev:web` serves the approval window's script. |

Evidence (screenshots, signed items as `.ans104`, `summary.json`) goes to `$WALLET_E2E_EVIDENCE/<timestamp>/`, by
default `test-results/wallet-e2e/<timestamp>/`. The script exits non-zero if any step fails.

The web form builds the hosted wallet each run (`npm run build:web`'s command, with
`VITE_WEB_WALLET_ALLOWED_ORIGINS` set to the page) into a temporary directory, and serves it with the headers of
`docs/integration/wallet-security-headers.example`. It does not use the dev server: under `vite --config
platforms/web/common/vite.config.ts` the approval window's script, `../../extension/apps/approval/main.tsx`
(`platforms/web/common/html/approval.html:15`), is above the dev root and returns 404, so the window is blank and
nothing can be approved. `--check-dev-server` records that.

## Ports

Everything listens on loopback and stops when the run ends, including on Ctrl-C.

| Port  | What                                                                         |
| ----- | ---------------------------------------------------------------------------- |
| 19760 | The test page, `http://localhost:19760` (`client/`), the SDK and arweave-js. |
| 19761 | Bundler sink, set as the wallet's Bundler URL.                               |
| 19762 | Gateway sink, set as the wallet's gateway and the page's arweave-js gateway. |
| 19763 | Hosted wallet, `http://127.0.0.1:19763`: a different site from the page.     |

Any request the browser makes off loopback, the extension's service worker included, is aborted and listed in
`summary.json` under `offLoopback`. Nothing reaches arweave.net or any other public host.

## Steps

Each step runs from a click on the page, as an app's calls do. The popup blocker is on, as in a normal browser
(Playwright turns it off by default).

| Step | Proves                                                                                                                                                                                                                                                                                                                                                     | Does not prove                                                                                   |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| a    | `connect` asks once, in the wallet's window, showing the page's origin, the app name and the wallet's address; afterwards the address, public key and permissions are the ones set up.                                                                                                                                                                     | Anything about a wallet that is locked when the app connects.                                    |
| b    | `signDataItem` and a 2-item `batchSignDataItem` open no window; each item verifies on its own, is owned by the wallet's key and keeps its tags.                                                                                                                                                                                                            | Signing while locked, or with "Ask" as the signing mode.                                         |
| c    | `dispatch` of an arweave-js transaction whose data is a 2-item ANS-104 bundle opens no window, returns `{ id, type: 'BUNDLED' }`, and the bundler receives one item, at `/v1/tx` after a 404 for `/~meta@1.0/info/address`, signed by the wallet, whose data unpacks to the same two items.                                                                | The HyperBEAM bundler route, or any real bundler.                                                |
| d    | `importKey('0x' + hex)` of a new secp256k1 key asks in the wallet's window, showing the origin, name and address; the key becomes active; `signDataItem` then makes a type-3 item that verifies against it. Importing a key the wallet holds, secp256k1 or RSA, asks nothing, opens no window, and makes it active.                                        | RSA keys new to the wallet (only an RSA key it holds is imported).                               |
| e    | ECIES-secp256k1 `encrypt` and `decrypt` both ways (checked against the integration guide's scheme, written here independently), a wrong label refused, the fixed vector decrypted with its key imported, and RSA-OAEP (SHA-256, `permawebos:dapp-oaep:v1:` label prefix) both ways.                                                                        | Decryption sessions or "Ask" for decryption.                                                     |
| f    | A dispatch with a target and quantity never reaches the bundler: one within the default auto-sign budget (1000 winston) and one over it (2 AR), each rejected if asked. The extension follows the user's transfer settings (by default it sends the first to the gateway sink without asking, and asks for the second); the embedded wallet asks for both. | That a key with funds is refused; the key has none, and the gateway sink reports a balance of 0. |

Step d also makes calls from a timer, with no click behind them, and records what happened. Steps d and e make more
requests with a window than the hosted wallet allows in a minute; a call refused for that is made again after a
minute, and `summary.json` lists it under `rateLimited`.

## Findings

When the wallet does something other than what it is described to do, the step fails and `summary.json` lists a
finding with the behaviour seen and the PermawebOS source it comes from. `observations` lists what the harness saw
that it cannot call wrong, such as the embedded wallet still showing its welcome screen after a wallet is set up in
its window (headless only).

## Odysee on a node

`odysee.e2e.mjs` runs the same wallets against the Odysee page itself, served from a node's manifest:

```sh
pnpm test:wallet-odysee --page=http://127.0.0.1:19545/<manifest ID>/ [--wallet=<hosted wallet URL>]
  [--steps=1,2,3,4,5] [--no-video] [--hours=<hour>,...] [--only=extension,web] [--headed]
```

Each wallet runs with a fresh profile, key and channel: the extension, then the hosted wallet embedded with
`?web-wallet=http://localhost:19763/`, a different site from the page, or with `--wallet`'s, already serving the
page's origin. Steps 1 to 3 always run; `--steps` picks the others, and `--no-video` loads no media and plays nothing
(step 1 opens the legacy video's page; step 4 does not run).

The page may be on a gateway, for example `https://arweave.net/<manifest ID>/?hb-node=http://127.0.0.1:19545`: the
node is its `hb-node`, the wallet's parameter is joined with `&`, and the page is served from the manifest's own
subdomain, which is granted Chrome's local network access to reach the node, the wallet and the sinks. Only the page's
own requests to the gateway are let through; the wallet's stay blocked, and the gateway's first 429 stops the run.
`summary.json` records the home page's hour at the start and the end, and the hours the page asked for. With `--hours`
the page may ask the node only for those hours, whose home pages are computed: the browser refuses any other, which
would start a computation, and lists it. If that leaves the page no hour, step 1 records its "temporarily
unavailable" message instead of requiring claims.

The page has no control that opens the embedded wallet, and the wallet's bundler defaults to `https://up.arweave.net`,
so before sign-up the harness calls the SDK's `open()` on the page's provider and sets the wallet up in its own
window. The legacy video is paused after each visit: the page plays the next claim when one ends.

Playwright's own calls into a page (locators, `evaluate`, screenshots, and the answer to an `exposeBinding` call)
count as the user's activation for 5 s, and the web wallet opens a window only with one. So the page reports to the
harness through its console, no locator wait outlives its step, and after a load the harness reads the page only
through CDP until the wallet has been quiet for 8 s, as a user who is only looking would. `summary.json` records when
the page had activation and every window it opened.

Evidence goes to `$ODYSEE_E2E_EVIDENCE/<timestamp>/<mode>/`: a screenshot per step and per wallet window (a window
that closes by itself is kept as soon as it shows anything), the page's text when a step fails, and `requests.json`
(every request with its method, URL, status, and whether the page or the wallet made it). `summary.json`, one level
up, has each step's checks, the windows, the page's console errors, and the wallet's protocol messages (methods, item
counts and sizes, outcomes and hints, not data), from which it gives each upload's signing calls and times and the
busiest minute of wallet requests.

| Step | Checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | The home page shows claims; a search finds results; the first result from a channel, a legacy video, plays.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 2    | Sign-up offers no Gateway or cookie wallet, selects the wallet in use, and asks the wallet to connect once; the account menu names the new channel.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 3    | Profile title and bio, a comment, a like, a follow, a new playlist holding the video, and the 24-hour clock (an encrypted preference). For each: no wallet window, except one to unlock the web wallet; each signed item stored by exactly one POST to `~ans104@1.0/deserialize&cache-control=no-cache,store`, signed by the account; nothing to `~relay`, `~secret` or `~message@1.0/commit`; one dispatch to the bundler sink, unpacking to the stored items; shown at once. Then, after a reload: the web wallet is locked, the page says so and opens no window; Unlock asks for the password and to connect (the windows are recorded); every write is still there, the encrypted preference and the private playlist included. |
| 4    | A typical 4 s clip of about 500 KB and a 30 s clip of about 11 MB: every piece stored once, by the video route, signed by the account and not dispatched; the playlist item and reference dispatched; no wallet window. After a reload both play, and the long one plays on from 20 s.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 5    | No request from the page to arweave.net or another public bundler; no cookies sent; no `credentials: include` from the page; no `secret-` or `wallet-` cookie. The wallet's own requests to public hosts, before and after its setup (for the extension, once its background has stored the gateway), are listed and blocked.                                                                                                                                                                                                                                                                                                                                                                                                        |

A step in which the web wallet refuses a request over its rate limit fails, with that as its cause.

## Legacy account migration

`migration.e2e.mjs` moves a legacy Odysee account into the real wallets, against a running migration environment
(`AGENTS.md`, "Legacy account migration"): the test node with the fixture's channels, serving a production build of
the page from its manifest, and the legacy API stand-in.

```sh
node tests/e2e/wallet/migration.e2e.mjs --fixture=<legacy fixture> --page=http://127.0.0.1:19650/<manifest ID>/
  [--standin=http://127.0.0.1:19651] [--wallet=<hosted wallet URL>] [--only=extension,web] [--headed]
```

Each wallet gets fresh profiles and its own key. With the fixture's session cookie the page offers the move; the
harness gives the wallet password, chooses `@legacy-main` and answers each wallet window as a user would (a new web
wallet user sets one up from `connect()` on a click first). It then checks that the page is signed in as the channel,
that the wallet holds the three channel keys with the channel's address active, that each recovery kit holds its
channel's key (public keys compared; no key is printed or saved), that a profile edit and a comment are the channel's
items, stored and dispatched to the bundler sink, and that both survive a reload (the web wallet is unlocked first).
An encrypted preference (the 24-hour clock) is saved as the channel and is there after a reload. Every decrypt the page
asks of the wallet is counted: none may be refused, and the page may show no "Invalid decryption options" or "Failed to
synchronize settings", a toast included ("Unable to load your saved preferences" is recorded as a finding). In a new
profile, a beta Gateway Wallet (`~secret@1.0/generate?persist=client`) and its channel, written with the key the node
exports, are moved the same way, from the account the beta saved (`hyperbeam-account`, with no wallet). No page request
may leave the machine, and the stand-in may get only the two migration calls.

The page is loaded as served. Its production build has no modules to import, so the harness reaches the embedded web
wallet through the provider the page hands its frame. The hosted wallet is `--wallet`'s, already serving the page's
origin, or one the harness builds.

The fixture node holds channels and no video, so the comment goes on the channel's discussion. Evidence goes to
`$MIGRATION_E2E_EVIDENCE/<timestamp>/<mode>/` (default `test-results/migration-e2e/`): a screenshot per step and per
wallet window, `requests.json`, and `summary.json` one level up with each step's checks, the windows, the findings,
and the wallet's protocol messages.

## Not covered

- Creating a wallet ("Create a wallet"): setup imports a key file.
- Firefox, Safari and the mobile and desktop builds.
- The hosted wallet in a headed browser, where focus events are real.
- A real bundler, HyperBEAM node or gateway, and real funds.
