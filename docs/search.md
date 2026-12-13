# `~search@1.0` — generic full-text search

`search@1.0` is a generic HyperBEAM device that indexes eligible cached
messages in Meilisearch and returns ordered immutable locators. It does not
hydrate results or implement Odysee-specific ranking, moderation, grouping, or
presentation.

## Components

- `src/dev_search.erl` is the device surface. `write` is a transparent cache
  hook and serves only the kernel's `cache-write` hook: any other caller gets
  `401`. `query` returns message IDs in Meilisearch ranking order.
- `src/dev_search_engine.erl` flattens searchable text, owns the asynchronous writer,
  and talks to Meilisearch over HTTP.
- `scripts/import-chainquery-meili.mjs` imports historical Chainquery records
  into the same index. Both writers use a hashed `search_id` primary key and
  retain the immutable locator in `id`/`doc_id`.

## Node configuration

```json
{
  "search-backend-url": "http://127.0.0.1:7700",
  "search-index": "odysee_claims",
  "search-api-key": "optional",
  "search-index-markers": [
    {
      "field": "schema",
      "values": [
        "odysee-channel@1.0",
        "odysee-playlist@1.0",
        "odysee-comment@1.0"
      ]
    },
    "claim-name"
  ],
  "on": {
    "cache-write": [
      { "device": "search@1.0", "path": "write" }
    ]
  }
}
```

The marker allow-list prevents authentication, reaction, subscription,
moderation, static-asset, and evidence messages from becoming public search
documents. `search-skip-fields` supplies product-specific identifiers that the
generic engine should exclude. Without markers the generic default is to index
any message containing searchable text.

Indexing is asynchronous and cannot fail the original cache write. Linked
submessages are loaded one level so title, description, and tag data are
indexed instead of their link IDs.

## Query and hydration

```text
POST /~search@1.0/query
{
  "q": "<terms>",
  "limit": 20,
  "offset": 0,
  "filter": ["claim_type IN [\"stream\", \"repost\"]", "nsfw = 0"],
  "sort": ["release_time:desc"]
}
```

`q`, bounded `limit`/`offset`, generic Meilisearch filters, and sortable-field
orders reach the device. The device validates their shape and size before the
engine forwards them. Product-specific option mapping stays in the frontend
integration boundary; the generic device does not know Odysee claim types or
ranking policy.

The response is a ranked list of immutable IDs. Browser code hydrates each
locator through the normal read path, preserves backend order, and then ingests
the normalized claims into Redux. A search hit is never the source of truth for
the object. Applying filters and pagination in the backend prevents browser
post-filtering from corrupting ranking or page boundaries.

The watch-page Related tab uses the same contract. The frontend builds one
bounded full-text query from up to five claim tags followed by the title, maps
the current claim to a server-side `claim_id != ...` filter, and asks for free
video results. The returned locators still pass through exact hydration; this
replaces the legacy `related_to` Web2 recommendation endpoint without adding a
second data mode or recommendation device.

## Operations

Run Meilisearch separately at the configured URL. The generic hook handles
non-upload eligible writes; the importer handles historical backfill and uses staged,
checkpointed rebuilds so a live index is not replaced in place.

Native uploads use the [verified upload projection](../decisions/native-upload-projection.md).
Run one `node --experimental-strip-types scripts/reindex-node-uploads-to-search.mjs
--watch` process per index. A one-shot invocation reconciles existing native
documents; `--dry-run` performs discovery/verification without index writes.
The default refresh interval is five seconds (`--interval-ms` overrides it).
Set `HYPERBEAM_BASE_URL`, `MEILI_URL`, `MEILI_INDEX`, and optional operator index
credentials through the environment. Restart older nodes with the updated
marker configuration before running the worker, or their raw upload hooks can
race the projection. Current upload locators, tags, language, channel, release
time and media filters are indexed before pagination; browser pages do not
merge separately ranked native/legacy prefixes.

The focused backend unit tests do not require a live Meilisearch service.
Set `SEARCH_LIVE=1` only when intentionally exercising the live write/query
round trip.
