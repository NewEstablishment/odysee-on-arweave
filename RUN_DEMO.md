# Odysee on HyperBEAM demo

This is the presentation runbook for the store-first Odysee prototype. The
product frontend is a static Arweave path manifest served directly by the same
HyperBEAM node that owns cookie identity, immutable reads, generic writes,
query, search, and playback. The SSR server is not part of the demo path.

## The story to tell

The shortest useful description is:

> Odysee now runs as a static manifest on HyperBEAM. Historical LBRY content
> enters through verifying source stores, while new accounts, uploads,
> comments, reactions, playlists, follows, moderation, and encrypted settings
> are signed append-only messages. Playback views use the node store.
> Discovery returns immutable locators and the UI hydrates
> exact objects separately.

The architectural points worth emphasizing are:

- The browser has one product data route: the manifest's HyperBEAM origin.
- The selected wallet signs native records. Gateway Wallet is the default.
- Search and query only discover locators. Exact committed messages remain the
  source of truth.
- Preferences are AES-256-GCM ciphertext at rest. A narrow authenticated
  device seals and opens them, while generic immutable snapshots and
  `reference@1.0` provide append-only history and stable identity.
- Historical transactions, claim outputs, descriptors, and blobs are checked
  against their native hashes before they are cached or served.
- The player reports a qualified play once, to `odysee-file@1.0`.

## Where a write goes

The selected wallet signs each metadata item, including HLS playlists.
The page posts the signed bytes to the node's `/~relay@1.0/call`, which
sends them to the configured bundler's `/~bundler@1.0/tx`. When the
returned `id` header matches the item ID, the page stores the same bytes
on the node through `/~ans104@1.0/deserialize&cache-control=no-cache,store`.
Only the local store can retry. A 402 stops the save. Video bytes and
disposable-key thumbnails stay on the serving node.

The bundler pays for L1 and sets its own allowance policy. Build the
legacy image with the [offline loader](scripts/search/README.md). Close
the builder before opening the image. For a local run start a separate
held bundler, then the app. The test bundler starts with an empty ledger.
The browser tests credit each signer before its first submission. A
manual signup needs credit too. Stop both nodes with their matching
commands.

