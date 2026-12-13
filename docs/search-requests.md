# Historical search requests before migration

This inventory describes `9eaf4fa` throughout, including the writers
and paths since removed. For current behavior use the [page request
contract](search-index.md#page-request-contract). Paths in the table start in `odysee-frontend/ui/`.
C is `page/claim/internal/claimPageComponent/internal/channelPage/`.
H is `C/tabs/homeTab/internal/homeTabSection/view.tsx`. Line numbers
refer to this base. Rows describe what gets across the wire. Several UI
options never reach it.

The browser has two producers. Both POST to `/~search@1.0/query`.
Text goes through `util/hyperbeam.ts:3293–3316`. Lists go through
`lbry.ts:375–378` and `util/hyperbeam.ts:3002–3027`. They resolve ordered
locators separately. Text converts an outpoint to its commitment ID after
reading it. Lists infer another page from the number of locators before
hydration. The mapper is `util/hyperbeamSearch.ts:19–115,134–184`.

* **Text** trims q, strips an initial lbry scheme and replaces a slash
  in the Redux path. Relevance is the default. No caller selects a typo
  policy. Meilisearch supplies word dropping, typo matching, last-word
  prefix matching, proximity, attribute weighting and quote handling.
* **List** means empty q, descending release time unless the first sort
  is `^release_time`, and `nsfw = 0` unless explicitly allowed. Page p
  of size n requests limit n and offset (p−1)×n. Zero offsets are omitted.
  Each field's IN list means any value. Separate predicates all apply.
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

| ID | Feature and caller | Parameters actually sent | Meilisearch dependency |
| --- | --- | --- | --- |
| T1 | Search results and option changes, `page/search/view.tsx:41–94`, `redux/actions/search.ts:140–179,232–247`, `component/searchOptions/view.tsx:20–49,230–241` | Text, optionally quoted for exact order. Files mean stream or repost, channels mean channel, everything omits type. Optional media subset, nsfw=0, free fee=0, language, release since day/week/month/year, min/max duration in seconds. Relevance, newest or oldest. 20 per page, from advances by 20. | Ranking, phrases, IN, equality, ranges, sort and offset |
| T2 | Watch and floating related videos, `component/recommendedContent/view.tsx:71`, `component/videoRenderFloating/view.tsx:558`, `redux/actions/search.ts:305–333`, `util/relatedSearch.ts:10–31`, `util/search.ts:117–143` | Up to five distinct tags then title, at most 512 characters. Stream or repost, video, free, optional nsfw=0 and language, usually exclude current claim ID. First 20. | Last-term relaxation, relevance, IN, equality and inequality |
| T3 | Shorts recommendations, `redux/actions/search.ts:259–301`, `util/search.ts:144–171` | Title, stream, video, free, duration ≤180 s, optional nsfw=0, language and current claim exclusion. First 50. | Relevance, range, equality and inequality |
| T4 | Channel content search, `C/tabs/contentTab/internal/searchResults.tsx:48–108,130–151` | At least three characters, one channel, optional nsfw=0, media, release floor and intersected duration bounds. Relevance, release time or effective amount with direction. 24 per page. | Ranking with filters, numeric sort and offset |
| T5 | Search bar suggestions, `component/wunderbarSuggestions/view.tsx:75–77`, `effects/use-search.ts:21` | Text only, first 5 desktop or 20 mobile. | Prefix and typo ranking |
| T6 | Mention suggestions, `component/textareaWithSuggestions/view.tsx:37,130`, `effects/use-search.ts:21` | Text only, first 10. | Prefix and typo ranking |
| T7 | Channel finder, `component/channelFinder/view.tsx:67`, `effects/use-search.ts:21` | Text only, first 15. The hook ignores additional options including channel-only. | Prefix and typo ranking |
| T8 | Channel home section picker, `H:169–193` | At least three characters, first 20 globally, then the caller checks channel after hydration. | Relevance, no channel filter on wire |
| L1 | Discover, category filters, portal and Top, `page/discover/view.tsx:241–285`, `page/portal/view.tsx:70`, `page/top/view.tsx:35` | Discover, including multi-tag and multi-channel editorial selections, when no source-specific or ID shortcut applies. | Placeholder search, combined IN, all and excluded tags, ranges and date sort |
| L2 | Following and channel groups, `page/channelsFollowing/view.tsx:71–106` | Discover with channel IDs, optional tags and time bounds. | Channel IN and combined facets |
| L3 | Followed tags, `page/tagsFollowing/view.tsx:18–26` | Discover with any followed tag. | Array IN and NOT IN |
| L4 | Suggested channels and onboarding, `page/channelsFollowingDiscover/view.tsx:33–36`, `component/userChannelFollowIntro/view.tsx:84–96` | Discover with channel type. | Type and tag predicates |
| L5 | Channel content, related fallback, section expansion and embeds, `C/tabs/contentTab/view.tsx:190–272`, `component/recommendedContent/view.tsx:142–153`, `H:551`, `page/embedWrapper/internal/embedClaimComponent/view.tsx:155` | Discover, typically one channel and selected stream or repost types, media, tags, optional timestamp and either date direction. The component computes 24/36 even when given pageSize. | Field IN, NOT IN and date sort |
| L6 | Sidebar and Manage Following, `redux/actions/subscriptions.ts:154–187`, `component/sideNavigation/view.tsx:593`, `page/channelsFollowingManage/view.tsx:67` | List of stream or repost in subscribed channels before this minute. First 10 by default. | Channel and type IN, strict time comparison |
| L7 | Upcoming live and scheduled rows, `component/upcomingClaims/view.tsx:22–46,164–169`, home, Following and channel tabs | List, stream, scheduled-live or scheduled-show tag in separate requests, optional channels, excluded mature tags, after the buffered minute, oldest first. First 50 each. | Tag inclusion/exclusion and ascending date |
| L8 | Channel home content, playlists, reposts and featured fallback, `H:60–86,141` | List, one channel, optional media, stream or repost, excluded tags, 12 or 1 for featured. Collection is discarded by the type mapper. | Equality, IN and exclusion |
| L9 | Shorts tab detection, `C/view.tsx:221–228` | List, one channel, video, first 1. | Equality and newest |
| L10 | Shorts in channel mode, `page/claim/internal/claimPageComponent/internal/streamClaimPage/internal/shorts/view.tsx:290–299` | List, one channel, stream, first 50. | Equality and newest |
| L11 | Unlisted, scheduled, paid and legacy paid library tabs, `page/fileListPublished/view.tsx:120–161,370`, `component/claimSearchView/view.tsx:138–145` | List, stream, own channels, any unlisted, scheduled, purchase/rental tags or no tag for legacy paid. Scheduled adds release after now. 20 per page. | Tag IN, channel IN and range |
| L12 | Hidden content, `page/hiddenContent/view.tsx:18–34,92–94` | List, stream, unlisted or scheduled show/hide, scheduled after this hour. 20 per page. | Tag IN and range |
| L13 | Recent publish filters, `redux/actions/publish.ts:981,1057–1094` | List, stream, unlisted or scheduling tags, optionally own channels, first 100 then local title match. | Tag and channel IN |
| L14 | Publish name check, `redux/actions/claims.ts:1274–1295,1199–1229` | List, own channels if present. Up to three pages of 50. Name itself is lost. | Channel IN and offset |
| L15 | Latest link, `redux/actions/claims.ts:1404–1415`, `page/claim/internal/claimPageComponent/view.tsx:175` | List, first 20, optionally audio/video in embed mode. Channel URI is lost. | Placeholder and media IN |
| L16 | No-source setup and quick create, `redux/actions/claims.ts:1431–1444` | List, stream in one channel, first 20. No-source is lost. | Channel and type equality |
| L17 | Dynamic home tiles, `page/home/view.tsx:288`, `component/claimTilesDiscover/view.tsx:200–216,303,492` | List, first configured size (default 8), optional languages, channels, media, types, any/excluded tags, explicit mature setting. Only when neither explicit URIs nor homepage eligibility takes over. | Combined facets and date sort |
| L18 | Optional Lua local category, `../homepage/homepage.lua:423–449,601` | List, stream, nsfw=0, first min(100,pool size), then exact eligibility checks. Conditional on source=search. | Placeholder search and newest |

## Boundaries and losses already present

The pinned home path normally uses current and previous hour Lua reads.
Ordinary categories there call source discovery (`homepage.lua:257–271,625–652`).
The browser's homepage-eligible continuation uses the source device too
(`util/hyperbeam.ts:3008,3134`). Explicit claim IDs, including the
40-character paste shortcut, comments, active lives, reports and wallet
supporters, take exact resolution. Owner upload enumeration uses exact
query. These paths issue no full-text request. The unused
`redux/actions/claims.ts:797` helper would also drop its channel URI.

The list mapper never sends blocked channel IDs, source flags, duration,
aspect ratio, name, channel URI, fee amount, signature requirements,
one-per-channel or deduplication. Height, Top and trending on those
lists become release descending. Text drops shorts aspect and deboost
options. The last-hour mapper exists but that control is commented out.
Suggestions ignore showMature. Typo handling is implicit.

The device clamps limit to 1–100 and offset to 0–10,000. An array of over
20 filters or any member over 512 bytes makes the **whole filter vanish**
(`src/dev_search.erl:174–214`). Twelve legacy channel IDs can cross
that boundary. `src/dev_search_engine.erl:87–115,202–204` asks only
for IDs and ranking scores and can turn an engine failure into an empty
list. The measured local index caps accessible hits at 1,000. Its rules
put words, typos, thumbnail, channel, attribute, exactness, release
presence, search rank and proximity ahead of explicit sort. Check actual
order before treating a requested sort as a guarantee.

## How the index is populated at this commit

| Producer | Selection and writes |
| --- | --- |
| Historical import | `scripts/import-chainquery-meili.mjs:676–708,1004–1015` maps Chainquery to outpoints, facets, title, names, tags, ranking and dates in `odysee_claims`. The frozen source is this operator import. |
| Node cache writes | `config.json:41–89`, `src/dev_search.erl:51–116,122–166`, `src/dev_search_engine.erl:48–80,184–200,214–250` accept channel, playlist and comment schemas or merely claim-name, load links, choose an explicit ID or uncommitted ID and asynchronously submit fields under a hashed key. No LBRY proof is required. Raw uploads are excluded. The isolated round-one device instead indexes every signed message when given a writable store. |
| Candidate worker | `scripts/candidate.sh:7–46,95`, `odysee-frontend/scripts/native-upload-search.mjs:9–56,69–138` poll exact query, verify items and channel ownership, collapse revisions and POST active tips under a hash of the root. The worker remembers submitted immutable IDs. A deletion emits no document and this launcher never removes its previous hit. The separate operator reindexer can reconcile removals. |

An anonymous GET snapshot with unchanged index metadata contained
651,306 rows. Only 649,090 had a legacy outpoint and the legacy import
source. These comprised 630,403 streams, 15,485 channels and 3,202
claim lists. The rest included 158 comments, 33 playlists, four native
projections and 2,021 other records. None belong in the frozen legacy image.
