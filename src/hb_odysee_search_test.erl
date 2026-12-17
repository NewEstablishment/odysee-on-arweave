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
    #{<<"schema">> => <<"odysee-upload@1.0">>, <<"type">> => <<"video">>,
        <<"name">> => <<"newfilm">>, <<"data-id">> => hb_util:encode(crypto:strong_rand_bytes(32)),
        <<"timestamp">> => 111, <<"title">> => <<"Botanical">>,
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
    write(Spoof#{<<"schema">> => <<"odysee-upload@1.0">>, <<"type">> => <<"comment">>}, Opts),
    write((upload())#{<<"type">> := <<"comment">>, <<"title">> := <<"privateword">>}, Opts),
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

%% @doc Numeric bindings survive the transition from structured integers
%% to signed decimal tags. A different time cannot rebind a revision.
numeric_binding_test() ->
    Opts = candidate(),
    Root = upload(),
    ID = write(Root, Opts),
    Fixed = maps:with([<<"schema">>, <<"name">>, <<"data-id">>], Root),
    Edit = Fixed#{
        <<"type">> => <<"upload">>, <<"revision-of">> => ID, <<"previous-version">> => ID,
        <<"revision">> => <<"1">>, <<"operation">> => <<"edit">>, <<"nsfw">> => <<"1">>,
        <<"media">> => <<"audio">>, <<"timestamp">> => <<"111">>
    },
    Q = where(#{<<"claim-id">> => ID, <<"media">> => <<"video">>}),
    write(Edit#{<<"timestamp">> := <<"112">>}, Opts),
    ?assertEqual([ID], search(Q, Opts)),
    New = write(Edit, Opts),
    ?assertEqual([New], search(Q, Opts)),
    ?assertEqual([New], search(where(#{<<"nsfw">> => 1}), Opts)).

%% @doc Verify replacement on the cache path, including foreign, gapped
%% and competing revisions, an old version reference and a deleted tip.
revisions_test_() -> {timeout, 30, fun revisions/0}.
revisions() ->
    Opts = candidate(),
    Root = upload(),
    ID = write(Root, Opts),
    Binding = maps:with([<<"schema">>, <<"name">>, <<"timestamp">>, <<"data-id">>], Root),
    Edit = Binding#{
        <<"type">> => <<"upload">>, <<"revision-of">> => ID, <<"previous-version">> => ID,
        <<"revision">> => 1, <<"operation">> => <<"edit">>, <<"title">> => <<"Changed">>,
        <<"tags">> => [], <<"version-ref">> => <<"old-ref">>
    },
    Ask = fun(Text) -> search(#{<<"q">> => Text}, Opts) end,
    write(Edit, Opts#{<<"priv-wallet">> := ar_wallet:new()}),
    write(Edit#{<<"name">> := <<"other">>}, Opts),
    write(Edit#{<<"revision">> := 3}, Opts),
    write(Edit#{<<"previous-version">> := <<"no">>}, Opts),
    write(Edit#{<<"state">> => <<"deleted">>}, Opts),
    ?assertEqual([ID], Ask(<<"botanical">>)),
    ?assertEqual([], Ask(<<"changed">>)),
    V1 = write(Edit, Opts),
    ?assertEqual([V1], Ask(<<"changed gardens">>)),
    ?assertEqual([], Ask(<<"botanical">>)),
    ?assertEqual([], search(#{<<"tag">> => <<"green">>}, Opts)),
    Alias = write(Edit#{<<"note">> => <<"unrelated">>}, Opts),
    ?assertEqual([min(Alias, V1)], Ask(<<"changed">>)),
    Next = Edit#{<<"revision">> := <<"2">>, <<"title">> := <<"Final">>,
        <<"previous-version">> := <<"old-ref">>, <<"version-ref">> := <<"new-ref">>},
    V2 = write(Next, Opts),
    ?assertEqual([V2], Ask(<<"final">>)),
    ?assertEqual([], Ask(<<"changed">>)),
    Delete = Next#{<<"revision">> := 3, <<"previous-version">> := V2,
        <<"operation">> := <<"delete">>, <<"state">> => <<"deleted">>},
    Tombstone = write(Delete, Opts),
    write(Next#{<<"revision">> := 4, <<"previous-version">> := Tombstone}, Opts),
    ?assertEqual([], Ask(<<"gardens">>)),
    ?assertMatch({ok, _}, hb_cache:read(V2, Opts)),
    write(Edit#{<<"title">> := <<"Second child">>}, Opts),
    ?assertEqual([ID], Ask(<<"botanical">>)),
    ?assertEqual([], Ask(<<"second">>)).

%% @doc The candidate declares two comparison fields as numbers even
%% though neither field supplies a numeric sort column.
candidate_numbers_test() ->
    Opts = candidate(),
    Root = upload(),
    ID = write(Root, Opts),
    Edit = (maps:with([<<"schema">>, <<"name">>, <<"timestamp">>, <<"data-id">>], Root))#{
        <<"type">> => <<"upload">>, <<"operation">> => <<"edit">>, <<"revision">> => 1,
        <<"revision-of">> => ID, <<"previous-version">> => ID, <<"title">> => <<"Updated">>,
        <<"revision-timestamp">> => 12, <<"nsfw">> => 0
    },
    A = write(Edit, Opts),
    B = write(Edit#{<<"revision-timestamp">> := <<"12">>}, Opts),
    C = write(Edit#{<<"nsfw">> := <<"0">>}, Opts),
    Q = where(#{<<"claim-id">> => ID, <<"nsfw">> => 0}),
    ?assertEqual([lists:min([A, B, C])], search(Q#{<<"q">> => <<"updated">>}, Opts)),
    write(Edit#{<<"nsfw">> := 1}, Opts),
    ?assertEqual([ID], search(Q, Opts)).

%% @doc These fields distinguish siblings but supply no search column.
%% They must not travel in the inherited metadata of a sparse edit.
candidate_compare_test() ->
    lists:foreach(
        fun(Field) ->
            Opts = candidate(),
            Root = upload(),
            ID = write(Root, Opts),
            Fixed = maps:with([<<"schema">>, <<"name">>, <<"timestamp">>, <<"data-id">>], Root),
            Edit = Fixed#{
                <<"type">> => <<"upload">>, <<"operation">> => <<"edit">>,
                <<"revision-of">> => ID, <<"previous-version">> => ID, <<"revision">> => 1,
                Field => <<"first">>
            },
            A = write(Edit, Opts),
            [Store] = dev_search_index_live:stores(Opts),
            {ok, {_, Effective}} = dev_search_index_versions:parent(Store, ID, 2, A, Opts),
            ?assertNot(maps:is_key(Field, Effective)),
            Q = where(#{<<"claim-id">> => ID}),
            ?assertEqual([A], search(Q, Opts)),
            write(Edit#{Field := <<"other">>}, Opts),
            ?assertEqual([ID], search(Q, Opts))
        end,
        [<<"thumbnail-url">>, <<"license">>, <<"license-url">>]
    ).

-endif.
