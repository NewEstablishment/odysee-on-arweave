%%% @doc Exercise the page's search requests against a signed upload and a
%%% decoded LBRY transaction, written through the node's own cache hook. The
%%% device knows neither kind of message; the page names their keys. These
%%% application fixtures stay outside the device archive.
-module(hb_odysee_search_test).

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

test_lmdb() ->
    (hb_test_utils:test_store(hb_store_lmdb))#{<<"capacity">> => 512 * 1024 * 1024}.

json(Fields) -> iolist_to_binary(json:encode(Fields)).

%% @doc Sign a message and write it to the cache, which runs the hook. Returns
%% its signed ID.
write(Msg, Opts) ->
    Signed = hb_message:commit(Msg, Opts),
    {ok, _} = hb_cache:write(Signed, Opts),
    hb_message:id(Signed, signed, Opts).

%% @doc The results of a query, resolved through AO-Core.
search(Req, Opts) ->
    {ok, #{ <<"ids">> := IDs }} =
        hb_ao:resolve(
            #{ <<"device">> => <<"search-index@1.0">> },
            Req#{ <<"path">> => <<"query">> },
            Opts
        ),
    IDs.

%% @doc The node's configured search hook over a fresh store.
candidate() ->
    {ok, Config} = hb_opts:load("config.json", #{}),
    Hooks = maps:get(<<"cache-write">>, maps:get(<<"on">>, Config)),
    [Hook] = [H || H = #{<<"device">> := <<"search-index@1.0">>} <- Hooks],
    Store = test_lmdb(),
    #{
        <<"store">> => [Store], <<"search-index-store">> => [Store],
        <<"priv-wallet">> => ar_wallet:new(), <<"on">> => #{<<"cache-write">> => [Hook]}
    }.

upload(Channel) ->
    #{<<"schema">> => <<"odysee-upload@1.0">>, <<"type">> => <<"upload">>,
        <<"name">> => <<"newfilm">>, <<"data-id">> => hb_util:encode(crypto:strong_rand_bytes(32)),
        <<"timestamp">> => 111, <<"title">> => <<"Botanical">>,
        <<"description">> => <<"Gardens https://fresh.example/unused s.odycdn.com/thumb">>,
        <<"languages">> => [<<"en">>], <<"media">> => <<"video">>, <<"nsfw">> => 0,
        <<"content-type">> => <<"video/mp4">>, <<"tags">> => [<<"green">>, <<"landscape">>],
        <<"channel-id">> => Channel}.

%% @doc The channel page's request: one channel, the mature tags and the
%% signed `nsfw' flag excluded, and the media types it did not select.
upload_filters_test_() -> {timeout, 30, fun upload_filters/0}.
upload_filters() ->
    Opts = candidate(),
    Channel = write(#{<<"schema">> => <<"odysee-profile@1.0">>, <<"title">> => <<"Grower">>}, Opts),
    Film = write(upload(Channel), Opts),
    Song = write((upload(Channel))#{<<"media">> := <<"audio">>, <<"title">> := <<"Botanical song">>}, Opts),
    Mature = write((upload(Channel))#{<<"nsfw">> := 1}, Opts),
    Tagged = write((upload(Channel))#{<<"tags">> := [<<"nsfw">>]}, Opts),
    Other = write(upload(<<"another-channel">>), Opts),
    Page = fun(Not) ->
        lists:sort(search(#{<<"q">> => <<"botanical gardens">>,
            <<"where">> => json(#{<<"channel-id">> => Channel}), <<"not">> => json(Not)}, Opts))
    end,
    Safe = #{<<"tags">> => [<<"mature">>, <<"nsfw">>], <<"nsfw">> => <<"1">>},
    ?assertEqual(lists:sort([Film, Song]), Page(Safe)),
    ?assertEqual([Film],
        Page(Safe#{<<"media">> => [<<"audio">>, <<"text">>, <<"image">>, <<"application">>]})),
    ?assertEqual(lists:sort([Film, Song, Mature, Tagged]), Page(#{<<"tags">> => <<"none">>})),
    ?assertEqual(lists:sort([Film, Song, Mature, Tagged, Other]),
        lists:sort(search(#{<<"q">> => <<"botanical">>,
            <<"where">> => json(#{<<"languages">> => <<"en">>, <<"name">> => <<"newfilm">>})}, Opts))),
    % A link in the text is not a word, and neither is a key name.
    lists:foreach(
        fun(Q) -> ?assertEqual({Q, []}, {Q, search(#{<<"q">> => Q}, Opts)}) end,
        [<<"fresh">>, <<"odycdn">>, <<"description">>, <<"media">>]
    ).

%% @doc A decoded LBRY transaction is indexed under its ID by the keys and
%% words of its claim outputs, like any other message.
transaction_test() ->
    % The transaction in lib_lbry_tx:task0_tx_hex/0.
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = lib_lbry_commitment:transaction_message(Raw),
    #{<<"outputs">> := #{<<"0">> := Output}} = Msg,
    Opts = candidate(),
    {ok, _} = hb_cache:write(Msg, Opts),
    [ID] = maps:keys(maps:get(<<"commitments">>, Msg)),
    ClaimID = maps:get(<<"claim-id">>, Output),
    Where = #{<<"where">> => json(#{<<"claim-id">> => ClaimID,
        <<"claim-name">> => maps:get(<<"claim-name">>, Output)})},
    ?assertEqual([ID], search(Where, Opts)),
    ?assertEqual([ID], search(Where#{<<"q">> => <<"direct">>}, Opts)),
    ?assertEqual([], search(#{<<"q">> => ClaimID}, Opts)),
    ?assertEqual([], search(Where#{<<"not">> => json(#{<<"claim-op">> => maps:get(<<"claim-op">>, Output)})}, Opts)).

%% @doc The content every page listing asks for (`hyperbeamSearch.ts'):
%% decoded LBRY claims by `claim-type', the page's uploads and channels by
%% `type', profile edits by `schema'.
page_kinds() ->
    #{
        <<"claim-type">> => [<<"stream">>, <<"repost">>, <<"channel">>, <<"collection">>],
        <<"type">> => [<<"video">>, <<"music">>, <<"image">>, <<"blog-post">>, <<"social-post">>,
            <<"channel">>],
        <<"schema">> => <<"odysee-profile-revision@1.0">>
    }.

