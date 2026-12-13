# Odysee analytics integration

Odysee uses the reusable `analytics@1.0` device for page analytics and media
engagement. There is no Odysee-specific analytics device. Product identity,
playback lifecycle handling, and Redux adaptation remain in the frontend
integration layer. See [capacity measurements](analytics-capacity.md) before
enabling collection on a busy site.

## Deployment contract

The node provisions the public tracking key in `config.json`:

```json
{
  "analytics-sites": [
    {
      "key": "odysee",
      "name": "Odysee",
      "owner": "ARWEAVE_WALLET_ADDRESS",
      "origins": ["https://example.invalid"],
      "visitor-id-mode": "persistent",
      "engagement-threshold-ms": 30000,
      "engagement-dedupe-window-ms": 86400000
    }
  ]
}
```

`ODYSEE_ANALYTICS_TRACKING_KEY` in the frontend build must match the configured
site key. An empty `origins` list accepts browser events from any origin and is
appropriate only for local development or a deliberately public collector.

The analytics device does not package or serve a dashboard. The configured
`odysee` site is provisioned automatically, so operators do not need an Add
Site flow for it. Reports remain wallet-authenticated through the generic
`report` API and can be viewed with an independently hosted analytics
dashboard. The Odysee application does not expose an analytics report UI.

## Browser behavior

At startup, `ui/analytics/hyperbeam.ts` loads the generic tracker script from
the configured HyperBEAM node. It records page loads and SPA route changes
through `session`.

For media playback, `ui/analytics/watchman.ts` replaces the legacy Watchman
transport with this generic engagement lifecycle:

- `start` after playback starts;
- `heartbeat` with monotonically increasing active and playback time;
- `pause` when playback pauses;
- `complete` when playback reaches its end;
- `end` when playback ends or the page unloads.

Each playback has a random in-memory `interaction-id`. The `subject-id` is the
stable logical media identity selected by the Odysee adapter. The device does
not interpret either value. Livestreams do not count. A preview that remains
active for three seconds records a generic `impression` custom event for the
same subject, but does not start an engagement or increment view totals.

Playback controls are also sent to the generic event endpoint with
`type: "action"`. Play, Pause, and Complete therefore remain part of the full
event stream and are additionally projected into the dashboard's Actions
section with their page. Passive preview impressions use `type: "event"` and
are never projected into Actions.

The device increments `raw` once for a valid start. Reaching the cumulative
active playback threshold produces at most one view for a privacy-preserving
viewer/subject pair during the configured dedupe window. Completing a watch
provides evidence that a later qualified playback is a genuine replay and may
count a second view inside the same window. A Play action alone never increments
the view total. Repeated events are idempotent. Regressions, impossible
elapsed-time jumps, and invalid lifecycle transitions are rejected and counted
as suspicious. Each interaction retains cumulative active watch time, playback
position, and lifecycle timestamps. Those records are sufficient to derive
total watch minutes and completion metrics later; no such UI is part of the
current view-counter work.

Claim tiles and media pages request public totals through the Odysee file
adapter's batched `POST /~odysee-file@1.0/view-count`. For up to 100 distinct
IDs in request order, the adapter adds each static count to the corresponding
`qualified` value from one `analytics@1.0/counts` request. Only a 40-digit hex
claim ID gets a historical lookup. A missing key contributes zero. Invalid
counts or unavailable storage fail the request. Native message IDs keep their
case. The response exposes `baseline` and `total` in `counts` and ordered
`view_counts`. Generic analytics counts and reports cover native activity only.

## Cutover

Freeze the old counters at the boundary where native counting starts. Use
a fresh analytics root if the node collected overlapping test traffic.
Export one headerless `claim_id,count` row per claim, with 40 hex digits
and a nonnegative decimal integer. Verify known nonzero totals at source.
The search index can contain zero placeholders for every claim.

From a compiled checkout run

```sh
scripts/build-view-counts.escript views.csv view-counts
```

The builder sorts in bounded runs, rejects duplicates and invalid rows, and
renames the staging directory after flushing. Use a new output directory.
Insert this store after writable local caches and before remote sources in
the node's `store` list. Use an absolute directory path on the serving host.

```json
{
  "store-module": "hb_store_lmdb",
  "ao-types": "atom=(\"store-module\")",
  "name": "/srv/odysee/view-counts",
  "access": ["read"],
  "read-only": true
}
```

Verify a known row with
`GET /~cache@1.0/read?read=~odysee-file@1.0/views/<lowercase-claim-id>`.
Check this before serving traffic because an omitted mount also looks empty.
The file is an operator snapshot. It carries no proof of the original counts.

For remote reads the artifact is the closed `data.mdb` alone. Once available
as the data of a mined Arweave transaction, use the following entry instead.
The node needs offset and chunk routes. No key conversion is needed.

```json
{
  "store-module": "hb_store_arlmdb",
  "ao-types": "atom=(\"store-module\")",
  "root": "<transaction-id>"
}
```

## Legacy analytics dashboard data contract

The existing `OdyseeTeam/odysee-analytics` dashboard combines web-observation
analytics with authoritative product KPIs. Replacing GA4 and the legacy view
backend therefore uses two source classes rather than forcing product semantics
into the reusable device.

Generic `analytics@1.0` reports provide the source data for:

- raw page loads and deduplicated page visits;
- active/new/returning users and active 1/7/28-day stickiness;
- sessions, engaged sessions, duration, engagement rate, bounces, and landing/
  exit pages;
- all events plus a separate explicit Actions projection;
- first-touch user and session-touch referrer/UTM attribution. The dashboard
  adapter derives its display channel groups from these generic dimensions;
- country/region/city and coarse device/browser/OS/language active-user
  breakdowns;
- current active tabs/pages and retention cohorts;
- qualified subject counts for media views;
- authenticated subject enumeration for the Events dashboard, including raw
  plays, qualified views, active time, completions, suspicious transitions and
  event totals.

The following remain authoritative product data and must be read from verified
native messages, generic indexes, or an explicit migration snapshot:

- uploads and manual-upload counts;
- profiles/accounts and any verified-account status;
- subscriptions/followers;
- synced/imported channel and media inventory;
- creator/category operational rankings;
- historical media views from the read-only snapshot.

Product state may emit generic events for operational monitoring, but those
events do not replace authoritative message-derived totals. The future legacy
dashboard adapter should translate its existing GA4-shaped API responses from
the generic report fields above and query product KPIs independently. No
Odysee, LBRY, Watchman, GA4, claim, upload, or follower names belong in
`dev_analytics`.

## Packaging and operation

HyperBEAM executes the packaged device from the preloaded store. After changing
`src/dev_analytics.erl`, rebuild that store before starting the node:

```sh
rm -rf _build/device-local-store
HB_PORT=18734 rebar3 device preload \
  --device-src src,_build/default/lib/reference_1_0/src \
  --output-dir _build/device-local-store \
  --verbose
```

Starting a node against a stale preloaded store runs the old implementation
even if `rebar3 compile` and EUnit used the new source. The external reference
source is required because public playlists and encrypted preferences use
`reference@1.0` for stable append-only identity.

## Boundaries

- `analytics@1.0` remains generic and reusable.
- The device does not contain Odysee, LBRY, claim, Watchman, or media-specific
  semantics.
- Odysee maps product identities and playback state to generic fields in the
  frontend adapter.
- Page reports require wallet authentication; public media count endpoints
  expose aggregate counters only.
- Analytics records are observational signals, not authoritative content or
  identity state.
