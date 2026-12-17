# Search requests

This table keeps the original caller IDs and feature locations from
`9eaf4fa` for comparison with the [device contract](search-index.md#page-request-contract).
The wire behavior below follows the page at `68ee4c8`.
Paths start in `odysee-frontend/ui/`. C is
`page/claim/internal/claimPageComponent/internal/channelPage/`. H is
`C/tabs/homeTab/internal/homeTabSection/view.tsx`.

The browser sends a JSON POST to `/~search-index@1.0/query` through
`util/hyperbeam.ts:3329–3341`. The mapper in `util/hyperbeamSearch.ts`
encodes `where`, `any` and `not` at lines 58–98, text at 100–136,
channel content at 138–165 and lists at 167–194. Lines 196–250 name the
keys, media kinds, tags and time bounds. Lines 287–320 validate the
reply and follow cursors, including short pages. Hydration preserves
locator order.

* **Kinds.** Every listing asks for what the page can show with one
  `any` object: a message whose `content-type` the page plays or views
  (`VIEWABLE_TYPES`, listed exactly: video, audio and image types, plain
  text, Markdown, HTML, CSV and JSON with and without `charset=utf-8`,
  PDF and EPUB), or an Odysee kind: LBRY claims by `claim-type`, the
  page's uploads by their ANS-110 `type` (`video`, `music`, `image`,
  `blog-post`, `social-post`) and its channels' profile items by `type`
  `channel`. Chosen media kinds narrow the content types by MIME major
  type; text is a document, as for LBRY streams, so it takes JSON, PDF
  and EPUB too. Text search takes such messages as files
  (`file` is `stream` and `repost`), so its Channels control, a listing's
  `claim_type` or a channel scope asks for the Odysee kinds only; channel
  content asks for files. An untitled message has no related content. Scripts, styles and fonts, such as
  most of the page's own assets, match neither. Hydration drops
  untitled messages (no `title` or `name`), such as the page's images
  and text and video pieces: they show by their ID, but are not listed,
  so a page of hits can come back short.