%% @doc The device indexes every message the node caches, the page's own
%% published assets too. A page listing asks for content, so it finds a
%% decoded LBRY stream and an upload item (`nativeUploadItem', whose tags are
%% `Topic:<tag>' keys, read in lower case), never an asset. Tags match LBRY
%% `tags' and upload topics alike.
listing_kinds_test_() -> {timeout, 30, fun listing_kinds/0}.
listing_kinds() ->
    Opts = candidate(),
    {ok, Tx} = lib_lbry_commitment:transaction_message(binary:decode_hex(lib_lbry_tx:task0_tx_hex())),
    {ok, _} = hb_cache:write(Tx, Opts),
    [TxID] = maps:keys(maps:get(<<"commitments">>, Tx)),
    Asset = write(#{<<"content-type">> => <<"application/javascript">>,
        <<"body">> => <<"export function store(direct) { return direct; }">>}, Opts),
    Upload = write(#{<<"type">> => <<"video">>, <<"title">> => <<"Direct store tour">>,
        <<"name">> => <<"store-tour">>, <<"media-type">> => <<"video/mp4">>, <<"media">> => <<"video">>,
        <<"nsfw">> => <<"0">>, <<"topic:news">> => <<"News">>}, Opts),
    Find = fun(Fields) ->
        lists:sort(search(maps:map(fun(<<"q">>, V) -> V; (_, V) -> json(V) end, Fields), Opts))
    end,
    Kinds = page_kinds(),
    News = #{<<"tags">> => <<"news">>, <<"topic:news">> => <<"news">>},
    ?assertEqual(lists:sort([TxID, Asset, Upload]), Find(#{<<"q">> => <<"direct">>})),
    ?assertEqual(lists:sort([TxID, Upload]), Find(#{<<"q">> => <<"direct">>, <<"any">> => [Kinds]})),
    ?assertEqual(lists:sort([TxID, Upload]), Find(#{<<"any">> => [Kinds]})),
    ?assertEqual([Upload], Find(#{<<"any">> => [Kinds, News]})),
    ?assertEqual([TxID], Find(#{<<"any">> => [Kinds], <<"not">> => News})),
    ?assertEqual([], Find(#{<<"any">> => [#{<<"claim-type">> => <<"channel">>, <<"type">> => <<"channel">>}]})).

%% @doc The home page script's own listings, sent by the stock Lua device to
%% this index, find a decoded LBRY transaction by the keys of its claim
%% output, its English stream among them. The device accepts every request
%% that the script sends.
homepage_listings_test_() -> {timeout, 30, fun homepage_listings/0}.
homepage_listings() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = lib_lbry_commitment:transaction_message(Raw),
    #{<<"outputs">> := #{<<"0">> := Output}} = Msg,
    Opts = candidate(),
    {ok, _} = hb_cache:write(Msg, Opts),
    [ID] = maps:keys(maps:get(<<"commitments">>, Msg)),
    {ok, Script} = file:read_file("odysee-frontend/homepage/homepage.lua"),
    Lua = #{
        <<"device">> => <<"lua@5.3a">>,
        <<"module">> => #{
            <<"content-type">> => <<"application/lua">>,
            <<"body">> => <<Script/binary, (homepage_listings_lua())/binary>>
        }
    },
    Req = #{
        <<"path">> => <<"listings">>,
        <<"channel">> => maps:get(<<"signing-channel-id">>, Output),
        <<"name">> => maps:get(<<"claim-name">>, Output),
        <<"now">> => os:system_time(second) + 60
    },
    {ok, Found} = hb_ao:resolve(Lua, Req, Opts),
    ?assertMatch(
        #{
            <<"row">> := ID, <<"featured">> := ID, <<"named">> := ID,
            <<"excluded">> := <<>>, <<"tagged">> := <<>>, <<"language">> := ID,
            <<"later">> := <<>>, <<"earlier">> := <<>>
        },
        Found
    ),
    ?assertEqual(
        lists:duplicate(8, <<"ok">>),
        binary:split(maps:get(<<"statuses">>, Found), <<" ">>, [global])
    ).

%% @doc Appended to the script, so that it calls the script's own filters and
%% search. Each listing gives its IDs, and each search its status.
homepage_listings_lua() ->
    <<"
function listings(base, req)
    local statuses = {}
    local resolve = ao.resolve
    ao.resolve = function(request)
        local status, result = resolve(request)
        if request.path == '/~search-index@1.0/query' then table.insert(statuses, status) end
        return status, result
    end
    local now, month, channel = req.now, 30 * 86400, { req.channel }
    local function row(category, since, before)
        local where, exclude = category_filters(category)
        return table.concat(search({ where = where, exclude = exclude, since = since, before = before }), ' ')
    end
    local result = {
        row = row({ channelIds = channel }, now - month, now),
        excluded = row({ channelIds = channel, excludedChannelIds = channel }, now - month, now),
        tagged = row({ channelIds = channel, tags = { 'gaming' } }, now - month, now),
        language = row({ channelIds = channel, searchLanguages = { 'en' } }, now - month, now),
        later = row({ channelIds = channel }, now, now + month),
        earlier = row({ channelIds = channel }, now - 2 * month, now - month),
        featured = table.concat(search({
            where = { [CHANNEL_KEY] = channel, [STREAM_TYPE_KEY] = STREAM_TYPES },
            exclude = { [TAG_KEY] = EXCLUDED_TAG_LIST },
            before = now
        }), ' '),
        named = table.concat(search({ where = { [NAME_KEY] = { req.name } }, exclude = {} }), ' ')
    }
    ao.resolve = resolve
    result.statuses = table.concat(statuses, ' ')
    return result
end
">>.

-endif.
