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
    CID = write(#{<<"type">> => <<"channel">>, <<"title">> => <<"privateword">>}, Opts),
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

%% @doc Exercise an actual outpoint proof, including its unsigned hook
%% path. A signed lookalike may not stand in for that proof.
claim_admission_test() ->
    % Output zero from the transaction in lib_lbry_tx:task0_tx_hex/0.
    Raw = hb_util:decode(<<
        "AQAAAAEvboQ6jgqmn-4KfMU6Q0N2DcVIoW0Tv-sx-U9XHdroVAEAAABqRzBEAiAu50kdE0JNLQau"
        "JAfUjTKAIjFA3-GebRTO7dJgnRnpKwIgBppo7WzWgu5ELY45zn9y9edysSYUoKt3lsQtgX3iXOMB"
        "IQN4_zRMwfilRR57jzSGcLIMRK5EcErAXFn7k2rBpPJnaf____8CoIYBAAAAAAD96AG1MUFmZmFp"
        "cmUtQnJpZ2l0dGUtXy3Dp2EtZMOpcmFpbGxlLWVuLXBsZWluLWRpcmVjdC1NlwEBqihwVKkY6lo8"
        "WO1DINkvuMdUXVjivTKUHYJWuBj1pyvFqxa87P-WEmHl6gA2oNfiaqJHOAEO9gLgaDaQ12Ac_j35"
        "Jo5G37uSWnDNFiFuBG7Rfz2mCsUBCqsBCjDLIV0F8hgjsSCDE-3q-NevSy0tAKzFj6waHPQEJzUb"
        "O3mmNrcPWET2xpEzCVWlOxgSNUFmZmFpcmUgQnJpZ2l0dGUgXyDDp2EgZMOpcmFpbGxlIGVuIHBs"
        "ZWluIGRpcmVjdCAubXA0GIvLhh4iCXZpZGVvL21wNDIwPaFrgz8WnCHK62LKZhESJ0E_MPY8nS9S"
        "8qeHZD4IbDNO5pSeBYdc_pSoFqugLkkuGgROb25lKPqioNEGWgkIgAUQ6AIYighCMUFmZmFpcmUg"
        "QnJpZ2l0dGUgXyDDp2EgZMOpcmFpbGxlIGVuIHBsZWluIGRpcmVjdCBSQSo_aHR0cHM6Ly90aHVt"
        "YnMub2R5Y2RuLmNvbS9iNTdlODlmZWExZTMzY2E2YjdhYWU2OGY4Njc1YjI1Yi53ZWJwYgIIAW11"
        "dqkUtGLfyo8gMyP5xDdeQWDiV_YayniIrNavgxQAAAAAGXapFLRi38qPIDMj-cQ3XkFg4lf2Gsp4"
        "iKwAAAAA"
    >>),
    {ok, Msg} = lib_lbry_commitment:claim_output_message(Raw, 0),
    Opts = candidate(),
    Q = #{<<"where">> => iolist_to_binary(json:encode(
        #{<<"claim-id">> => maps:get(<<"claim-id">>, Msg)}))},
    write(maps:remove(<<"commitments">>, Msg), Opts),
    {ok, _} = hb_cache:write(Msg#{<<"claim-name">> := <<"forged">>}, Opts),
    ?assertEqual([], search(Q, Opts)),
    [Rule] = [R || R <- maps:get(<<"search-index-admit">>, Opts),
        maps:is_key(<<"projection">>, R)],
    Wrong = Rule#{<<"proof">> := #{<<"evidence">> => <<"other">>}},
    {ok, _} = hb_cache:write(Msg, Opts#{<<"search-index-admit">> := [Wrong]}),
    ?assertEqual([], search(Q, Opts)),
    ID = <<(maps:get(<<"txid">>, Msg))/binary, ":0">>,
    Frozen = test_lmdb(),
    Remote = Frozen#{<<"scope">> => remote},
    {ok, _} = hb_cache:write(Msg, Opts#{<<"search-index-segments">> => [Remote]}),
    ?assertEqual([], search(Q, Opts)),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    {Terms, Columns} = dev_search_index_text:project(#{<<"title">> => <<"sample">>}, Opts),
    Row = {-1, ID, Terms, Columns},
    dev_search_index_build:build(Frozen, Dir, 1, fun(0, 1) -> [Row] end, 1, Opts),
    {ok, _} = hb_cache:write(Msg, Opts#{<<"search-index-segments">> => [Frozen]}),
    ?assertEqual([], search(Q, Opts)),
    {ok, _} = hb_cache:write(Msg, Opts),
    ?assertEqual([ID], search(Q, Opts)),
    ?assertEqual([ID], search(Q#{<<"q">> => <<"direct">>}, Opts)),
    ?assertEqual([ID], search(where(#{<<"media">> => <<"video">>}), Opts)).

%% @doc Signed ANS-104 tags carry numbers as decimal text.
candidate_numbers_test() ->
    Opts = candidate(),
    ID = write((upload())#{<<"nsfw">> := <<"1">>, <<"release-time">> := <<"111">>}, Opts),
    write((upload())#{<<"release-time">> := <<"110">>}, Opts),
    ?assertEqual([ID], search(where(#{<<"nsfw">> => 1, <<"since">> => 111}), Opts)).

-endif.
