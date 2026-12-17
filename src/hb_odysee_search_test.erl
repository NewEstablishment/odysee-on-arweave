%%% @doc Exercise the node's search policy with signed uploads and legacy
%%% proofs. These application fixtures stay outside the device archive.
-module(hb_odysee_search_test).

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

test_lmdb() ->
    (hb_test_utils:test_store(hb_store_lmdb))#{<<"capacity">> => 512 * 1024 * 1024}.

where(Fields) ->
    #{<<"where">> => iolist_to_binary(json:encode(Fields))}.

%% @doc Sign a message and write it to the cache, which runs the hook. Returns
%% its signed ID.
write(Msg, Opts) ->
    Signed = hb_message:commit(Msg, Opts),
    {ok, _} = hb_cache:write(Signed, Opts),
    hb_message:id(Signed, signed, Opts).

%% @doc The results of a query, resolved through AO-Core.
search(Req, Opts) ->
    {ok, #{ <<"ids">> := IDs }} = request(Req, Opts),
    IDs.

request(Req, Opts) ->
    hb_ao:resolve(
        #{ <<"device">> => <<"search-index@1.0">> },
        Req#{ <<"path">> => <<"query">> },
        Opts
    ).

%% @doc The candidate's admission file is exercised through the real
%% cache hook. Unrelated signatures and field names must not leak.
candidate() ->
    {ok, Config} = hb_opts:load("config.json", #{}),
    Policy = maps:with([<<"search-index-admit">>, <<"search-index-fields">>,
        <<"search-index-weights">>, <<"search-index-date">>, <<"search-index-numbers">>,
        <<"search-index-fold">>, <<"search-index-flat">>, <<"search-index-filters">>,
        <<"search-index-withdrawals">>], Config),
    Store = test_lmdb(),
    Hook = #{<<"device">> => <<"search-index@1.0">>, <<"path">> => <<"index">>},
    Policy#{
        <<"store">> => [Store], <<"search-index-store">> => [Store],
        <<"priv-wallet">> => ar_wallet:new(), <<"on">> => #{<<"cache-write">> => [Hook]}
    }.

upload() ->
    #{<<"type">> => <<"video">>,
        <<"name">> => <<"newfilm">>, <<"data-id">> => hb_util:encode(crypto:strong_rand_bytes(32)),
        <<"release-time">> => 111, <<"title">> => <<"Botanical">>,
        <<"description">> => <<"Gardens https://fresh.example/unused s.odycdn.com/thumb">>,
        <<"amount">> => <<"invisible">>, <<"languages">> => [<<"en">>],
        <<"media">> => <<"video">>, <<"nsfw">> => 0,
        <<"content-type">> => <<"video/mp4">>, <<"tags">> => [<<" Green ">>, <<"landscape">>]}.

admission_test_() -> {timeout, 30, fun admission/0}.
admission() ->
    Opts = candidate(),
    Spoof = #{<<"claim-name">> => <<"forged">>, <<"title">> => <<"privateword">>},
    write(Spoof, Opts),
    write(Spoof#{<<"schema">> => <<"odysee-comment@1.0">>, <<"type">> => <<"upload">>}, Opts),
    write(Spoof#{<<"type">> => <<"comment">>}, Opts),
    write((upload())#{<<"type">> := <<"comment">>, <<"title">> := <<"privateword">>}, Opts),
    write(maps:remove(<<"title">>, (upload())#{<<"name">> := <<"privateword">>}), Opts),
    {ok, _} = hb_cache:write((upload())#{<<"title">> => <<"unsignedword">>}, Opts),
    Profile = write(#{<<"type">> => <<"channel">>, <<"title">> => <<"privateword">>}, Opts),
    % A channel is a reference@1.0 init naming its profile item.
    CID = write(#{<<"device">> => <<"reference@1.0">>, <<"reference-value">> => Profile}, Opts),
    ID = write((upload())#{<<"channel-id">> => CID}, Opts),
    ?assertEqual([ID], search(#{<<"q">> => <<"botanical gardens">>}, Opts)),
    ?assertEqual([ID], search(#{<<"channel">> => CID}, Opts)),
    ?assertEqual([ID], search(#{<<"where">> =>
        <<"{\"language\":\"en\",\"media\":\"video\",\"nsfw\":0,\"tag\":\"green\"}">>}, Opts)),
    Foreign = Opts#{<<"priv-wallet">> := ar_wallet:new()},
    write((upload())#{<<"channel-id">> => CID, <<"channel-name">> => <<"falseowner">>}, Foreign),
    ?assertEqual([ID], search(#{<<"channel">> => CID}, Opts)),
    lists:foreach(
        fun(Q) -> ?assertEqual({Q, []}, {Q, search(#{<<"q">> => Q}, Opts)}) end,
        [<<"privateword">>, <<"unsignedword">>, <<"title">>, <<"amount">>,
            <<"invisible">>, <<"fresh">>, <<"odycdn">>, <<"falseowner">>]
    ).

%% @doc A missing signed facet remains missing. When provided it must
%% come from the signed field even if the other metadata suggests otherwise.
signed_facets_test() ->
    Opts = candidate(),
    Root = maps:without([<<"media">>, <<"nsfw">>], upload()),
    A = write(Root, Opts),
    B = write(Root#{<<"media">> => <<"audio">>, <<"nsfw">> => 1}, Opts),
    ?assertEqual([B], search(where(#{<<"media">> => <<"audio">>, <<"nsfw">> => 1}), Opts)),
    ?assertEqual([], search(where(#{<<"media">> => <<"video">>}), Opts)),
    ?assertEqual([], search(where(#{<<"nsfw">> => 0}), Opts)),
    ?assertEqual([A], search(where(#{<<"claim-id">> => A, <<"fee">> => 0}), Opts)).

%% @doc Signed ANS-104 tags carry numbers as decimal text.
candidate_numbers_test() ->
    Opts = candidate(),
    ID = write((upload())#{<<"nsfw">> := <<"1">>, <<"release-time">> := <<"111">>}, Opts),
    write((upload())#{<<"release-time">> := <<"110">>}, Opts),
    ?assertEqual([ID], search(where(#{<<"nsfw">> => 1, <<"since">> => 111}), Opts)).

-endif.