* **Text** requires all words by default. Quotes around the entire query
  or the exact control select phrase mode. Related content uses any
  matching word. Suggestions complete only the last word. See the
  [selection rule](search-index.md#prefix-suggestions) for broad stems.
* **Keys.** LBRY claims name a channel `signing-channel-id` (a 40-hex
  claim ID) and a name `claim-name`. The page's uploads use `channel-id`
  (a 43-character profile ID) and `name`. A scope of one kind puts its
  keys in `where`. A scope holding both kinds sends one `any` object
  per field, such as `{"signing-channel-id":[...],"channel-id":[...]}`,
  so either key matches. Without channels a name uses `claim-name`.
  `not` names excluded channels under both keys. Both kinds share
  `claim-id`.
* **Languages.** LBRY claims list `languages`; an upload signs one
  `Language:<code>` key per language, encoded as topics are, whose
  value is the code. A language filter is one `any` object naming both:
  `{"languages":"en","language:en":"en"}`. Alternatives find uploads by
  their first 63 language keys.
* **Media.** Choosing media kinds excludes the others: LBRY
  `stream_type` (`audio`, `video`, `image`, `document`) and upload
  `media`, the MIME major type (`audio`, `video`, `text`, `image`,
  `application`). Messages with neither key, such as channels and
  reposts, still match.
* **Tags.** Hiding mature content excludes the mature tags from `tags`
  and the uploads' signed `nsfw` `1`. Values match after case folding,
  so `NSFW` is excluded too: 1,840 of 32,403,086 exported claims carry a
  mature tag only in another case. `c:unlisted` and `c:private` are
  excluded unless the request asks for them. Free excludes `c:purchase`
  and `c:rental`. LBRY claims list `tags`; an upload signs one
  `Topic:<tag>` key per tag (URI-encoded, `.` as `%2E`), read by the node
  in lower case, whose value is the tag. A tag filter names both:
  `{"tags":"news","topic:news":"news"}`. `any_tags` become one `any`
  object, and each of `all_tags` its own, so every one is required.
  Exclusions name every topic key but those of mature tags, which `nsfw`
  covers; a filter holds at most 64 keys, so a request excluding more
  tags is refused, and alternatives find uploads by their first 63 topic
  keys only.
* **Time.** Release-time comparisons and date controls become `since`
  and `until` on the index order. Newest pins `until` to the request
  time. The legacy image orders a claim by its release time, or else its
  transaction time. The live tail orders a message by when it was first
  indexed. An upload scheduled for later is indexed when written, so a
  future `since` does not find it. Its signed `release-time` and
  `timestamp` are only exact values.
* **List** uses empty text, newest unless the first sort requests oldest,
  and excludes mature content unless explicitly allowed. `where`, `any`
  and `not` share 2,048 values. Each is at most 128 KiB of encoded JSON.
  Hidden channel exclusions fill the remaining room in input order.
* **Discover** is the List variant built at
  `component/claimListDiscover/view.tsx:411–600,825–856,987`.
  It asks for 24 or 36 items, optional channels, languages, media and
  tags, a required purchase or rental tag, and excluded mature, hidden,
  membership or paid tags. It can compare release time with a supplied
  date, a freshness cutoff or the start of this minute. New/trending
  groups above 10 or 20 use one year or three months respectively. A
  tag search can remove that cutoff (`util/search.ts:180–186`). The
  exclusion builder is `util/claim-search.ts:9–27`. The mapper also
  accepts timestamp as a second comparison on release time.

## Hidden filters

No message key marks a legacy channel, repost or playlist, holds an LBC
fee or orders by duration or amount. `SEARCH_FILTERS` in
`util/hyperbeamSearch.ts:14` turns these controls off.

| Control | Hidden at |
| --- | --- |
| Claim type | The Channels search option (`component/searchOptions/view.tsx:126,171`) and list content types other than files (`component/claimListHeader/view.tsx:411`). Channel-only suggestions send no request (`effects/use-search.ts:23–27`). |
| Duration | The search Duration row and labels (`component/searchOptions/view.tsx:142–146,355`), the list duration fields (`component/claimListHeader/view.tsx:437`) and the Shorts tab and its detection (`C/view.tsx:207,213,408`). |
| LBC fee | The Paid (Legacy/LBC) option (`component/claimListHeader/view.tsx:530`) and library tab (`page/fileListPublished/internal/fileListHeader/view.tsx:61–64`). |
| Amount order | Top in channel search (`component/claimListHeader/view.tsx:261`). |

Callers that still pass a claim type drop other kinds after hydration
(`util/hyperbeam.ts:3047–3051`, `web/src/odyseeHyperbeamNode.js:1340–1341`),
so such a page can be short. `fee_amount`, `duration`, `has_source`,
`has_no_source`, `limit_claims_per_channel` and `content_aspect_ratio`
are not sent.

| ID | Feature and caller | Parameters actually sent | Device operation |
| --- | --- | --- | --- |
| T1 | Search results and option changes, `page/search/view.tsx:41–94`, `redux/actions/search.ts:140–179,232–247`, `component/searchOptions/view.tsx:20–49,230–241` | Text, optionally quoted for phrase mode. Optional `languages`. `not` for other media kinds, mature tags and `nsfw` when safe, paid tags when free, and excluded channels. `since` for day/week/month/year. Relevance, newest with `until` or oldest. 20 per page, advance by cursor. | Ranking, phrases, `where`, `not`, bounds, sort and cursor |
| T2 | Watch and floating related videos, `component/recommendedContent/view.tsx:71`, `component/videoRenderFloating/view.tsx:558`, `redux/actions/search.ts:305–333`, `util/relatedSearch.ts:10–31`, `util/search.ts:117–143` | Up to five distinct tags then title, at most 512 characters, any word. Optional `languages`. `not` for the current `claim-id`, other media, mature and paid tags and excluded channels. First 20. | Any word, relevance, `where` and `not` |
| T3 | Shorts recommendations, `redux/actions/search.ts:259–301`, `util/search.ts:144–171` | Title, any word, as T2. No duration bound. First 50. | Any word, relevance and `not` |
| T4 | Channel content search, `C/tabs/contentTab/internal/searchResults.tsx:48–108,130–151` | At least three characters, one channel under its kind's key. `not` for other media and, unless shown, mature tags and `nsfw`. Optional `since`. Relevance, newest with `until` or oldest. 24 per page. | Ranking with `where`, `not`, bounds and cursor |
| T5 | Search bar suggestions, `component/wunderbarSuggestions/view.tsx:75–77`, `effects/use-search.ts:28` | Prefix, optional `languages`, mature exclusion when safe. First 5 desktop or 20 mobile. | Prefix relevance |
| T6 | Mention suggestions, `component/textareaWithSuggestions/view.tsx:37,130`, `effects/use-search.ts:28` | None. Channel-only suggestions are skipped. | None |
| T7 | Channel finder, `component/channelFinder/view.tsx:67`, `effects/use-search.ts:28` | None, as T6. | None |
| T8 | Channel home section picker, `H:169–193` | At least three characters, one channel under its kind's key, first 20. | Relevance with `where` |
| L1 | Discover, category filters, portal and Top, `page/discover/view.tsx:241–285`, `page/portal/view.tsx:70`, `page/top/view.tsx:35` | Discover, including multi-tag and multi-channel editorial selections, when no source-specific or ID shortcut applies. | Empty text, `where`, `not`, bounds and date sort |
| L2 | Following and channel groups, `page/channelsFollowing/view.tsx:71–106` | Discover with channel IDs, optional tags and time bounds. | Channel alternatives and `not` |
| L3 | Followed tags, `page/tagsFollowing/view.tsx:18–26` | Discover with any followed tag. | Tag alternatives and `not` |
| L4 | Suggested channels and onboarding, `page/channelsFollowingDiscover/view.tsx:33–36`, `component/userChannelFollowIntro/view.tsx:84–96` | Discover with excluded channels and tags. Channel type applies after hydration. | `not` |
| L5 | Channel content, related fallback, section expansion and embeds, `C/tabs/contentTab/view.tsx:190–272`, `component/recommendedContent/view.tsx:142–153`, `H:551`, `page/embedWrapper/internal/embedClaimComponent/view.tsx:155` | Discover, typically one channel, media, tags, optional timestamp and either date direction. The component computes 24/36 even when given pageSize. | `where`, `not` and date sort |
| L6 | Sidebar and Manage Following, `redux/actions/subscriptions.ts:154–187`, `component/sideNavigation/view.tsx:593`, `page/channelsFollowingManage/view.tsx:67` | List in subscribed channels with `until` before this minute. First 10 by default. | Channel alternatives and bound |
| L7 | Upcoming live and scheduled rows, `component/upcomingClaims/view.tsx:22–46,164–169`, home, Following and channel tabs | List, scheduled-live or scheduled-show tag in separate requests, optional channels, excluded mature tags, `since` after the buffered minute, oldest first. First 50 each. | Tag, `not`, bound and ascending date |
| L8 | Channel home content, playlists, reposts and featured fallback, `H:60–86,141` | List, one channel, optional media, excluded tags, 12 or 1 for featured. Collections apply after hydration. | `where` and `not` |
| L9 | Shorts tab detection, `C/view.tsx:221–228` | None. Detection is off. | None |
| L10 | Shorts in channel mode, `page/claim/internal/claimPageComponent/internal/streamClaimPage/internal/shorts/view.tsx:290–299` | List, one channel, first 50. No duration bound. | `where` and newest |
| L11 | Unlisted, scheduled, paid and legacy paid library tabs, `page/fileListPublished/view.tsx:120–161,370`, `component/claimSearchView/view.tsx:138–145` | List, own channels, any unlisted, scheduled or purchase/rental tags. Scheduled adds `since` after now. The legacy paid tab is hidden. 20 per page. | Tag and channel alternatives and bound |
| L12 | Hidden content, `page/hiddenContent/view.tsx:18–34,92–94` | List, scheduled show/hide tags, `since` after this hour, oldest. 20 per page. | Tag alternatives and bound |
| L13 | Recent publish filters, `redux/actions/publish.ts:981,1057–1094` | List, unlisted or scheduling tags, optionally own channels, first 100 then local title match. | Tag and channel alternatives |
| L14 | Publish name check, `redux/actions/claims.ts:1274–1295,1199–1229` | List, own channels and the name under its kind's key (`claim-name` or `name`). Up to three pages of 50. | `where` and cursor |
| L15 | Latest link, `redux/actions/claims.ts:1404–1415`, `page/claim/internal/claimPageComponent/view.tsx:175` | List, first 20, optionally excluding media other than audio and video in embed mode. A URI needs separate resolution. | Empty text and `not` |
| L16 | No-source setup and quick create, `redux/actions/claims.ts:1431–1444` | List in one channel, first 20. No source-presence predicate. | `where` |
| L17 | Dynamic home tiles, `page/home/view.tsx:288`, `component/claimTilesDiscover/view.tsx:200–216,303,492` | List, first configured size (default 8), optional languages, channels, media, any/excluded tags and explicit mature setting. Only when neither explicit URIs nor homepage eligibility takes over. | `where`, `not` and date sort |
| L18 | Home page rows, `../homepage/homepage.lua` (`category_filters`, `fill`, `find_channel`, `collect_uploads`) | List per category, newest with `until` at the hour and `since` at the row's first day: the stream types (`stream_type`) and the plan's channels (`signing-channel-id`), tags and languages in `where`, excluded channels and tags in `not`. A featured channel by its exact `claim-name`, then its streams. Hits are transactions read by ID. Unless all its channels are LBRY channels, a row also lists upload items: their `type` and native `channel-id` in `where`, the tags' `topic:<tag>` keys and the languages' `language:<code>` keys in `any`, excluded tags in `not`; each item's reference by `reference-value` and its sets by `reference-id`. | `where`, `any`, `not`, bounds, date sort and cursor |

## Index writers

* `scripts/search/search_legacy.erl` builds a closed image from the
  operator snapshot. Each legacy row becomes the LBRY transaction
  message with its claim under `outputs/<nout>`, found under the
  transaction ID. See [the legacy image](search-index.md#the-legacy-image).
* The checked-in `cache-write` pipeline calls `match@1.0/index` and
  `search-index@1.0/index`. The second hook indexes every committed
  message the node caches, page uploads and decoded LBRY transactions
  alike, with one projection and no node policy.
* The launcher attaches the image to that writable tail. Queries combine
  them before selecting results. Exact reads, owner enumeration, explicit
  IDs and source-based homepage selections use their own paths.

An anonymous GET snapshot with unchanged index metadata contained
651,306 rows. Only 649,090 named a legacy claim output and the legacy
import source. These comprised 630,403 streams, 15,485 channels and 3,202
claim lists. The rest included 158 comments, 33 playlists, four native
projections and 2,021 other records. None belong in the frozen legacy image.
