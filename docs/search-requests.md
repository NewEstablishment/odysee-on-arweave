# Search requests

This table keeps the original caller IDs and feature locations from
`9eaf4fa` for comparison with the [device contract](search-index.md#page-request-contract).
The wire behavior below follows the migrated page at `e492d7c`.
Paths start in `odysee-frontend/ui/`. C is
`page/claim/internal/claimPageComponent/internal/channelPage/`. H is
`C/tabs/homeTab/internal/homeTabSection/view.tsx`.

The browser sends a JSON POST to `/~search-index@1.0/query` through
`util/hyperbeam.ts:3311–3324`. The mapper in `util/hyperbeamSearch.ts`
encodes filters at lines 33–63, text at 65–107, channel content at
109–137 and lists at 139–166. Lines 210–241 validate the reply and
follow cursors, including short pages. Hydration preserves locator order.

* **Text** requires all words by default. Quotes around the entire query
  or the exact control select phrase mode. Related content uses any
  matching word. Suggestions complete only the last word. See the
  [selection rule](search-index.md#prefix-suggestions) for broad stems.
* **List** uses empty text, newest unless the first sort requests oldest,
  and `nsfw=0` unless explicitly allowed. Newest pins an upper time.
  All fields must pass. Arrays are alternatives except for `all-tag`.
  Required filters share 2,048 values and 128 KiB of encoded JSON.
  Hidden channel exclusions fill the remaining room in input order.
* **Discover** is the List variant built at
  `component/claimListDiscover/view.tsx:411–600,825–856,987`.
  It asks for 24 or 36 items, types stream/repost/channel or a subset,
  optional channels, languages, media and tags, required purchase or
  rental tag, and excluded mature, hidden, membership or paid tags.
  It can compare release time with a supplied date, a freshness cutoff
  or the start of this minute. New/trending groups above 10 or 20 use
  one year or three months respectively. A tag search can remove that
  cutoff (`util/search.ts:180–186`). The exclusion builder is
  `util/claim-search.ts:9–27`. The mapper also accepts timestamp as
  a second comparison on release time.

| ID | Feature and caller | Parameters actually sent | Device operation |
| --- | --- | --- | --- |
| T1 | Search results and option changes, `page/search/view.tsx:41–94`, `redux/actions/search.ts:140–179,232–247`, `component/searchOptions/view.tsx:20–49,230–241` | Text, optionally quoted for exact order. Files mean stream or repost, channels mean channel, everything omits type. Optional media subset, nsfw=0, free fee=0, language, release since day/week/month/year, min/max duration in seconds. Relevance, newest or oldest. 20 per page, advance by cursor. | Ranking, phrases, IN, equality, ranges, sort and cursor |
| T2 | Watch and floating related videos, `component/recommendedContent/view.tsx:71`, `component/videoRenderFloating/view.tsx:558`, `redux/actions/search.ts:305–333`, `util/relatedSearch.ts:10–31`, `util/search.ts:117–143` | Up to five distinct tags then title, at most 512 characters. Stream or repost, video, free, optional nsfw=0 and language, usually exclude current claim ID. First 20. | Any word, relevance, IN, equality and inequality |
| T3 | Shorts recommendations, `redux/actions/search.ts:259–301`, `util/search.ts:144–171` | Title, stream, video, free, duration ≤180 s, optional nsfw=0, language and current claim exclusion. First 50. | Relevance, range, equality and inequality |
| T4 | Channel content search, `C/tabs/contentTab/internal/searchResults.tsx:48–108,130–151` | At least three characters, one channel, optional nsfw=0, media, release floor and intersected duration bounds. Relevance, release time or effective amount with direction. 24 per page. | Ranking with filters, numeric sort and cursor |
| T5 | Search bar suggestions, `component/wunderbarSuggestions/view.tsx:75–77`, `effects/use-search.ts:28` | Prefix, optional channel type, language and nsfw=0. First 5 desktop or 20 mobile. | Prefix relevance |
| T6 | Mention suggestions, `component/textareaWithSuggestions/view.tsx:37,130`, `effects/use-search.ts:28` | Prefix, channel type, nsfw=0. First 10. | Prefix relevance |
| T7 | Channel finder, `component/channelFinder/view.tsx:67`, `effects/use-search.ts:28` | Prefix, channel type, nsfw=0. First 15. | Prefix relevance |
| T8 | Channel home section picker, `H:169–193` | At least three characters, first 20 in the channel. | Relevance with channel filter |
| L1 | Discover, category filters, portal and Top, `page/discover/view.tsx:241–285`, `page/portal/view.tsx:70`, `page/top/view.tsx:35` | Discover, including multi-tag and multi-channel editorial selections, when no source-specific or ID shortcut applies. | Empty text, combined IN, all and excluded tags, ranges and date sort |
| L2 | Following and channel groups, `page/channelsFollowing/view.tsx:71–106` | Discover with channel IDs, optional tags and time bounds. | Channel IN and combined facets |
| L3 | Followed tags, `page/tagsFollowing/view.tsx:18–26` | Discover with any followed tag. | Array IN and NOT IN |
| L4 | Suggested channels and onboarding, `page/channelsFollowingDiscover/view.tsx:33–36`, `component/userChannelFollowIntro/view.tsx:84–96` | Discover with channel type. | Type and tag predicates |
| L5 | Channel content, related fallback, section expansion and embeds, `C/tabs/contentTab/view.tsx:190–272`, `component/recommendedContent/view.tsx:142–153`, `H:551`, `page/embedWrapper/internal/embedClaimComponent/view.tsx:155` | Discover, typically one channel and selected stream or repost types, media, tags, optional timestamp and either date direction. The component computes 24/36 even when given pageSize. | Field IN, NOT IN and date sort |
| L6 | Sidebar and Manage Following, `redux/actions/subscriptions.ts:154–187`, `component/sideNavigation/view.tsx:593`, `page/channelsFollowingManage/view.tsx:67` | List of stream or repost in subscribed channels before this minute. First 10 by default. | Channel and type IN, strict time comparison |
| L7 | Upcoming live and scheduled rows, `component/upcomingClaims/view.tsx:22–46,164–169`, home, Following and channel tabs | List, stream, scheduled-live or scheduled-show tag in separate requests, optional channels, excluded mature tags, after the buffered minute, oldest first. First 50 each. | Tag inclusion/exclusion and ascending date |
| L8 | Channel home content, playlists, reposts and featured fallback, `H:60–86,141` | List, one channel, optional media, stream or repost, excluded tags, 12 or 1 for featured. The type mapper keeps stream, repost and channel. | Equality, IN and exclusion |
| L9 | Shorts tab detection, `C/view.tsx:221–228` | List, one channel, video, first 1. | Equality and newest |
| L10 | Shorts in channel mode, `page/claim/internal/claimPageComponent/internal/streamClaimPage/internal/shorts/view.tsx:290–299` | List, one channel, stream, first 50. | Equality and newest |
| L11 | Unlisted, scheduled, paid and legacy paid library tabs, `page/fileListPublished/view.tsx:120–161,370`, `component/claimSearchView/view.tsx:138–145` | List, stream, own channels, any unlisted, scheduled, purchase/rental tags or no tag for legacy paid. Scheduled adds release after now. 20 per page. | Tag IN, channel IN and range |
| L12 | Hidden content, `page/hiddenContent/view.tsx:18–34,92–94` | List, stream, unlisted or scheduled show/hide, scheduled after this hour. 20 per page. | Tag IN and range |
| L13 | Recent publish filters, `redux/actions/publish.ts:981,1057–1094` | List, stream, unlisted or scheduling tags, optionally own channels, first 100 then local title match. | Tag and channel IN |
| L14 | Publish name check, `redux/actions/claims.ts:1274–1295,1199–1229` | List, own channels if present. Up to three pages of 50. Name is checked separately. | Channel IN and cursor |
| L15 | Latest link, `redux/actions/claims.ts:1404–1415`, `page/claim/internal/claimPageComponent/view.tsx:175` | List, first 20, optionally audio/video in embed mode. A URI needs separate resolution. | Empty text and media IN |
| L16 | No-source setup and quick create, `redux/actions/claims.ts:1431–1444` | List, stream in one channel, first 20. No source-presence predicate. | Channel and type equality |
| L17 | Dynamic home tiles, `page/home/view.tsx:288`, `component/claimTilesDiscover/view.tsx:200–216,303,492` | List, first configured size (default 8), optional languages, channels, media, types, any/excluded tags, explicit mature setting. Only when neither explicit URIs nor homepage eligibility takes over. | Combined facets and date sort |
| L18 | Home page rows, `../homepage/homepage.lua` (`category_filters`, `fill`, `find_channel`) | List per category: the plan's channels, tags and languages as exact filters, excluded tags as exclusions; a featured channel by its exact name, then its streams. Hits are transactions read by ID. | Exact filters and cursor |

## Index writers

* `scripts/search/search_legacy.erl` builds a closed image from the
  operator snapshot. It accepts legacy rows with a matching immutable
  outpoint, and projects their fields with the policy in `config.json`.
* The checked-in `cache-write` pipeline calls `match@1.0/index` and
  `search-index@1.0/index`. The second hook validates the commitment,
  maps signed native versions, checks channel ownership locally and
  resolves `~odysee-store@1.0/search-document` for admitted claims.
  See [the policy and edit rules](search-index.md#operator-policy).
* The launcher attaches the image to that writable tail. Queries combine
  them before selecting results. Exact reads, owner enumeration, explicit
  IDs and source-based homepage selections use their own paths.

An anonymous GET snapshot with unchanged index metadata contained
651,306 rows. Only 649,090 had a legacy outpoint and the legacy import
source. These comprised 630,403 streams, 15,485 channels and 3,202
claim lists. The rest included 158 comments, 33 playlists, four native
projections and 2,021 other records. None belong in the frozen legacy image.
