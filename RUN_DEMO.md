# Odysee on HyperBEAM demo

This is the presentation runbook for the store-first Odysee prototype. The
product frontend is a static Arweave path manifest served directly by the same
HyperBEAM node that owns immutable reads, generic writes,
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
- The user's own wallet signs native records: the PermawebOS extension,
  Wander, or the PermawebOS web wallet. The page and node hold no key.
- Search and query only discover locators. Exact committed messages remain the
  source of truth.
- Preferences are WeaveMail ciphertext at rest. The browser encrypts and
  opens them with the owner's wallet, while generic immutable
  snapshots and `reference@1.0` provide append-only history and stable identity.
- Historical transactions, claim outputs, descriptors, and blobs are checked
  against their native hashes before they are cached or served.
- The player reports a qualified play once, to `views@1.0`.

## Where a write goes

The account's wallet signs each item. The page checks it, stores it once on
the node through `/~ans104@1.0/deserialize&cache-control=no-cache,store`,
then the wallet dispatches the action's items as one ANS-104 bundle to the
bundler it uses. Video bytes, pieces and video thumbnails stay on the
serving node. The node never forwards a write. See
[stock writes](decisions/stock-writes.md#where-a-write-goes).

**A real wallet publishes what it dispatches.** For a private demo use a
wallet whose bundler is local or unfunded; the browser tests dispatch to a
local sink. Build the legacy image with the
[offline loader](scripts/search/README.md). Close the builder before
opening the image.

The claim table comes from the claim export:
`scripts/build-claim-table.escript /absolute/path/to/claim-table RANGE.ndjson.gz...`
(see [LBRY units](docs/lbry-units.md#reads)).

```sh
export CANDIDATE_SEARCH_IMAGE=/absolute/path/to/legacy
export CANDIDATE_CLAIM_TABLE=/absolute/path/to/claim-table
scripts/candidate.sh start . 19540
scripts/candidate.sh stop . 19540
```

The launcher holds the node's stock `~bundler@1.0` queue so a third-party
submission does not spend the node's AR during the demo. Stock can still
dispatch at the count or size limit or after about 46 days. Keep the node
key unfunded and stop the node when finished.

## Presentation preflight

Do this before the audience arrives. The checked-in demo configuration allows
10,000 requests/minute per IP so the roughly 1,000-asset cold manifest load does
not exhaust the stock bucket. Avoid unnecessary refresh loops all the same.

For a direct node start, set `CANDIDATE_SEARCH_IMAGE` as above. The
checked-in configuration alone indexes new writes. Adding the image
makes historical results available. Use either this procedure or the
launcher above.

Package the runtime after a pull or device change. The preload includes the
legacy source device and LBRY verifier. Use stock v0.11.1. An account is
the browser's wallet, so it survives any node restart.

```sh
rebar3 compile
HB_PORT=18734 rebar3 device preload \
  --device-src src \
  --output-dir _build/device-local-store \
  --verbose
```

```sh
# Terminal 1. Point the node at the closed image.
# Keep the node stores and search-tail across restarts.
jq --arg image "$CANDIDATE_SEARCH_IMAGE" '
  .["search-index-segments"] = [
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
  'http://127.0.0.1:18801/~search-index@1.0/query?since=0&limit=1' | jq -e '.ids | length == 1'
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

### 3. Show the wallet-owned account and channel

Open **Channels**, then open **My channel page**. Point out the banner, avatar,
tabs, owner edit controls, upload count, and channel-attributed tiles.

What to say: the user's own wallet, not local storage or a claimed profile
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

What to say: every change is another signed item and a stock `reference@1.0`
set. Comments, comment controls, reactions, playlists and follows are each a
reference whose head only the signer of its init moves.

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
to the signed-in owner's own public key, and only that wallet's `decrypt`
unwraps it. The node only receives ciphertext
and generic reference writes; there is no playlist crypto device. Save is the committed write, and conversion
to public is one-way because public history cannot be hidden later.

### 7. Finish with encrypted preferences

Open Settings, change theme or language, leave Settings so the save completes,
then refresh the manifest. The chosen values should already be present before
re-entering Settings.

What to say: preferences hydrate during application startup. Public storage
contains only the WeaveMail envelope (ciphertext, wrapped key, IV and tag) and
its owner; plaintext exists only in the browser.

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
HB_PORT=18951 rebar3 device test -m dev_views

cd odysee-frontend
pnpm run fmt:check
pnpm run typecheck:tsc
pnpm run check
pnpm run test:native-comments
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

Live lifecycle tests sign with a test key (`TEST_WALLET_KIND=secp256k1` for
a type-3 account) on the running node:

```sh
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-write
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-stock-comments
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-stock-reactions
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-stock-playlists
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-stock-subscriptions
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-stock-preferences
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:hyperbeam-upload-smoke
```

## Honest limitations

- Historical totals require the [static snapshot](docs/views.md#cutover).
- Native aggregate subscriber counts, moderation delegates, and blocked-word
  settings are not implemented.
- Private-playlist recovery follows the account: the recipient is the
  owner's wallet, so it is exactly as portable as that wallet.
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