The claim table comes from the claim export:
`scripts/build-claim-table.escript /absolute/path/to/claim-table RANGE.ndjson.gz...`
(see [LBRY units](docs/lbry-units.md#reads)).

```sh
export CANDIDATE_SEARCH_IMAGE=/absolute/path/to/legacy
export CANDIDATE_CLAIM_TABLE=/absolute/path/to/claim-table
scripts/candidate-bundler.sh start . 19541
CANDIDATE_BUNDLER_URL=http://127.0.0.1:19541 scripts/candidate.sh start . 19540
scripts/candidate.sh stop . 19540
scripts/candidate-bundler.sh stop . 19541
```

**The stock default publishes metadata publicly.** Set
`CANDIDATE_BUNDLER_URL=default` only for intentional public forwarding.
The launcher refuses an unset variable. Both launchers hold their local
queues to prevent third-party submissions to `~bundler@1.0` from spending
the node's AR during the demo. Forwarding remains enabled. Stock can still
dispatch at the count or size limit or after about 46 days. Keep test
keys unfunded and stop both nodes when finished. Direct node launches below
bypass the launcher guard. Set `bundler-ans104` in their configuration
for a private demo.

## Presentation preflight

Do this before the audience arrives. The checked-in demo configuration allows
10,000 requests/minute per IP so the roughly 1,000-asset cold manifest load does
not exhaust the stock bucket. Avoid unnecessary refresh loops all the same.

For a direct node start, set `CANDIDATE_SEARCH_IMAGE` as above. The
checked-in configuration alone indexes new writes. Adding the image
makes historical results available. Use either this procedure or the
launcher above and stop the held bundler on exit.

Package the runtime after a pull or device change. The preload includes the
legacy source device and LBRY verifier. Use stock v0.11.1. A Gateway
session survives a node restart with the same stores and browser cookies.

```sh
rebar3 compile
HB_PORT=18734 rebar3 device preload \
  --device-src src \
  --output-dir _build/device-local-store \
  --verbose
```

```sh
# Terminal 1. Point the node at the held local bundler and closed image.
# Keep the node stores and search-tail across restarts.
scripts/candidate-bundler.sh start . 19541
jq --arg image "$CANDIDATE_SEARCH_IMAGE" '
  .["bundler-ans104"] = "http://127.0.0.1:19541"
  | .["search-index-segments"] = [
      (.["search-index-store"] + {name:$image,"read-only":true})
    ]' config.json > _build/demo-config.json
HB_CONFIG=_build/demo-config.json \
HB_PRELOADED_STORE=_build/device-local-store \
rebar3 shell

# Run file:script("scripts/publish-homepage.script") in the live node.
# In Terminal 2 export the two printed assignments before publishing.
cd odysee-frontend
export HOMEPAGE_SCRIPT_ID='<script-id>'
export HOMEPAGE_PLAN_ID='<plan-id>'
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 \
pnpm run publish:manifest
```

Copy the printed manifest ID into the ignored root `.demo-manifest` file. The
presentation URL is:

```text
http://127.0.0.1:18801/<MANIFEST-ID>/#/
```

Confirm the stack and published entry page:

```sh
curl -fsS -H 'accept: application/json' -H 'accept-bundle: true' \
  'http://127.0.0.1:18801/~search-index@1.0/query?type=stream&limit=1' | jq -e '.ids | length == 1'
curl -I http://127.0.0.1:18801/~meta@1.0/info
curl -I "http://127.0.0.1:18801/$(tr -d '\n' < .demo-manifest)/"
```

Open the manifest once, verify that the homepage tiles appear, and leave that
tab open. Have one short MP4 ready if you want to perform a fresh upload.

## Recommended eight-minute walkthrough

### 1. Start with the manifest homepage

Open the manifest root and show the two hourly Lua requests. The page
uses the newest complete selection with a verified receipt. The **Local
content** row uses live search. Open its sidebar category, change the sort
or grid display and click a tile. Each locator is hydrated by exact read.

### 2. Show playback as a normal browser experience

Play the selected video, seek forward and backward, and enter/exit fullscreen.
Point out the displayed view total. If you want to demonstrate a new qualified
view, play for 30 seconds and refresh. A repeat today leaves the total unchanged.

Inspect requests to the node during seeks. The browser worker fetches whole
descriptors and encrypted blobs and verifies them before decryption.
The view total adds the static snapshot to distinct daily viewers.

### 3. Show the cookie-native account and channel

Open **Channels**, then open **My channel page**. Point out the banner, avatar,
tabs, owner edit controls, upload count, and channel-attributed tiles.

What to say: the cookie wallet, not local storage or a claimed profile
field, is the authority. The exact profile message is verified under that same
committer and normalized into the legacy-compatible UI shape at one frontend
boundary.

### 4. Publish under the native channel

Open the upload wizard. Show that the native channel is already selected,
choose a short MP4, set a unique slug and title, review the summary, and
publish. If you intentionally reuse a name, show the collision warning first.

After publish, open the result and then the channel's **Content** tab.

What to say: the file bytes receive one immutable ID, a signed item carries
the presentation metadata, and a stock `reference@1.0` names that item. A native
upload takes precedence over a historical name collision without changing
immutable identity.

### 5. Demonstrate append-only social state

On the video:

1. Like it.
2. Add a comment and a reply.
3. Edit the comment if time permits.
4. Use the creator menu to pin or hide a comment.
5. Follow a channel, refresh, then unfollow it.

What to say: every change is another signed message. Ayush's shared
revisioned-message kernel validates contiguous same-owner chains and handles
fork/equivocation policy consistently for comments, controls, reactions,
playlists, and subscriptions.

### 6. Show an encrypted private playlist

Add the video to a new playlist. The create confirmation stays busy until the
signed snapshot and stable reference are saved; there is no separate Publish
button. New playlists are private by default: show the lock badge and absence
of Share, refresh, then reorder or change the list and press Save. The route
stays `/$/playlist/<reference-id>` and the decrypted contents survive refresh.

Open Edit, select **Make this playlist public**, press Save, and accept the
irreversible confirmation. The same route now shows Public and enables Share.

What to say: each playlist version is a full immutable snapshot. The canonical
`reference@1.0` init commitment is the stable ID, and authorized set messages
advance its head without mutating history. Private versions contain only
a WeaveMail-format envelope: the browser creates a fresh AES key and wraps it
to the signed-in owner's own Gateway Wallet, exported in-session through the
cookie-authenticated `~secret@1.0` boundary. The node only receives ciphertext
and generic reference writes; there is no playlist crypto device. Save is the committed write, and conversion
to public is one-way because public history cannot be hidden later.

### 7. Finish with encrypted preferences

Open Settings, change theme or language, leave Settings so the save completes,
then refresh the manifest. The chosen values should already be present before
re-entering Settings.

What to say: preferences hydrate during application startup. Public storage
contains only IV, ciphertext, authentication tag, owner, and algorithm
metadata; plaintext exists only at the authenticated seal/open boundary.

### 8. Optional network proof

In browser developer tools, filter the Network panel for:

```text
api.na-backend.odysee.com
api.odysee.live
comments.odysee.tv
watchman.na-backend.odysee.com
thumbnails.odycdn.com
```

Normal native navigation, publish, playback, settings, and social flows should
show no product requests to those hosts. The manifest, reads, writes and
queries should target `127.0.0.1:18801`.

## Validation before a demo build

```sh
rebar3 compile
rebar3 eunit-all
HB_PORT=18951 rebar3 device test -m dev_odysee_file

cd odysee-frontend
pnpm run fmt:check
pnpm run typecheck:tsc
pnpm run check
pnpm run test:native-comment-revisions
pnpm run test:native-message-verification
pnpm run test:hyperbeam-session
pnpm run test:native-comment-controls
pnpm run test:native-reactions
pnpm run test:native-playlists
pnpm run test:native-subscriptions
pnpm run test:native-preferences
pnpm run test:manifest-homepage
pnpm run test:static-manifest
```

Live cookie lifecycle tests use the running node:

```sh
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-comments
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-reactions
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-playlists
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-subscriptions
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-preferences
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:hyperbeam-upload-smoke
```

## Honest limitations

- Historical totals require the [static snapshot](docs/views.md#cutover).
- Native aggregate subscriber counts, moderation delegates, and blocked-word
  settings are not implemented.
- Browser identity is local to this node/browser and is not yet portable or
  recoverable on another deployment.
- Private-playlist recovery follows the account: the recipient key is the
  owner's Gateway Wallet, so it is exactly as portable as the identity itself.
- Verified legacy playback requires service workers and HTTPS or loopback.
- Production deployments must tune the per-IP rate-limit bucket together with
  their static asset delivery and abuse controls; the demo uses 10,000
  requests/minute specifically to accommodate cold manifest loads.
- The first visitor may wait several minutes while both hours compute.
  Keep source stores available. The previous hour can cover a failed
  current selection. A change to the Lua or editorial plan requires
  republishing the inputs and rebuilding the page.

For the detailed trust and data model, read `README.md`,
`docs/architecture.md`, and `docs/native-messages.md`.
