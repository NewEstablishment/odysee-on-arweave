%%% @doc Full-text discovery over immutable store segments and a writable
%%% tail. Configure `search-index-segments' with frozen stores and
%%% `search-index-store' with one writable store. To index signed public
%%% writes add this handler to `on/cache-write':
%%%
%%% ```
%%% #{ <<"device">> => <<"search-index@1.0">>, <<"path">> => <<"index">> }
%%% '''
%%%
%%% `GET /~search-index@1.0/query?q=green+tea&limit=20'
%%% returns ordered `ids', their integer `scores' and, for a full page,
%%% a `cursor' to pass to the next query. Every word and filter must match.
%%% Use `where' for exact fields and `signer' for the committer. A filtered
%%% listing without text defaults to `sort=newest'. Text queries default
%%% to `sort=relevance'. Hydrate and verify the IDs independently.
-module(dev_search_index).
-implements(<<"search-index@1.0">>).
-export([device_info/0, index/3, query/3]).

device_info() ->
    #{ exports => [<<"index">>, <<"query">>] }.

%% @doc Only the cache hook can supply the private kernel marker.
index(_Base, Req, Opts) ->
    case hb_private:get(<<"hook-caller">>, Req, Opts) of
        <<"kernel">> ->
            dev_search_index_live:write(
                hb_maps:get(<<"signed-ids">>, Req, [], Opts),
                hb_store:scope(dev_search_index_live:stores(Opts), local),
                Req,
                Opts
            );
        _ ->
            {error,
                #{
                    <<"status">> => 401,
                    <<"body">> => <<"Unauthorized caller.">>
                }
            }
    end.

%% @doc Read all configured segments under one query budget.
query(_Base, Req, Opts) ->
    dev_search_index_query:run(Req, Opts).

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

%% @doc The full suite runs both source and packaged tests in one VM.
%% Avoid reserving the stock 2 TiB address range for each small fixture.
test_lmdb() ->
    (hb_test_utils:test_store(hb_store_lmdb))#{<<"capacity">> => 512 * 1024 * 1024}.

%% @doc Node options with the index in a fresh store and the hook switched on.
test_opts() ->
    test_opts(hb_test_utils:test_store()).
test_opts(Store) ->
    #{
        <<"store">> => [Store],
        <<"search-index-store">> => [Store],
        <<"priv-wallet">> => ar_wallet:new(),
        <<"on">> =>
            #{
                <<"cache-write">> =>
                    [
                        #{
                            <<"device">> => <<"search-index@1.0">>,
                            <<"path">> => <<"index">>
                        }
                    ]
            }
    }.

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

%% @doc A message is found by a word of a value, in any case.
single_word_test() ->
    Opts = test_opts(),
    ID = write(#{ <<"headline">> => <<"The Quick brown fox">> }, Opts),
    write(#{ <<"headline">> => <<"A lazy dog">> }, Opts),
    ?assertEqual([ID], search(#{ <<"q">> => <<"quick">> }, Opts)),
    ?assertEqual([ID], search(#{ <<"q">> => <<"QUICK">> }, Opts)).

%% @doc A query of several words finds the messages that hold them all,
%% whichever values hold them, on each kind of store.
all_words_test() ->
    all_words(test_opts()).
all_words_lmdb_test() ->
    all_words(test_opts(test_lmdb())).
all_words(Opts) ->
    Both =
        write(
            #{ <<"headline">> => <<"apple pie">>, <<"note">> => <<"with cream">> },
            Opts
        ),
    write(#{ <<"headline">> => <<"apple tart">> }, Opts),
    write(#{ <<"headline">> => <<"cream cheese">> }, Opts),
    ?assertEqual([Both], search(#{ <<"q">> => <<"apple cream">> }, Opts)),
    ?assertEqual([Both], search(#{ <<"q">> => <<"cream pie apple">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"apple cheese">> }, Opts)).

%% @doc A word of a nested message, of a list, or of a long value of a nested
%% message finds the signed message that holds them, on each kind of store.
nested_word_test() ->
    nested_word(test_opts()).
nested_word_lmdb_test() ->
    nested_word(test_opts(test_lmdb())).
nested_word(Opts) ->
    ID =
        write(
            #{
                <<"headline">> => <<"outer">>,
                <<"shade">> => [<<"listed">>, <<"twice listed">>],
                <<"inner">> =>
                    #{
                        <<"deeper">> => #{ <<"note">> => <<"buried">> },
                        <<"text">> =>
                            binary:copy(<<"a long lazily loaded value ">>, 5)
                    }
            },
            Opts
        ),
    ?assertEqual([ID], search(#{ <<"q">> => <<"buried">> }, Opts)),
    ?assertEqual([ID], search(#{ <<"q">> => <<"listed twice">> }, Opts)),
    ?assertEqual([ID], search(#{ <<"q">> => <<"lazily outer">> }, Opts)).

%% @doc Commitments, private keys and identifiers are
%% not words of a message.
skipped_values_test() ->
    Opts = test_opts(),
    ID =
        write(
            #{
                <<"headline">> => <<"visible">>,
                <<"heading">> => <<"plain">>,
                <<"count">> => 4242,
                <<"ref">> => <<"abcdefgh-0123456789abcdef0123456789abcdef">>,
                <<"priv">> => #{ <<"note">> => <<"concealed">> }
            },
            Opts
        ),
    ?assertEqual([ID], search(#{ <<"q">> => <<"visible">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"httpsig">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"concealed">> }, Opts)),
    ?assertEqual([ID], search(#{ <<"q">> => <<"4242">> }, Opts)),
    ?assertEqual([ID], search(#{ <<"q">> => <<"heading">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"abcdefgh">> }, Opts)).

%% @doc A word that no message holds, and a query without words, find nothing.
unknown_word_test() ->
    Opts = test_opts(),
    write(#{ <<"headline">> => <<"something here">> }, Opts),
    ?assertEqual([], search(#{ <<"q">> => <<"absent">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"something absent">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"? !">> }, Opts)),
    ?assertEqual([], search(#{}, Opts)).

%% @doc Context and capped frequency outrank a planted one-word message.
ranking_test() ->
    Opts = test_opts(),
    Long = write(#{ <<"headline">> => <<"tea tea tea with milk and sugar">> }, Opts),
    Short = write(#{ <<"headline">> => <<"tea tea tea tea tea tea">> }, Opts),
    Middle = write(#{ <<"headline">> => <<"green tea leaves grow">> }, Opts),
    ?assertEqual(
        [Long, Middle, Short],
        search(#{ <<"q">> => <<"tea">> }, Opts)
    ).

%% @doc Search-after must preserve the same total order through ties.
paging_test() ->
    paging(test_opts()).
paging_lmdb_test() ->
    paging(test_opts(test_lmdb())).
paging(Opts) ->
    IDs =
        [
            write(
                #{
                    <<"headline">> => <<"page turner">>,
                    <<"n">> => <<"number ", (hb_util:bin(N))/binary>>
                },
                Opts
            )
        ||
            N <- lists:seq(1, 5)
        ],
    Query = #{ <<"q">> => <<"turner page">> },
    All = search(Query, Opts),
    ?assertEqual(lists:sort(IDs), lists:sort(All)),
    [First, Second, Third, Fourth, Fifth] = All,
    {ok, #{ <<"ids">> := A, <<"cursor">> := C1 }} =
        request(Query#{ <<"limit">> => 2 }, Opts),
    ?assertEqual([First, Second], A),
    {ok, #{ <<"ids">> := B, <<"cursor">> := C2 }} =
        request(Query#{ <<"limit">> => <<"2">>, <<"cursor">> => C1 }, Opts),
    ?assertEqual([Third, Fourth], B),
    ?assertEqual([Fifth], search(Query#{ <<"cursor">> => C2 }, Opts)),
    ?assertMatch(
        {error, #{ <<"status">> := 400 }},
        request(#{ <<"q">> => <<"turner">>, <<"cursor">> => C1 }, Opts)
    ).

%% @doc Reopen the same generation in a fresh VM with the plan atoms
%% interned in reverse order. The entire cursor must survive the restart.
cursor_restart_test_() -> {timeout, 60, fun cursor_restart/0}.

cursor_restart() ->
    Store = test_lmdb(),
    Terms = #{ <<"wturner">> => 1 },
    build(Store, [{-2, <<"first">>, Terms}, {-1, <<"second">>, Terms}]),
    ok = hb_store:stop(Store),
    Path = <<"/~search-index@1.0/query?q=turner&limit=1">>,
    First = fun(Node) ->
        {ok, Page} = hb_http:get(Node, Path, #{}),
        IDs = hb_util:message_to_ordered_list(hb_maps:get(<<"ids">>, Page)),
        ?assertEqual([<<"first">>], IDs),
        hb_maps:get(<<"cursor">>, Page)
    end,
    Keys = [<<"groups">>, <<"ranges">>],
    Cursor = cursor_node(Store, Keys, First),
    cursor_node(Store, lists:reverse(Keys), fun(Node) ->
        ?assertEqual(Cursor, First(Node)),
        Next = <<Path/binary, "&cursor=", Cursor/binary>>,
        {ok, Page} = hb_http:get(Node, Next, #{}),
        IDs = hb_util:message_to_ordered_list(hb_maps:get(<<"ids">>, Page)),
        ?assertEqual([<<"second">>], IDs)
    end).

%% @doc Use standard I/O so the peers need neither distribution nor epmd.
cursor_node(Store, Keys, Test) ->
    {ok, Peer, _} = peer:start_link(#{connection => standard_io, args => ["+S", "2"]}),
    try
        [peer:call(Peer, erlang, binary_to_atom, [Key]) || Key <- Keys],
        ok = peer:call(Peer, code, add_paths, [code:get_path()]),
        {ok, _} = peer:call(Peer, application, ensure_all_started, [[hackney, prometheus]]),
        Opts = #{
            <<"port">> => 0,
            <<"search-index-segments">> => [Store#{<<"read-only">> => true}]
        },
        Test(peer:call(Peer, hb_http_server, start_node, [Opts]))
    after
        peer:stop(Peer)
    end.

%% @doc Writing a message again leaves one key for each of its words.
reindex_test() ->
    Opts = #{ <<"search-index-store">> := Store } = test_opts(),
    Signed = hb_message:commit(#{ <<"headline">> => <<"written twice">> }, Opts),
    {ok, _} = hb_cache:write(Signed, Opts),
    {ok, _} = hb_cache:write(Signed, Opts),
    ID = hb_message:id(Signed, signed, Opts),
    ?assertEqual([ID], search(#{ <<"q">> => <<"twice">> }, Opts)),
    ?assertEqual(
        {ok, [<<"999999999999999", ID/binary>>]},
        hb_store:list(Store, <<"~search-index@1.0/s1/live/", (hb_util:encode(<<"wtwice">>))/binary>>, Opts)
    ).

%% @doc An unsigned message is not indexed, and neither is any message on a
%% node without a store for the index.
unindexed_test() ->
    Opts = test_opts(),
    {ok, _} = hb_cache:write(#{ <<"headline">> => <<"unsigned words">> }, Opts),
    ?assertEqual([], search(#{ <<"q">> => <<"unsigned">> }, Opts)),
    Without = maps:remove(<<"search-index-store">>, Opts),
    write(#{ <<"headline">> => <<"unsigned words">> }, Without),
    ?assertEqual([], search(#{ <<"q">> => <<"unsigned">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"unsigned">> }, Without)).

%% @doc A link that the node does not hold, and a link that is not to an ID,
%% do not stop the write, or the indexing of the other values.
unreadable_link_test() ->
    Opts = test_opts(),
    Missing = hb_util:human_id(crypto:strong_rand_bytes(32)),
    ID =
        write(
            #{
                <<"headline">> => <<"dangling">>,
                <<"missing">> => <<"ao:", Missing/binary>>,
                <<"elsewhere">> => <<"ao://example.invalid/remote">>
            },
            Opts
        ),
    ?assertEqual([ID], search(#{ <<"q">> => <<"dangling">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"remote">> }, Opts)).

%% @doc On a node, a query over HTTP finds a written message, and a request
%% over HTTP to the hook's handler is refused -- with a forged private key
%% also -- and changes nothing in the index.
http_test() ->
    Opts = #{ <<"search-index-store">> := Store } = (test_opts())#{<<"search-index-date">> => <<"day">>},
    Static = test_lmdb(),
    Frozen = hb_util:human_id(crypto:strong_rand_bytes(32)),
    build(Static, [{-1, Frozen, #{ <<"wofficial">> => 0 }}]),
    Node =
        hb_http_server:start_node(
            Opts#{
                <<"port">> => 0,
                <<"search-index-segments">> => [Static],
                <<"match-index">> => [Store],
                <<"on">> =>
                    #{
                        <<"cache-write">> =>
                            [
                                #{
                                    <<"device">> => <<"match@1.0">>,
                                    <<"path">> => <<"index">>
                                },
                                #{
                                    <<"device">> => <<"search-index@1.0">>,
                                    <<"path">> => <<"index">>
                                }
                            ]
                    }
            }
        ),
    ID = write(#{ <<"headline">> => <<"official words">>, <<"day">> => 2 }, Opts),
    Query =
        fun(Words) ->
            {ok, Res} =
                hb_http:get(
                    Node,
                    <<"/~search-index@1.0/query?q=", Words/binary>>,
                    #{}
                ),
            hb_util:message_to_ordered_list(hb_maps:get(<<"ids">>, Res))
        end,
    ?assertEqual([ID, Frozen], Query(<<"official">>)),
    ?assertEqual([ID], Query(<<"words+official">>)),
    ?assertMatch(
        {error, #{ <<"status">> := 401 }},
        hb_http:post(
            Node,
            #{
                <<"path">> => <<"/~search-index@1.0/index">>,
                <<"body">> => #{ <<"headline">> => <<"official planted">> },
                <<"signed-ids">> =>
                    [hb_util:human_id(crypto:strong_rand_bytes(32))],
                <<"priv">> => #{ <<"hook-caller">> => <<"kernel">> }
            },
            #{}
        )
    ),
    ?assertEqual([], Query(<<"planted">>)),
    ?assertEqual([ID, Frozen], Query(<<"official">>)),
    ?assertEqual(
        {error, not_found},
        hb_store:list(Store, <<"~search-index@1.0/s1/live/", (hb_util:encode(<<"wplanted">>))/binary>>, Opts)
    ).

%% @doc Build a genuine immutable segment in an isolated test store.
build(Store, Rows) ->
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(
        Store, Dir, length(Rows),
        fun(Offset, N) -> lists:sublist(Rows, Offset + 1, N) end,
        2
    ).

%% @doc Unicode normalization covers compatibility forms and multi-codepoint
%% folds. Unsegmented text is an exact run.
unicode_test() ->
    Opts = test_opts(),
    ID = write(#{ <<"headline">> => <<"Ｓtraße 東京駅"/utf8>> }, Opts),
    ?assertEqual([ID], search(#{ <<"q">> => <<"STRASSE">> }, Opts)),
    ?assertEqual([ID], search(#{ <<"q">> => <<"東京駅"/utf8>> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"東京"/utf8>> }, Opts)).

%% @doc A link ends at Unicode whitespace even before normalization.
link_no_break_space_test() -> after_link(16#A0).
link_line_separator_test() -> after_link(16#2028).

after_link(Separator) ->
    Msg = #{<<"prose">> => <<"before https://example.org/inside", Separator/utf8, "after">>},
    Opts = #{<<"search-index-fields">> => [<<"prose">>]},
    {Terms, _} = dev_search_index_text:project(Msg, Opts),
    ?assert(is_map_key(<<"wbefore">>, Terms)),
    ?assertNot(is_map_key(<<"winside">>, Terms)),
    ?assert(is_map_key(<<"wafter">>, Terms)).

%% @doc Filters are exact, do not split phrases, and derive the signer
%% from the selected commitment even when the body names another signer.
filters_test() ->
    Opts = (test_opts())#{
        <<"search-index-flat">> => [<<"shelf">>, <<"shade">>, <<"genre">>],
        <<"search-index-fold">> => [<<"shade">>], <<"search-index-date">> => <<"day">>
    },
    Signed = hb_message:commit(
        #{
            <<"headline">> => <<"music to relax">>,
            <<"genre">> => <<"stream">>,
            <<"shelf">> => <<"CaseSensitive">>,
            <<"shade">> => [<<"New Wave">>, <<"other">>],
            <<"signer">> => <<"impostor">>,
            <<"day">> => 10
        },
        Opts
    ),
    {ok, _} = hb_cache:write(Signed, Opts),
    ID = hb_message:id(Signed, signed, Opts),
    Signer = hb_util:deep_get(
        [ID, <<"committer">>], maps:get(<<"commitments">>, Signed), Opts
    ),
    ?assert(is_binary(Signer)),
    New = write(#{ <<"shade">> => <<"new wave">>, <<"day">> => 20 }, Opts),
    Shade = #{ <<"shade">> => <<"NEW WAVE">> },
    ?assertEqual([New, ID], search(Shade, Opts)),
    ?assertEqual([], search(#{ <<"shade">> => <<"wave">> }, Opts)),
    ?assertEqual([], search(#{ <<"shelf">> => <<"casesensitive">> }, Opts)),
    ?assertEqual([], search(#{ <<"signer">> => <<"impostor">> }, Opts)),
    ?assertEqual(
        [ID],
        search(
            Shade#{
                <<"q">> => <<"relax">>,
                <<"genre">> => <<"stream">>,
                <<"shelf">> => <<"CaseSensitive">>,
                <<"signer">> => Signer
            },
            Opts
        )
    ).

%% @doc Neither a partial publication nor an interrupted generation is
%% a complete result. A configured incomplete segment fails the page.
publication_test() ->
    Opts = #{ <<"search-index-store">> := Store } = test_opts(),
    Key = hb_util:encode(<<"worphan">>),
    ID = hb_util:encode(crypto:strong_rand_bytes(32)),
    Path = <<"~search-index@1.0/s1/live/", Key/binary, "/999999999999999", ID/binary>>,
    ok = hb_store:write(Store, #{ Path => <<>> }, Opts),
    ?assertEqual([], search(#{ <<"q">> => <<"orphan">> }, Opts)),
    ok = hb_store:write(Store, #{ <<"~search-index@1.0/s1/state">> => <<"building">> }, Opts),
    ?assertMatch(
        {error, #{ <<"status">> := 503 }},
        request(#{ <<"q">> => <<"word">> }, Opts#{ <<"search-index-segments">> => Store })
    ).

%% @doc Simulate a short write by truncating a spilled run before the
%% next window. The store remains unreadable and cannot be built over.
incomplete_build_test_() -> {timeout, 30, fun incomplete_build/0}.
incomplete_build() ->
    Store = test_lmdb(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Source =
        fun(0, N) ->
            [
                {I - N, hb_util:bin(I), #{ <<"wpartial">> => 1 }}
            ||
                I <- lists:seq(0, N - 1)
            ];
           (16384, 1) ->
            {ok, [Run]} = file:list_dir(Dir),
            ok = file:write_file(filename:join(Dir, Run), <<>>),
            [{0, <<"last">>, #{}}]
        end,
    try
        ?assertError(
            {'build-failed', _},
            dev_search_index_build:build(Store, Dir, 16385, Source, 1)
        ),
        ?assertEqual({ok, <<"building">>}, hb_store:read(Store, <<"~search-index@1.0/s1/state">>, #{})),
        ?assertError({badmatch, {ok, <<"building">>}}, build(Store, [{0, <<"x">>, #{}}]))
    after
        ok = file:del_dir_r(Dir)
    end.

%% @doc Require the last locator read to fit, even when positions are known.
budget_test() ->
    Static = hb_test_utils:test_store(),
    build(Static, [{-1, <<"first">>, #{ <<"wbudget">> => 2 }}]),
    Opts = #{ <<"search-index-segments">> => [Static] },
    Req = #{ <<"q">> => <<"budget">> },
    ?assertEqual([<<"first">>], search(Req, Opts)),
    ?assertMatch(
        {error, #{ <<"status">> := 422, <<"body">> := <<"query-budget-exceeded">> }},
        request(Req, Opts#{ <<"search-index-max-calls">> => 2 })
    ).

%% @doc Reject an expensive query before lookup. A binary containing a
%% million tokens cannot crowd out a separate small headline.
input_bounds_test() ->
    Opts = (test_opts())#{
        <<"search-index-flat">> => [<<"shade">>], <<"search-index-fold">> => [<<"shade">>]
    },
    lists:foreach(
        fun(Req) ->
            ?assertMatch({error, #{ <<"status">> := 400 }}, request(Req, Opts))
        end,
        [
            #{ <<"q">> => binary:copy(<<"abc ">>, 500) },
            #{ <<"q">> => binary:copy(<<"x">>, 2049) },
            #{ <<"limit">> => <<"NaN">> },
            #{ <<"limit">> => 0 },
            #{ <<"limit">> => 101 },
            #{ <<"sort">> => <<"price">> },
            #{ <<"q">> => <<255>> },
            #{ <<"q">> => <<"word">>, <<"cursor">> => <<"bad">> },
            #{ <<"cursor">> => <<"bad">> },
            #{ <<"shade">> => binary:copy(<<16#FDFA/utf8>>, 32) },
            #{ <<"filter">> => <<"genre=video">> },
            #{ <<"offset">> => 0 },
            #{ <<"shade">> => <<>> }
        ]
    ),
    Huge = << <<(integer_to_binary(I))/binary, 32>> || I <- lists:seq(10, 1000009) >>,
    Terms = dev_search_index_text:document(
        #{
            <<"body">> => Huge,
            <<"headline">> => <<"surviving headline">>,
            <<"broken">> => <<255>>
        },
        #{}
    ),
    ?assertNot(is_map_key(<<"w100">>, Terms)),
    ?assert(is_map_key(<<"wsurviving">>, Terms)),
    Short = iolist_to_binary([[integer_to_binary(N), 32] || N <- lists:seq(10, 3010)]),
    Limited = dev_search_index_text:document(#{ <<"body">> => Short }, #{}),
    ?assertEqual(1001, map_size(Limited)).

%% @doc A linked query must not read even a locally available message
%% before the device has a chance to enforce its work budget.
scalar_query_test() ->
    Opts = test_opts(),
    {ok, ID} = hb_cache:write(<<"linked text">>, Opts),
    Link = {link, <<"ao:", ID/binary>>, #{}},
    ?assertMatch(
        {error, #{ <<"status">> := 400 }},
        dev_search_index_query:run(#{ <<"q">> => Link }, Opts)
    ).

%% @doc Each simultaneous signed writer contributes exactly one result.
concurrent_test_() -> {timeout, 60, fun concurrent/0}.
concurrent() ->
    Opts = test_opts(test_lmdb()),
    Parent = self(),
    Pids = [
        spawn_monitor(
            fun() ->
                ID = write(#{ <<"headline">> => <<"shared">>, <<"n">> => I }, Opts),
                Parent ! {self(), ID}
            end
        )
    ||
        I <- lists:seq(1, 16)
    ],
    IDs = [
        receive
            {Pid, ID} -> erlang:demonitor(Ref, [flush]), ID;
            {'DOWN', Ref, process, Pid, Reason} -> error(Reason)
        end
    ||
        {Pid, Ref} <- Pids
    ],
    ?assertEqual(lists:sort(IDs), search(#{ <<"q">> => <<"shared">> }, Opts)).

%% @doc An exact multi-segment page can straddle score and time ties.
merged_test() ->
    A = hb_test_utils:test_store(),
    B = hb_test_utils:test_store(),
    Terms = #{ <<"wacross">> => 0, dev_search_index_text:filter(<<"shade">>, <<"first">>) => 0 },
    build(A, [{-4, <<"a">>, Terms}, {-2, <<"b">>, Terms}]),
    build(B, [{-4, <<"z">>, Terms}, {-1, <<"c">>, Terms#{ <<"wacross">> := 2 }}]),
    Opts = (test_opts())#{<<"search-index-segments">> => [A, B],
        <<"search-index-date">> => <<"day">>, <<"search-index-flat">> => [<<"shade">>]},
    ID = write(#{ <<"headline">> => <<"across">>, <<"day">> => 3 }, Opts),
    Q = #{ <<"q">> => <<"across">>, <<"limit">> => 2 },
    {ok, #{ <<"ids">> := First, <<"cursor">> := Cursor }} = request(Q, Opts),
    ?assertEqual([<<"c">>, <<"a">>], First),
    ?assertMatch(
        {error, #{ <<"status">> := 400 }},
        request(Q#{ <<"cursor">> => Cursor }, Opts#{ <<"search-index-segments">> => [A] })
    ),
    ?assertEqual([<<"z">>, ID], search(Q#{ <<"cursor">> => Cursor }, Opts)),
    ?assertEqual([<<"a">>, <<"z">>], search(Q#{ <<"sort">> => <<"newest">> }, Opts)),
    ?assertEqual(
        [<<"a">>, <<"z">>, <<"b">>, <<"c">>],
        search(#{ <<"shade">> => <<"first">> }, Opts)
    ).

%% @doc Cross 64-bit lanes, two leaf boundaries and an empty middle
%% window. A late high score must displace every early low score.
blocks_test_() -> {timeout, 90, fun blocks/0}.
blocks() ->
    Store = test_lmdb(),
    ID = fun(N) -> integer_to_binary(100000 + N) end,
    Rows = [
        begin
            Base = #{ <<"wfull">> => N rem 4, dev_search_index_text:filter(<<"genre">>, <<"video">>) => 0 },
            Terms = case N rem 777 =:= 0 andalso N div 16384 =/= 1 of
                true -> Base#{ <<"wsparse">> => N div 16384 };
                false -> Base
            end,
            {N - 34000, ID(N), Terms}
        end
    ||
        N <- lists:seq(0, 33999)
    ],
    build(Store, Rows),
    Opts = #{<<"search-index-segments">> => [Store], <<"search-index-flat">> => [<<"genre">>]},
    Q = #{ <<"q">> => <<"full">>, <<"genre">> => <<"video">> },
    ?assertEqual([ID(N) || N <- lists:seq(3, 79, 4)], search(Q, Opts)),
    ?assertEqual(
        [ID(33411), ID(0), ID(777)],
        search(
            #{ <<"q">> => <<"sparse">>, <<"genre">> => <<"video">>, <<"limit">> => 3 },
            Opts
        )
    ).

numeric_fields() ->
    #{<<"search-index-fields">> => [<<"headline">>],
        <<"search-index-numbers">> => [<<"length">>, <<"cost">>]}.

%% @doc Mix a fresh writable store with a closed extended image. These
%% predicates must apply to the union before cutting a result page.
selection_test_() -> {timeout, 30, fun selection/0}.
selection() ->
    Fields = (numeric_fields())#{
        <<"search-index-fold">> => [<<"shade">>],
        <<"search-index-filters">> => [<<"locale">>, <<"flag">>, <<"shelf">>, <<"shade">>]
    },
    Store = test_lmdb(),
    Tail = test_lmdb(),
    Opts = Fields#{<<"search-index-store">> => Tail, <<"search-index-segments">> => [Store]},
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Rows = [
        fixture(50, <<"a">>, <<"A">>, <<"green garden tea">>, [<<"red">>], 80, 9),
        fixture(40, <<"b">>, <<"B">>, <<"green tea">>, [<<"red">>, <<"blue">>], 30, 1),
        fixture(40, <<"c">>, <<"C">>, <<"other">>, [<<"blue">>], -1, 5),
        fixture(0, <<"z">>, <<"C">>, <<"green">>, [], 60, 4)
    ],
    dev_search_index_build:build(Store, Dir, 4, fun(0, 4) -> Rows end, 1, Fields),
    {_, _, Terms, Attrs} = fixture(45, <<"d">>, <<"D">>, <<"green tea">>, [<<"red">>], 40, 7),
    ok = dev_search_index_live:publish(Tail, 45, <<"d">>, Terms, Attrs, Opts),
    Ask = fun(W) -> #{<<"where">> => iolist_to_binary(json:encode(W))} end,
    Group = Ask(#{<<"shelf">> => [<<"B">>, <<"D">>, <<"A">>],
        <<"not-shelf">> => <<"A">>, <<"locale">> => [<<"de">>, <<"en">>]}),
    ?assertEqual([<<"d">>, <<"b">>], search(Group, Opts)),
    ?assertEqual([<<"b">>], search(Ask(#{<<"all-shade">> => [<<"RED">>, <<"blue">>]}), Opts)),
    Shade = Ask(#{<<"shade">> => [<<"red">>, <<"blue">>], <<"not-shade">> => [<<"red">>]}),
    ?assertEqual([<<"c">>], search(Shade, Opts)),
    Dates = Ask(#{<<"flag">> => 0, <<"since">> => 40, <<"until">> => 45}),
    ?assertEqual([<<"d">>, <<"b">>, <<"c">>], search(Dates, Opts)),
    ?assertEqual([<<"b">>, <<"c">>], search(Ask(#{<<"since">> => 40, <<"until">> => 40}), Opts)),
    ?assertEqual([<<"a">>, <<"d">>], search(Ask(#{<<"not-shelf">> => [<<"B">>, <<"C">>]}), Opts)),
    ?assertEqual([<<"b">>, <<"c">>, <<"d">>], search(Dates#{<<"sort">> => <<"oldest">>}, Opts)),
    Interval = Ask(#{<<"flag">> => 0, <<"min-length">> => 30, <<"max-length">> => 40}),
    ?assertEqual([<<"d">>, <<"b">>], search(Interval, Opts)),
    ?assertEqual([<<"b">>, <<"c">>, <<"d">>], search(Dates#{<<"sort">> => <<"cost-asc">>}, Opts)),
    ?assertEqual([<<"d">>, <<"c">>, <<"b">>], search(Dates#{<<"sort">> => <<"cost-desc">>}, Opts)),
    Phrase = #{<<"mode">> => <<"phrase">>, <<"q">> => <<"green tea">>},
    ?assertEqual([<<"d">>, <<"b">>], search(Phrase, Opts)),
    ?assertEqual([], search(Phrase#{<<"q">> => <<"tea green">>}, Opts)),
    ?assertEqual([<<"a">>, <<"d">>, <<"b">>], search(#{
        <<"mode">> => <<"prefix">>, <<"q">> => <<"green te">>, <<"sort">> => <<"newest">>
    }, Opts)),
    ?assertEqual([<<"a">>, <<"c">>], search(#{
        <<"mode">> => <<"any">>, <<"q">> => <<"other garden">>, <<"sort">> => <<"newest">>
    }, Opts)),
    lists:foreach(
        fun(S) ->
            Req = Dates#{<<"sort">> => S, <<"limit">> => 1},
            ?assertEqual(search(Dates#{<<"sort">> => S}, Opts), pages(Req, Opts)),
            {ok, #{<<"cursor">> := Cursor}} = request(Req, Opts),
            ?assertMatch({error, #{<<"status">> := 400}},
                request(Group#{<<"sort">> => S, <<"cursor">> => Cursor}, Opts))
        end,
        [<<"newest">>, <<"oldest">>, <<"cost-desc">>, <<"cost-asc">>]
    ),
    ?assertMatch({error, #{<<"status">> := 422}},
        request(Group, Opts#{<<"search-index-max-calls">> => 3})).

fixture(T, ID, Shelf, Headline, Shades, D, A) ->
    Words = dev_search_index_text:split(Headline),
    Filters = [{<<"shelf">>, Shelf}, {<<"locale">>, <<"en">>}, {<<"flag">>, <<"0">>} |
        [{<<"shade">>, Shade} || Shade <- Shades]],
    Terms = maps:from_keys([<<"*">>] ++ [<<$w, W/binary>> || W <- Words] ++
        [dev_search_index_text:filter(K, V) || {K, V} <- Filters], 0),
    {-T, ID, Terms, {[D, A], dev_search_index_text:sequence(Words)}}.

pages(Req, Opts) ->
    {ok, Page = #{<<"ids">> := IDs}} = request(Req, Opts),
    case maps:find(<<"cursor">>, Page) of
        error -> IDs;
        {ok, Cursor} -> IDs ++ pages(Req#{<<"cursor">> => Cursor}, Opts)
    end.

%% @doc Two different locators can have the same routing hash. Check
%% both outcomes against a real segment. Include a second phrase block,
%% a value boundary and explicit refusal of the previous format.
columns_test() ->
    Store = test_lmdb(),
    A = <<"50902">>,
    B = <<"60903">>,
    ?assertEqual(erlang:phash2(A, 1 bsl 32), erlang:phash2(B, 1 bsl 32)),
    Fields = #{<<"search-index-fields">> => [<<"headline">>, <<"label">>]},
    Opts = Fields#{<<"search-index-segments">> => [Store]},
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Rows = [
        begin
            ID = case I of 17 -> A; _ -> integer_to_binary(I) end,
            Headline = case I of 17 -> <<"green tea">>; _ -> <<"green">> end,
            {Terms, Details} = dev_search_index_text:project(
                #{<<"headline">> => Headline, <<"label">> => <<"tea">>}, Fields
            ),
            {I - 18, ID, Terms, Details}
        end
    ||
        I <- lists:seq(1, 17)
    ],
    dev_search_index_build:build(Store, Dir, 17, fun(0, 17) -> Rows end, 1, Fields),
    ?assertNot(dev_search_index_column:absent(Store, A, Opts)),
    ?assert(dev_search_index_column:absent(Store, B, Opts)),
    Phrase = #{<<"q">> => <<"green tea">>, <<"mode">> => <<"phrase">>},
    ?assertEqual([A], search(Phrase, Opts)),
    ?assertEqual([], search(Phrase#{<<"q">> => <<"tea green">>}, Opts)),
    ok = hb_store:write(Store, #{<<"~search-index@1.0/s1/state">> => <<2, 17:32, 0:128>>}, Opts),
    ?assertMatch({error, #{<<"status">> := 503}}, request(Phrase, Opts)).

%% @doc The compact spelling of an exact value cannot merge two
%% different strings or bleed into another field with the same value.
exact_keys_test() ->
    Key = fun(Field, V) ->
        dev_search_index_block:term(true, dev_search_index_text:filter(Field, V))
    end,
    ID = <<"ab0123456789ab0123456789">>,
    Short = Key(<<"first">>, ID),
    ?assert(byte_size(Short) < byte_size(Key(<<"first">>, string:uppercase(ID)))),
    ?assertNotEqual(Short, Key(<<"second">>, ID)),
    ?assertNotEqual(Short, Key(<<"first">>, binary:decode_hex(ID))),
    ?assertNotEqual(Short, Key(<<"first">>, <<"xy0123456789ab0123456789">>)).

%% @doc A phrase containing two equal words cannot bridge two values.
%% Every neighbouring pair must match in order even when the initial
%% placement has collisions or the encoder stores literal text.
phrase_positions_test() ->
    Store = test_lmdb(),
    Fields = numeric_fields(),
    Opts = Fields#{<<"search-index-segments">> => [Store]},
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Row = fun(I, N) ->
        Words = [integer_to_binary(K) || K <- lists:seq(1000, N)],
        Headline = iolist_to_binary(lists:join(<<" ">>, Words)),
        {Terms, D} = dev_search_index_text:project(#{<<"headline">> => [Headline, Headline]}, Fields),
        {-I, integer_to_binary(I), Terms, D}
    end,
    Rows = [Row(2, 1200), Row(1, 3100)],
    dev_search_index_build:build(Store, Dir, 2, fun(0, 2) -> Rows end, 1, Fields),
    Ask = fun(A, B) ->
        search(#{<<"q">> => <<A/binary, " ", B/binary>>, <<"mode">> => <<"phrase">>}, Opts)
    end,
    lists:foreach(
        fun(K) ->
            A = integer_to_binary(K),
            B = integer_to_binary(K + 1),
            ?assertEqual([<<"2">>, <<"1">>], Ask(A, B)),
            ?assertEqual([], Ask(B, A))
        end,
        lists:seq(1000, 1199, 7)
    ),
    ?assertEqual([], Ask(<<"1200">>, <<"1000">>)),
    ?assertEqual([], Ask(<<"1000">>, <<"1000">>)).

%% @doc Count before deduplication and include flat parameters. Whitespace
%% keeps the JSON valid at both sides of the byte boundary.
selection_bounds_test() ->
    Max = iolist_to_binary(json:encode(#{<<"shelf">> => lists:seq(1, 2048)})),
    Padded = <<Max/binary, (binary:copy(<<" ">>, 128 * 1024 - byte_size(Max)))/binary>>,
    Opts = (test_opts())#{
        <<"search-index-flat">> => [<<"genre">>],
        <<"search-index-filters">> => [<<"shelf">>, <<"genre">>, <<"shade">>]
    },
    ?assertEqual([], search(#{<<"where">> => Padded}, Opts)),
    ?assertMatch({error, #{<<"status">> := 400}},
        request(#{<<"where">> => Max, <<"genre">> => <<"item">>}, Opts)),
    lists:foreach(
        fun(W) ->
            ?assertMatch({error, #{<<"status">> := 400}},
                request(#{<<"where">> => W}, Opts))
        end,
        [<<"[">>, <<"[]">>, <<"{\"shade\":[]}">>, <<"{\"missing\":0}">>,
            <<"{\"since\":-1}">>, <<"{\"shade\":\"a\",\"until\":1.5}">>,
            iolist_to_binary(json:encode(#{<<"shade">> => lists:seq(1, 2049)})),
            iolist_to_binary(json:encode(#{<<"shade">> => lists:duplicate(300, <<"a">>),
                <<"not-shade">> => lists:duplicate(1749, <<"b">>)})),
            <<Padded/binary, " ">>]
    ).

%% @doc With no schema, names and values each contribute one occurrence.
%% The literal escape also permits a key that looks like an operator.
unfamiliar_fields_test() ->
    Opts = test_opts(),
    Msg = #{<<"headline">> => <<"Habitat">>, <<"colour">> => <<"Ochre">>,
        <<"weight-kg">> => 42, <<"not-blue">> => <<"navy">>},
    ID = write(Msg, Opts),
    lists:foreach(
        fun(W) ->
            {ok, #{<<"ids">> := [ID], <<"scores">> := [Score]}} = request(#{<<"q">> => W}, Opts),
            ?assertEqual(2 * round(256 * math:log(2)), Score)
        end,
        [<<"headline">>, <<"colour">>, <<"weight">>, <<"kg">>, <<"habitat">>, <<"ochre">>, <<"42">>]
    ),
    ?assertEqual([ID], search(where(#{<<"headline">> => <<"Habitat">>,
        <<"colour">> => <<"Ochre">>, <<"weight-kg">> => 42, <<"is-not-blue">> => <<"navy">>}), Opts)),
    ?assertEqual([], search(where(#{<<"colour">> => <<"ochre">>}), Opts)),
    ?assertEqual([], search(where(#{<<"headline">> => <<"habitat">>}), Opts)),
    ?assertEqual([], search(where(#{<<"weight-kg">> => 41}), Opts)).

%% @doc A repeated key and value share a term. Weight only the value,
%% under the same rule with or without a selected field list.
field_weights_test() ->
    Msg = #{<<"wax">> => <<"wax linen cord slate">>, <<"dye">> => <<"saffron">>},
    Opts = #{<<"search-index-weights">> => #{<<"dye">> => 3}},
    Plain = dev_search_index_text:document(Msg, #{}),
    Boost = dev_search_index_text:document(Msg, Opts),
    {Subset, _} = dev_search_index_text:project(Msg,
        Opts#{<<"search-index-fields">> => [<<"wax">>, <<"dye">>]}),
    ?assertEqual(2, maps:get(<<"wwax">>, Plain)),
    ?assertEqual(1, maps:get(<<"wsaffron">>, Plain)),
    ?assertEqual(2, maps:get(<<"wsaffron">>, Boost)),
    ?assertEqual(2, maps:get(<<"wsaffron">>, Subset)),
    ?assertEqual(1, maps:get(<<"wwax">>, Subset)).

%% @doc Bind names once and range independently on multiple columns.
%% Reject a reader that would interpret a stored slot as another field.
named_columns_test() ->
    Image = test_lmdb(),
    Tail = test_lmdb(),
    Opts = #{<<"search-index-numbers">> => [<<"width">>, <<"depth">>, <<"mass">>],
        <<"search-index-date">> => <<"issued">>, <<"search-index-segments">> => [Image],
        <<"search-index-store">> => Tail},
    A = #{<<"issued">> => 42, <<"depth">> => 2, <<"mass">> => 11, <<"width">> => 4},
    B = A#{<<"issued">> := 30, <<"depth">> := 3, <<"mass">> := <<"12">>},
    {Terms, Details} = dev_search_index_text:project(A, Opts),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Source = fun(0, 1) -> [{-42, <<"a">>, Terms, Details}] end,
    dev_search_index_build:build(Image, Dir, 1, Source, 1, Opts),
    ok = dev_search_index_live:index(Tail, <<"b">>, undefined, B, Opts),
    ok = dev_search_index_live:index(Tail, <<"c">>, undefined, maps:remove(<<"width">>, B), Opts),
    Q = (where(#{<<"min-width">> => 4, <<"max-depth">> => 3, <<"since">> => 30}))#{
        <<"sort">> => <<"mass-desc">>, <<"limit">> => 1},
    ?assertEqual([<<"b">>, <<"a">>], pages(Q, Opts)),
    ?assertEqual([<<"a">>, <<"b">>], pages(Q#{<<"sort">> := <<"newest">>}, Opts)),
    ?assertEqual([<<"b">>, <<"c">>], search(where(#{<<"min-mass">> => 12}), Opts)),
    Bad = Opts#{<<"search-index-numbers">> := [<<"mass">>, <<"depth">>, <<"width">>]},
    ?assertMatch({error, #{<<"status">> := 503}}, request(Q, Bad)),
    ?assertMatch({error, #{<<"status">> := 400}}, request(Q, #{})),
    ?assertMatch({error, #{<<"status">> := 400}}, request(where(#{<<"min-width">> => 4}), #{})).

%% @doc Selecting a date alone must not turn off general text discovery.
date_field_test() ->
    Opts = (test_opts())#{<<"search-index-date">> => <<"published">>},
    A = write(#{<<"published">> => 3, <<"code">> => <<"blue">>}, Opts),
    B = write(#{<<"published">> => 7, <<"code">> => <<"green">>}, Opts),
    ?assertEqual([B, A], search(#{<<"q">> => <<"code">>, <<"sort">> => <<"newest">>}, Opts)),
    ?assertEqual([B], search(where(#{<<"since">> => 4}), Opts)).

%% @doc The default hook indexes public keys and values for every signer.
default_hook_test() ->
    Opts = test_opts(),
    Msg = #{<<"rainfall">> => <<"Highlands">>, <<"cookie">> => <<"sensitive">>},
    A = write(Msg, Opts),
    B = write(Msg, Opts#{<<"priv-wallet">> := ar_wallet:new()}),
    ?assertEqual(lists:sort([A, B]), search(#{<<"q">> => <<"rainfall highlands">>}, Opts)),
    ?assertEqual([], search(#{<<"q">> => <<"sensitive">>}, Opts)).

%% @doc An independent schema exercises the policy without any shared
%% field names, operation values, or precomputed source aliases.
catalogue() ->
    Rule = #{
        <<"signed">> => true,
        <<"fields">> => #{<<"kind">> => [<<"new">>, <<"change">>]},
        <<"required">> => [<<"serial">>],
        <<"map">> => #{
            <<"text">> => <<"label">>, <<"colour">> => <<"dyes">>,
            <<"day">> => [<<"issued">>, <<"made">>],
            <<"length">> => <<"seconds">>, <<"cost">> => <<"price">>,
            <<"maker">> => <<"badge">>, <<"by">> => <<"author">>
        },
        <<"reference">> => #{
            <<"field">> => <<"badge">>, <<"fields">> => #{<<"kind">> => <<"guild">>},
            <<"dependent">> => [<<"author">>]
        },
        <<"lists">> => [<<"dyes">>],
        <<"numbers">> => [<<"clock">>],
        <<"values">> => #{<<"class">> => <<"sample">>},
        <<"root-filter">> => <<"item">>,
        <<"versions">> => #{
            <<"root">> => <<"origin">>, <<"previous">> => <<"parent">>,
            <<"number">> => <<"step">>, <<"alias">> => <<"token-id">>,
            <<"initial">> => #{<<"kind">> => <<"new">>},
            <<"edit">> => #{<<"op">> => <<"rename">>, <<"kind">> => <<"change">>},
            <<"delete">> => #{<<"op">> => <<"retire">>, <<"kind">> => <<"change">>},
            <<"fixed">> => [<<"serial">>], <<"replace">> => [<<"label">>],
            <<"compare">> => [<<"clock">>]
        }
    },
    (test_opts(test_lmdb()))#{
        <<"search-index-admit">> => [Rule],
        <<"search-index-date">> => <<"day">>,
        <<"search-index-numbers">> => [<<"length">>, <<"cost">>],
        <<"search-index-fields">> => [<<"text">>, <<"by">>],
        <<"search-index-filters">> => [<<"maker">>, <<"colour">>, <<"item">>, <<"class">>]
    }.

catalogue_item() ->
    #{<<"kind">> => <<"new">>, <<"serial">> => <<"x">>,
        <<"label">> => <<"Linen">>, <<"dyes">> => <<"[\"gold\",\"aqua\"]">>,
        <<"made">> => 30, <<"seconds">> => 4, <<"price">> => 8}.

where(Fields) ->
    #{<<"where">> => iolist_to_binary(json:encode(Fields))}.

mapped_fields_test() ->
    Opts = catalogue(),
    Msg = catalogue_item(),
    write(maps:remove(<<"serial">>, Msg), Opts),
    write(Msg#{<<"serial">> := <<>>}, Opts),
    write(Msg#{<<"kind">> := <<"other">>}, Opts),
    write(Msg#{<<"kind">> := <<"change">>}, Opts),
    write(Msg#{<<"origin">> => <<>>}, Opts),
    write(Msg#{<<"step">> => 1}, Opts),
    A = write(Msg#{<<"text">> => <<"hidden">>, <<"item">> => <<"spoof">>}, Opts),
    B = write(Msg#{<<"issued">> => 42, <<"price">> := 2, <<"seconds">> := 5}, Opts),
    Q = where(#{<<"colour">> => <<"aqua">>, <<"class">> => <<"sample">>}),
    ?assertEqual([B, A], search(Q, Opts)),
    ?assertEqual([A, B], search(Q#{<<"sort">> => <<"cost-desc">>}, Opts)),
    ?assertEqual([A], search(where(#{<<"until">> => 30, <<"min-length">> => 4}), Opts)),
    ?assertEqual([B], search(where(#{<<"since">> => 42, <<"min-length">> => 5}), Opts)),
    ?assertEqual([], search(where(#{<<"item">> => <<"spoof">>}), Opts)),
    ?assertEqual([], search(#{<<"q">> => <<"hidden">>}, Opts)),
    ?assertEqual([B, A], search(#{<<"q">> => <<"linen">>}, Opts)).

%% @doc Only the configured fields change. An omitted field is preserved,
%% a different serial or operation cannot advance the chain, and a
%% retirement through the predecessor alias removes the last version.
mapped_versions_test() ->
    Opts = catalogue(),
    Root = write(catalogue_item(), Opts),
    Q = where(#{<<"item">> => Root, <<"colour">> => <<"gold">>}),
    Edit = #{<<"kind">> => <<"change">>, <<"serial">> => <<"x">>,
        <<"origin">> => Root, <<"parent">> => Root, <<"step">> => 1,
        <<"op">> => <<"rename">>, <<"label">> => <<"Cotton">>,
        <<"clock">> => 4, <<"token-id">> => <<"one">>, <<"dyes">> => []},
    write(Edit#{<<"serial">> := <<"y">>}, Opts),
    write(Edit#{<<"op">> := <<"ignore">>}, Opts),
    [Rule] = maps:get(<<"search-index-admit">>, Opts),
    Other = Rule#{<<"values">> := #{<<"class">> => <<"other">>}},
    write(Edit#{<<"label">> := <<"Unrelated">>}, Opts#{<<"search-index-admit">> := [Other]}),
    write(Edit#{<<"parent">> := <<"missing">>}, Opts),
    write(Edit#{<<"step">> := 2}, Opts),
    write(Edit, Opts#{<<"priv-wallet">> := ar_wallet:new()}),
    ?assertEqual([Root], search(Q, Opts)),
    V = write(Edit, Opts),
    ?assertEqual([V], search(Q#{<<"q">> => <<"cotton">>}, Opts)),
    ?assertEqual([], search(#{<<"q">> => <<"linen">>}, Opts)),
    write(Edit#{<<"step">> := 2, <<"parent">> := <<"one">>, <<"op">> := <<"retire">>}, Opts),
    ?assertEqual([], search(Q, Opts)),
    write(Edit#{<<"clock">> := 5}, Opts),
    ?assertEqual([Root], search(Q, Opts)).

%% @doc A same-owner signature on another kind of object is insufficient.
%% A missing or foreign reference also drops its dependent text.
mapped_reference_test() ->
    Opts = catalogue(),
    Badge = #{<<"kind">> => <<"guild">>},
    Local = write(Badge, Opts),
    Foreign = write(Badge, Opts#{<<"priv-wallet">> := ar_wallet:new()}),
    Other = write(#{<<"kind">> => <<"other">>}, Opts),
    Msg = (catalogue_item())#{<<"author">> => <<"Flaxworks">>},
    ID = write(Msg#{<<"badge">> => Local}, Opts),
    ?assertEqual([ID], search(where(#{<<"maker">> => Local}), Opts)),
    lists:foreach(fun(Key) ->
        write(Msg#{<<"badge">> => Key}, Opts),
        ?assertEqual([], search(where(#{<<"maker">> => Key}), Opts))
    end, [Foreign, Other, hb_util:encode(crypto:strong_rand_bytes(32))]),
    ?assertEqual([ID], search(#{<<"q">> => <<"flaxworks">>}, Opts)),
    ?assertEqual(4, length(search(#{<<"q">> => <<"linen">>}, Opts))).

%% @doc Put a real signed record only in the second, remote-scoped
%% store. An ordinary read finds it. Hook attribution must miss it.
local_reference_test() ->
    Local = catalogue(),
    Extra = test_lmdb(),
    Key = write(#{<<"kind">> => <<"guild">>}, Local#{<<"store">> := [Extra]}),
    [Store] = maps:get(<<"store">>, Local),
    Opts = Local#{<<"store">> := [Store, Extra#{<<"scope">> => remote}]},
    ?assertMatch({ok, _}, hb_cache:read(Key, Opts)),
    ID = write((catalogue_item())#{<<"badge">> => Key}, Opts),
    ?assertEqual([ID], search(#{<<"q">> => <<"linen">>}, Opts)),
    ?assertEqual([], search(where(#{<<"maker">> => Key}), Opts)),
    Remote = Local#{<<"search-index-store">> := [Extra#{<<"scope">> => remote}]},
    write(catalogue_item(), Remote),
    ?assertEqual([], search(#{<<"q">> => <<"linen">>}, Remote)).

%% @doc A stored signer name by itself is insufficient. Damage a local
%% copy after a verified write and check that the reference fails closed.
verify_reference_test() ->
    Opts = catalogue(),
    [Store] = maps:get(<<"store">>, Opts),
    Signed = hb_message:commit(#{<<"kind">> => <<"guild">>, <<"n">> => <<"a">>}, Opts),
    Key = hb_message:id(Signed, all, Opts),
    {ok, Path} = hb_cache:write(Signed, Opts),
    ok = hb_store:write(Store, #{<<Path/binary, "/n">> => <<"b">>}, Opts),
    {ok, Loaded} = hb_cache:read(Key, Opts),
    ?assertNot(hb_message:verify(Loaded, #{<<"ids">> => [Key]}, Opts)),
    write((catalogue_item())#{<<"badge">> => Key}, Opts),
    ?assertEqual([], search(where(#{<<"maker">> => Key}), Opts)).

%% @doc Mapping works independently of chain tracking. No public alias
%% can turn a credential key into a new text field.
simple_map_test() ->
    Opts = (test_opts())#{
        <<"search-index-fields">> => [<<"caption">>, <<"alias">>],
        <<"search-index-admit">> => [#{
            <<"signed">> => true,
            <<"map">> => #{<<"caption">> => <<"label">>, <<"alias">> => <<"cookie">>}
        }]
    },
    ID = write(#{<<"label">> => <<"Marigold">>, <<"cookie">> => <<"hidden">>}, Opts),
    ?assertEqual([ID], search(#{<<"q">> => <<"marigold">>}, Opts)),
    ?assertEqual([], search(#{<<"q">> => <<"hidden">>}, Opts)).

%% @doc Do not use the page itself as the pool for withdrawal filtering.
withdraw_test() ->
    Store = test_lmdb(),
    Tail = test_lmdb(),
    Terms = #{<<"wknown">> => 2, dev_search_index_text:filter(<<"shade">>, <<"first">>) => 0},
    build(Store, [{-4, <<"a">>, Terms}, {-3, <<"b">>, Terms}, {-2, <<"c">>, Terms}]),
    Opts = #{<<"search-index-store">> => Tail, <<"search-index-segments">> => [Store],
        <<"search-index-withdrawals">> => true},
    Q = #{<<"q">> => <<"known">>, <<"limit">> => 1},
    ok = dev_search_index_live:publish(Tail, 5, <<"live">>, Terms, {[-1, 0], <<>>}, Opts),
    ?assertEqual([<<"live">>], search(Q, Opts)),
    ok = dev_search_index_versions:withdraw(Tail, <<"live">>),
    ?assertEqual([<<"a">>], search(Q, Opts)),
    ok = dev_search_index_versions:withdraw(Tail, <<"a">>),
    ?assertEqual([<<"b">>, <<"c">>], pages(Q, Opts)),
    ?assertEqual([<<"b">>], search(Q#{<<"where">> => <<"{\"since\":1}">>}, Opts)),
    ?assertMatch({error, #{<<"status">> := 422}},
        request(Q, Opts#{<<"search-index-max-calls">> => 4})).

%% @doc At most one page read and K vector reads for this ranked
%% word. The earlier time scan cannot reach the planted late high scores.
impact_test() ->
    Tail = test_lmdb(),
    Opts = #{<<"search-index-store">> => Tail, <<"search-index-max-calls">> => 21},
    Rows = [
        begin
            ID = integer_to_binary(1000 + I),
            Terms = #{<<"wcommon">> => I rem 4, <<"wother">> => (I div 5) rem 4},
            ok = dev_search_index_live:publish(Tail, 600 - I, ID, Terms, {[-1, 0], <<>>}, Opts),
            {I, ID}
        end
    ||
        I <- lists:seq(1, 512)
    ],
    Q = #{<<"q">> => <<"common">>},
    Expected = lists:sublist([ID || {I, ID} <- Rows, I rem 4 =:= 3], 20),
    ?assertEqual(Expected, search(Q, Opts)),
    ?assertMatch({error, #{<<"status">> := 422}},
        request(Q, Opts#{<<"search-index-max-calls">> := 20})),
    Both = lists:sort([{-(I rem 4 + (I div 5) rem 4), I, ID} || {I, ID} <- Rows]),
    ?assertEqual([ID || {_, _, ID} <- Both], pages(#{<<"q">> => <<"common other">>,
        <<"limit">> => 50}, maps:remove(<<"search-index-max-calls">>, Opts))).

%% @doc A field list is a whitelist for values. A custom exact column
%% does not by itself add words or make the key name searchable.
field_list_test() ->
    Opts = (test_opts())#{
        <<"search-index-fields">> => [<<"caption">>],
        <<"search-index-filters">> => [<<"edition">>]
    },
    ID = write(#{<<"caption">> => <<"Pavilion">>, <<"edition">> => <<"untold">>}, Opts),
    ?assertEqual([ID], search(#{<<"q">> => <<"pavilion">>,
        <<"where">> => <<"{\"edition\":\"untold\"}">>}, Opts)),
    ?assertEqual([], search(#{<<"q">> => <<"caption">>}, Opts)),
    ?assertEqual([], search(#{<<"q">> => <<"untold">>}, Opts)).

%% @doc Three numeric lanes, only one eligible locator. An eager read
%% of every locator block exceeds this budget.
duration_budget_test() ->
    Store = test_lmdb(),
    Fields = numeric_fields(),
    Opts = Fields#{<<"search-index-segments">> => [Store], <<"search-index-max-calls">> => 6},
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    Rows = [{I - 200, integer_to_binary(I), #{<<"wclip">> => 1},
        {[200 - I, 0], <<>>}} || I <- lists:seq(1, 192)],
    dev_search_index_build:build(Store, Dir, 192, fun(0, 192) -> Rows end, 1, Fields),
    Q = #{<<"q">> => <<"clip">>, <<"where">> => <<"{\"max-length\":8}">>},
    ?assertEqual([<<"192">>], search(Q, Opts)).

%% @doc An unsigned commitment is evidence of integrity only. It must
%% not pass a signed rule even if all expected fields are committed.
signed_rule_test() ->
    Opts = (test_opts())#{<<"search-index-admit">> => [#{<<"signed">> => true}]},
    Msg = #{<<"headline">> => <<"ephemeral">>},
    Unsigned = hb_message:commit(Msg, Opts, #{<<"type">> => <<"unsigned">>}),
    {ok, _} = hb_cache:write(Unsigned, Opts),
    Q = #{<<"q">> => <<"ephemeral">>},
    ?assertEqual([], search(Q, Opts)),
    ID = write(Msg, Opts),
    ?assertEqual([ID], search(Q, Opts)).

%% @doc A complete candidate vector can exist before its version entry
%% becomes visible. Never let it displace the published root.
publication_order_test() ->
    Opts = catalogue(),
    [Tail] = dev_search_index_live:stores(Opts),
    Root = write(catalogue_item(), Opts),
    ID = hb_util:encode(crypto:strong_rand_bytes(32)),
    ok = dev_search_index_live:publish(Tail, 222, ID, #{<<"wlinen">> => 3},
        {[-1, 0], <<>>, Root}, Opts),
    Q = #{<<"q">> => <<"linen">>, <<"limit">> => 1},
    ?assertEqual([Root], search(Q, Opts)),
    Extra = maps:from_list([
        {<<"~search-index@1.0/s2/v/", Root/binary, "/", (integer_to_binary(N))/binary>>, <<>>}
    ||
        N <- lists:seq(1, 128)
    ]),
    ok = hb_store:write(Tail, Extra, #{}),
    ?assertMatch({error, #{<<"status">> := 422}}, request(Q, Opts)).

%% @doc A long run of equal dates already has the required ID order.
%% Reversing that run would spend one visibility check per candidate.
oldest_budget_test_() ->
    {timeout, 60, fun oldest_budget/0}.

oldest_budget() ->
    Store = test_lmdb(),
    Fields = numeric_fields(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    ID = fun(I) -> hb_util:bin(100000 + I) end,
    Source = fun(Start, Count) -> [
        {case I < 7 of true -> -15; false -> -5 end,
            ID(I), #{<<"wleaf">> => 1}, {[-1, 0], <<0,"leaf",0>>}}
    ||
        I <- lists:seq(Start, Start + Count - 1)
    ] end,
    dev_search_index_build:build(Store, Dir, 17000, Source, 2, Fields),
    Tail = test_lmdb(),
    Opts = Fields#{<<"search-index-store">> => Tail, <<"search-index-segments">> => [Store],
        <<"search-index-withdrawals">> => true, <<"search-index-max-calls">> => 200},
    Q = #{<<"q">> => <<"le">>, <<"mode">> => <<"prefix">>,
        <<"sort">> => <<"oldest">>, <<"limit">> => 100},
    Expected = [ID(I) || I <- lists:seq(7, 16999) ++ lists:seq(0, 6)],
    ?assertEqual(Expected, pages(Q, Opts)).

%% @doc The last partial group can improve a full page. At equal
%% values and dates the earlier ID wins, including at a cursor.
numeric_maximum_test() ->
    Opts = maximum_image(false),
    Req = #{<<"q">> => <<"leaf">>, <<"sort">> => <<"cost-desc">>, <<"limit">> => 2},
    {ok, #{<<"ids">> := [<<"116384">>, <<"100000">>], <<"cursor">> := Cursor}} =
        request(Req, Opts),
    ?assertEqual([<<"100064">>, <<"100128">>], search(Req#{<<"cursor">> => Cursor}, Opts)),
    ?assertEqual([<<"100000">>, <<"100064">>], search(Req#{<<"sort">> := <<"length-desc">>}, Opts)).

%% @doc Every group has a large value outside the matching rows.
%% A late winner above the median must survive the upper-half mask.
numeric_filtered_maximum_test() ->
    Opts = maximum_image(true),
    Req = (where(#{<<"max-length">> => 2}))#{
        <<"q">> => <<"leaf">>, <<"sort">> => <<"cost-desc">>, <<"limit">> => 2
    },
    ?assertEqual([<<"116383">>, <<"100000">>], search(Req, Opts)),
    ?assertEqual([<<"100000">>, <<"100064">>], search(Req#{<<"sort">> := <<"length-desc">>}, Opts)).

maximum_image(Filtered) ->
    Fields = numeric_fields(),
    Store = test_lmdb(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Row = fun(I) ->
        {Terms, Length, Cost} = case I of
            16384 when Filtered -> {#{<<"wleaf">> => 0}, 3, 20};
            16384 -> {#{<<"wleaf">> => 0}, 1, (1 bsl 48) - 2};
            16383 when Filtered -> {#{<<"wleaf">> => 0}, 2, 10};
            _ when I rem 64 =:= 0 -> {#{<<"wleaf">> => 0}, 2, -1};
            _ when I rem 64 =:= 1, Filtered -> {#{}, 5, 50};
            _ -> {#{}, 1, 0}
        end,
        {-1, hb_util:bin(100000 + I), Terms, {[Length, Cost], <<>>}}
    end,
    Source = fun(A, N) -> [Row(I) || I <- lists:seq(A, A + N - 1)] end,
    dev_search_index_build:build(Store, Dir, 16385, Source, 2, Fields),
    Fields#{<<"search-index-segments">> => [Store], <<"search-index-max-calls">> => 16}.

%% @doc A full ranked page should not read every later numeric group.
%% The better score in the second window fails the length predicate.
%% The third window wins. Ties in the cost column keep ordinal order.
ranked_columns_test_() ->
    {timeout, 60, fun ranked_columns/0}.

ranked_columns() ->
    Store = test_lmdb(),
    Fields = numeric_fields(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Entry = fun(I) ->
        case I of
            0 -> {<<"rare">>, 2, 1, 30};
            20000 -> {<<"rare">>, 3, 9, 50};
            40000 -> {<<"rare">>, 2, 1, 40};
            48000 -> {<<"rain">>, 3, 1, 30};
            _ -> {<<"rain">>, 0, 1, 30}
        end
    end,
    Terms = fun
        (40000, _, I) -> #{<<"wrare">> => I, <<"wrain">> => 0};
        (_, W, I) -> #{<<$w, W/binary>> => I}
    end,
    Source = fun(Start, Count) -> [
        {I - 50000, hb_util:bin(I), Terms(I, Word, Impact),
            {[Length, Cost], <<0, Word/binary, 0>>}}
    ||
        I <- lists:seq(Start, Start + Count - 1),
        {Word, Impact, Length, Cost} <- [Entry(I)]
    ] end,
    dev_search_index_build:build(Store, Dir, 50000, Source, 2, Fields),
    Opts = Fields#{<<"search-index-segments">> => [Store], <<"search-index-max-calls">> => 280},
    Q = (where(#{<<"max-length">> => 2}))#{<<"limit">> => 1},
    Any = Q#{<<"q">> => <<"rain rare">>, <<"mode">> => <<"any">>},
    Prefix = Q#{<<"q">> => <<"ra">>, <<"mode">> => <<"prefix">>},
    ?assertEqual([<<"40000">>], search(Any, Opts)),
    ?assertEqual([<<"48000">>], search(Prefix, Opts)),
    ?assertEqual([<<"0">>], search(Prefix#{<<"q">> := <<"rare ra">>}, Opts)),
    Cost = Any#{<<"limit">> := 2, <<"sort">> => <<"cost-desc">>},
    Columns = Opts#{<<"search-index-max-calls">> := 810},
    ?assertEqual([<<"40000">>, <<"0">>], search(Cost, Columns)),
    ?assertEqual([<<"0">>, <<"1">>], search(Cost#{<<"sort">> := <<"cost-asc">>}, Columns)).

%% @doc On a date walk the last complete window is a safe checkpoint.
%% Put a date tie across each boundary, with both an earlier segment and
%% a tail hit in the merge. A ranked walk has no such guarantee.
phrase_checkpoint_test_() -> {timeout, 60, fun phrase_checkpoint/0}.

phrase_checkpoint() ->
    Fields = numeric_fields(),
    Terms = #{<<"wsea">> => 1, <<"wblue">> => 1},
    Phrase = <<0,"blue",0,"sea",0>>,
    Date = fun(I) -> I div 7 - 10000 end,
    ID = fun(I) -> hb_util:bin(100000 + I) end,
    Hit = fun(I) -> I rem 4096 =:= 0 orelse I rem 16384 =:= 16383 end,
    Source = fun(Start, Count) -> [
        case Hit(I) of
            true -> {Date(I), ID(I), Terms, {[-1, 0], Phrase}};
            false when I rem 256 =:= 0 ->
                {Date(I), ID(I), Terms, {[-1, 0], <<0,"sea",0,"blue",0>>}};
            false -> {Date(I), ID(I), #{}, {[-1, 0], <<>>}}
        end
    ||
        I <- lists:seq(Start, Start + Count - 1)
    ] end,
    Image = fun(N, Read) ->
        Store = test_lmdb(),
        Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
        ok = filelib:ensure_dir(Dir),
        dev_search_index_build:build(Store, Dir, N, Read, 2, Fields),
        Store
    end,
    Tiny = Image(1, fun(0, 1) -> [{-9000, <<"tiny">>, Terms, {[-1, 0], Phrase}}] end),
    Large = Image(49152, Source),
    Tail = test_lmdb(),
    Opts = Fields#{<<"search-index-store">> => Tail, <<"search-index-segments">> => [Tiny, Large],
        <<"search-index-max-calls">> => 155},
    ok = dev_search_index_live:publish(Tail, 4000, <<"tail">>, Terms, {[-1, 0], Phrase}, Opts),
    Expected = [{-9000, <<"tiny">>}, {-4000, <<"tail">>} |
        [{Date(I), ID(I)} || I <- lists:seq(0, 49151), Hit(I)]],
    Q = #{<<"q">> => <<"blue sea">>, <<"mode">> => <<"phrase">>, <<"limit">> => 100},
    ?assertMatch({error, #{<<"status">> := 422}}, request(Q, Opts)),
    lists:foreach(fun({Sort, Sign}) ->
        Req = Q#{<<"sort">> => Sort},
        Order = lists:sort([{Sign * T, Key} || {T, Key} <- Expected]),
        {ok, #{<<"ids">> := Short, <<"cursor">> := _}} = request(Req, Opts),
        ?assert(length(Short) > 0 andalso length(Short) < length(Order)),
        ?assertEqual([Key || {_, Key} <- Order], pages(Req, Opts)),
        Alone = Fields#{<<"search-index-segments">> => [Large], <<"search-index-max-calls">> => 155},
        ?assertEqual([Key || {_, <<"1", _/binary>> = Key} <- Order], pages(Req, Alone)),
        Unread = Opts#{<<"search-index-segments">> := [Large, Tiny]},
        ?assertMatch({error, #{<<"status">> := 422}}, request(Req, Unread))
    end, [{<<"newest">>, 1}, {<<"oldest">>, -1}]),
    % The first match is in a long tie behind an unmatched date.
    Tied = Image(49152, fun(Start, Count) -> [
        case hb_util:int(Key) < 149052 of
            true -> {-300, Key, Words, Details};
            false -> {-10, Key, #{}, {[-1, 0], <<>>}}
        end
    ||
        {_, Key, Words, Details} <- Source(Start, Count)
    ] end),
    Once = Fields#{<<"search-index-segments">> => [Tied], <<"search-index-max-calls">> => 184},
    ?assertEqual([ID(I) || I <- lists:seq(0, 49051), Hit(I)],
        pages(Q#{<<"sort">> => <<"oldest">>}, Once)).

%% @doc Both required words occur in every lane. Once the page is
%% competitive the second window needs only the high-impact groups.
%% The highest possible score belongs to a non-adjacent occurrence.
phrase_score_test_() -> {timeout, 60, fun phrase_score/0}.

phrase_score() ->
    Fields = numeric_fields(),
    Row = fun(I) ->
        {A, B} = case I of
            0 -> {2, 2};
            16400 -> {3, 1};
            17000 -> {3, 2};
            32000 -> {3, 3};
            _ -> {0, 0}
        end,
        Text = case I of
            32000 -> <<0,"sea",0,"blue",0>>;
            _ -> <<0,"blue",0,"sea",0>>
        end,
        {I - 33000, hb_util:bin(I), #{<<"wblue">> => A, <<"wsea">> => B}, {[1, 0], Text}}
    end,
    Source = fun(Start, Count) -> [Row(I) || I <- lists:seq(Start, Start + Count - 1)] end,
    Store = test_lmdb(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(Store, Dir, 33000, Source, 2, Fields),
    Opts = Fields#{<<"search-index-segments">> => [Store], <<"search-index-max-calls">> => 290},
    Q = (where(#{<<"max-length">> => 2}))#{<<"q">> => <<"blue sea">>,
        <<"mode">> => <<"phrase">>, <<"limit">> => 1},
    {ok, #{<<"ids">> := [<<"17000">>], <<"cursor">> := Cursor}} = request(Q, Opts),
    ?assertEqual([<<"0">>], search(Q#{<<"cursor">> => Cursor}, Opts)).

%% @doc A full window of unrelated co-occurrences cannot consume the
%% position budget. Exercise a repeated word, a field boundary, a row
%% with many different pairs and a final sparse window.
quoted_pairs_test_() -> {timeout, 60, fun quoted_pairs/0}.

quoted_pairs() ->
    Fields = #{<<"search-index-fields">> => [<<"prose">>]},
    Store = test_lmdb(),
    Count = 16484,
    Long = [hb_util:bin(1000 + I) || I <- lists:seq(1, 130)],
    Blue = <<"blue">>,
    Sea = <<"sea">>,
    Terms = #{<<"wblue">> => 1, <<"wsea">> => 2},
    Dense = maps:merge(Terms, maps:from_keys([<<$w, W/binary>> || W <- Long], 0)),
    Words = fun
        (0) -> Long ++ [Blue, Sea];
        (1) -> [Blue, <<1>>, Sea];
        (2) -> [Blue, Blue, Sea, Blue, Sea];
        (16483) -> [Blue, Sea];
        (_) -> [Sea, Blue]
    end,
    Source = fun(Start, N) ->
        [
            {I - Count, hb_util:bin(I), case I < 512 of true -> Dense; false -> Terms end,
                {[], dev_search_index_text:sequence(Words(I))}}
        ||
            I <- lists:seq(Start, Start + N - 1)
        ]
    end,
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(Store, Dir, Count, Source, 2, Fields),
    Opts = Fields#{<<"search-index-segments">> => [Store], <<"search-index-max-calls">> => 64},
    Req = #{<<"q">> => <<"blue sea">>, <<"mode">> => <<"phrase">>},
    IDs = [<<"0">>, <<"2">>, <<"16483">>],
    {ok, #{<<"ids">> := IDs, <<"scores">> := Scores}} = request(Req, Opts),
    ?assertEqual([5, 5, 5], Scores),
    ?assertEqual(IDs, pages(Req#{<<"limit">> => 1}, Opts)),
    ?assertEqual(IDs, search(Req#{<<"sort">> => <<"newest">>}, Opts)),
    ?assertEqual(lists:reverse(IDs), search(Req#{<<"sort">> => <<"oldest">>}, Opts)),
    ?assertEqual([<<"2">>], search(Req#{<<"q">> := <<"blue blue">>}, Opts)),
    ?assertMatch({error, #{<<"status">> := 422}},
        request(Req, Opts#{<<"search-index-max-calls">> := 3})).

%% @doc Put an exact pair in every position group after the first.
%% The first group contains two long rows with opposite word order.
pair_image() ->
    Store = test_lmdb(),
    Fields = #{ <<"search-index-fields">> => [<<"prose">>] },
    Keys = [hb_util:bin(I) || I <- lists:seq(10, 21)],
    Long = lists:append([[A, B] || A <- Keys, B <- Keys]),
    Terms = maps:from_keys([<<$w, W/binary>> || W <- [<<"blue">>, <<"sea">> | Keys]], 0),
    Words = fun
        (0) -> Long ++ [<<"sea">>, <<"blue">>];
        (1) -> Long ++ [<<"blue">>, <<"sea">>];
        (I) when I rem 16 =:= 0 -> Keys ++ [<<"blue">>, <<"sea">>, <<"blue">>, <<"blue">>];
        (_) -> Keys ++ [<<"sea">>, <<"blue">>, <<1>>, <<"blue">>]
    end,
    Source = fun(0, 512) -> [
        {I - 512, hb_util:bin(I), Terms, {[], dev_search_index_text:sequence(Words(I))}}
    ||
        I <- lists:seq(0, 511)
    ] end,
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(Store, Dir, 512, Source, 1, Fields),
    Fields#{ <<"search-index-segments">> => [Store], <<"search-index-max-calls">> => 12 }.

%% @doc Both orders are present in long rows. Only the row with
%% forward adjacency contributes to the forward posting.
exact_pair_test() ->
    #{<<"search-index-segments">> := [Store]} = pair_image(),
    Key = dev_search_index_block:term(true, <<$p, "blue", 0, "sea">>),
    {ok, Bin} = hb_store:read(Store, Key, #{}),
    ?assertMatch({32, _}, dev_search_index_block:root(Bin)),
    ?assertEqual({error, not_found},
        hb_store:read(Store, dev_search_index_block:term(true, <<$p>>), #{})).

%% @doc Two large rows force separate runs. Deduplicate within each
%% row, and merge the last ordinary row into the same posting.
pair_spill_test() ->
    Store = test_lmdb(),
    Fields = #{<<"search-index-fields">> => [<<"prose">>]},
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(Store, Dir, 512, fun spill_rows/2, 1, Fields),
    Key = dev_search_index_block:term(true, <<$p, "74", 0, "10">>),
    {ok, Bin} = hb_store:read(Store, Key, #{}),
    ?assertMatch({3, _}, dev_search_index_block:root(Bin)),
    Opts = Fields#{<<"search-index-segments">> => [Store]},
    Req = #{<<"q">> => <<"74 10">>, <<"mode">> => <<"phrase">>},
    ?assertEqual([<<"0">>, <<"1">>, <<"511">>], search(Req, Opts)),
    ?assertNot(filelib:is_dir(Dir)).

spill_rows(0, 512) ->
    Keys = [hb_util:bin(I) || I <- lists:seq(10, 74)],
    Terms = maps:from_keys([<<$w, K/binary>> || K <- Keys], 0),
    Long = lists:append([[A, B] || A <- Keys, B <- Keys]),
    Words = fun
        (I) when I < 2 -> Long ++ [<<"74">>, <<"10">>];
        (511) -> lists:reverse(Keys) ++ [<<"74">>, <<"10">>];
        (_) -> Keys
    end,
    [{I - 512, hb_util:bin(I), Terms, {[], dev_search_index_text:sequence(Words(I))}}
        || I <- lists:seq(0, 511)].

%% @doc An unwritable spill partition prevents publication.
pair_spill_failure_test() ->
    Store = test_lmdb(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Source = fun(I, N) ->
        ok = file:make_dir(filename:join(Dir, "pairs-0-0")),
        spill_rows(I, N)
    end,
    try
        ?assertError({'build-failed', _}, dev_search_index_build:build(
            Store, Dir, 512, Source, 1, #{<<"search-index-fields">> => [<<"prose">>]})),
        ?assertEqual({ok, <<"building">>}, hb_store:read(Store, <<"~search-index@1.0/s1/state">>, #{}))
    after
        file:del_dir_r(Dir)
    end.

%% @doc Four state and root reads and eight locator groups. Even the
%% two long rows in the first group require no position read.
proven_pair_test() ->
    Opts = pair_image(),
    Req = #{ <<"q">> => <<"blue sea">>, <<"mode">> => <<"phrase">>, <<"limit">> => 100 },
    IDs = [<<"1">> | [hb_util:bin(I) || I <- lists:seq(16, 496, 16)]],
    ?assertEqual(IDs, search(Req, Opts)),
    ?assertMatch({error, #{ <<"status">> := 422 }},
        request(Req, Opts#{ <<"search-index-max-calls">> := 11 })).

%% @doc A repeated word has one scoring stream. Walking backwards must
%% preserve adjacency and never join words across a value boundary.
proven_repeat_test() ->
    Opts = pair_image(),
    Req = #{
        <<"q">> => <<"blue blue">>, <<"mode">> => <<"phrase">>,
        <<"sort">> => <<"oldest">>, <<"limit">> => 100
    },
    IDs = [hb_util:bin(I) || I <- lists:seq(496, 16, -16)],
    ?assertEqual(IDs, search(Req, Opts#{ <<"search-index-max-calls">> := 15 })),
    Longer = Req#{ <<"q">> := <<"blue blue sea">> },
    ?assertEqual([], search(Longer, maps:remove(<<"search-index-max-calls">>, Opts))).

%% @doc One match per locator group, all dates tied. The first match
%% scores lowest, the last two tie below the preceding 61 matches.
phrase_cursor_image() ->
    Store = test_lmdb(),
    Fields = #{ <<"search-index-fields">> => [<<"prose">>] },
    Row = fun(I) ->
        Impact = case I of
            0 -> 0;
            _ when I >= 3968 -> 1;
            _ -> 3
        end,
        Pair = #{ <<"wblue">> => Impact, <<"wsea">> => Impact },
        {Terms, Text} = case I rem 64 of
            0 -> {Pair#{ <<"wsky">> => 0 }, <<0,"blue",0,"sea",0,"sky",0>>};
            _ -> {Pair, <<0,"sea",0,"blue",0>>}
        end,
        {-10, hb_util:bin(10000 + I), Terms, {[], Text}}
    end,
    Source = fun(0, 4096) -> [Row(I) || I <- lists:seq(0, 4095)] end,
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(Store, Dir, 4096, Source, 1, Fields),
    Fields#{ <<"search-index-segments">> => [Store] }.

%% @doc Reject higher scores before opening positions. A lower score
%% at ordinal zero still belongs on the next page.
phrase_lower_score_test() ->
    Opts = phrase_cursor_image(),
    Req = #{ <<"q">> => <<"blue sea sky">>, <<"mode">> => <<"phrase">>, <<"limit">> => 63 },
    {ok, #{ <<"ids">> := IDs, <<"cursor">> := Cursor }} = request(Req, Opts),
    ?assertEqual([hb_util:bin(I) || I <- lists:seq(10064, 14032, 64)], IDs),
    Next = Req#{ <<"cursor">> => Cursor },
    ?assertEqual([<<"10000">>], search(Next, Opts#{ <<"search-index-max-calls">> => 20 })).

%% @doc A page can end inside a score and date tie. The remaining
%% equal score must win before either lower score, without rereading
%% a locator group for each consumed hit.
phrase_cursor_tie_test() ->
    Opts = phrase_cursor_image(),
    Req = #{ <<"q">> => <<"blue sea">>, <<"mode">> => <<"phrase">>, <<"limit">> => 60 },
    {ok, #{ <<"ids">> := IDs, <<"cursor">> := Cursor }} = request(Req, Opts),
    ?assertEqual([hb_util:bin(I) || I <- lists:seq(10064, 13840, 64)], IDs),
    Next = Req#{ <<"cursor">> => Cursor },
    ?assertEqual([<<"13904">>, <<"13968">>, <<"14032">>, <<"10000">>],
        search(Next, Opts#{ <<"search-index-max-calls">> => 22 })).

%% @doc The cursor consumed every pair. No nonempty candidate lane
%% should survive, even though the two words occur in all 4,096 rows.
phrase_spent_slots_test() ->
    ?assertEqual([], slot_page({-2, -10, <<"10000">>}, 20, 0)).

%% @doc One later tie and one lower earlier hit occupy two lanes.
%% Rejecting the consumed scores must not hide either one.
phrase_remaining_slots_test() ->
    Expected = [{-4, -10, <<"14032">>}, {-2, -10, <<"10000">>}],
    ?assertEqual(Expected, slot_page({-4, -10, <<"13968">>}, 20, 128)),
    ?assertThrow('budget-exceeded', slot_page({-4, -10, <<"13968">>}, 20, 127)).

%% @doc Supply a small slot allowance directly to the grouped reader.
%% All term roots, membership, impacts and locators come from the image.
slot_page(Cut, Limit, Slots) ->
    #{<<"search-index-segments">> := [Store]} = Opts = phrase_cursor_image(),
    Budget = atomics:new(3, []),
    atomics:put(Budget, 1, 16384),
    atomics:put(Budget, 2, 96 * 1024 * 1024),
    atomics:put(Budget, 3, Slots),
    Ctx = {Store, Budget, Opts},
    Read = fun(K) ->
        Key = dev_search_index_block:term(Ctx, K),
        dev_search_index_block:root(dev_search_index_query:required(Ctx, Key))
    end,
    Req = #{<<"mode">> => <<"phrase">>, <<"q">> => <<"blue sea">>, <<"limit">> => Limit},
    {P, <<>>} = dev_search_index_plan:parse(Req, Opts),
    Keys = dev_search_index_plan:keys(P),
    Roots = maps:from_list([{K, Read(K)} || K <- Keys]),
    {Plan, Open} = dev_search_index_pairs:open(P, Roots, Read),
    dev_search_index_select:search(Ctx, 4096, Open,
        Plan#{weights => [{K, 1} || K <- Keys], cut => Cut}).

%% @doc A phrase scan needs one position read per group, and no
%% locator read at all for a lane with no actual phrase matches.
phrase_group_test() ->
    Store = test_lmdb(),
    Fields = numeric_fields(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Source = fun(0, 256) ->
        [
            {I - 300, hb_util:bin(I), #{<<"win">> => 1, <<"wgo">> => 1}, {[-1, 0],
                case I rem 127 of
                    0 -> <<0,"in",0,"go",0>>;
                    _ -> <<0,"go",0,"in",0>>
                end}}
        ||
            I <- lists:seq(1, 256)
        ]
    end,
    dev_search_index_build:build(Store, Dir, 256, Source, 1, Fields),
    Opts = Fields#{<<"search-index-segments">> => [Store], <<"search-index-max-calls">> => 21},
    Q = #{<<"q">> => <<"in go">>, <<"mode">> => <<"phrase">>, <<"limit">> => 100},
    ?assertEqual([<<"127">>, <<"254">>], search(Q#{<<"sort">> => <<"newest">>}, Opts)),
    ?assertEqual([<<"254">>, <<"127">>], search(Q#{<<"sort">> => <<"oldest">>}, Opts)),
    ?assertEqual([<<"127">>, <<"254">>], search(Q, Opts)),
    Low = Opts#{<<"search-index-max-calls">> := 20},
    ?assertMatch({error, #{<<"status">> := 422}}, request(Q, Low)).

%% @doc Include an exact word below the frequency cutoff. The two
%% lexically last completions outnumber all the other longer words.
suggestions(N, Stem) ->
    Word = fun(I) -> <<Stem/binary, (hb_util:bin(100000 + I))/binary>> end,
    Words = [Stem, Word(N), Word(N - 1) | [Word(I) || I <- lists:seq(1, N)]],
    Rows = lists:enumerate(Words),
    Counts = lists:foldl(fun(W, M) -> M#{W => maps:get(W, M, 0) + 1} end, #{}, Words),
    ByCount = lists:sort([{-D, W} || {W, D} <- maps:to_list(Counts), W =/= Stem]),
    Chosen = [Stem | [W || {_, W} <- lists:sublist(ByCount, 8)]],
    ID = fun(I) -> <<Stem/binary, (hb_util:bin(I))/binary>> end,
    Expected = [ID(I) || {I, W} <- Rows, lists:member(W, Chosen)],
    Source = fun(Offset, Count) ->
        [
            {I - 100000, ID(I), #{
                <<$w, W/binary>> => I rem 4,
                dev_search_index_text:filter(<<"genre">>, hb_util:bin(I rem 2)) => 0,
                dev_search_index_text:filter(<<"flag">>, hb_util:bin(I rem 3)) => 0
            }, {[], <<0, W/binary, 0>>}}
        ||
            {I, W} <- lists:sublist(Rows, Offset + 1, Count)
        ]
    end,
    Fields = #{<<"search-index-fields">> => [<<"headline">>],
        <<"search-index-filters">> => [<<"flag">>, <<"genre">>]},
    Store = test_lmdb(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(Store, Dir, length(Rows), Source, 2, Fields),
    Q = #{<<"q">> => Stem, <<"mode">> => <<"prefix">>, <<"sort">> => <<"newest">>},
    {Q, Fields#{<<"search-index-segments">> => [Store]}, Expected}.

prefix_128_test() ->
    {Q, Opts, _} = suggestions(127, <<"al">>),
    ?assertEqual([<<"al", (hb_util:bin(I))/binary>> || I <- lists:seq(1, 130)],
        pages(Q, Opts)).

prefix_129_test() -> broad(129).
prefix_1000_test() -> broad(1000).
prefix_50000_test_() -> {timeout, 120, fun() -> broad(50000) end}.

broad(N) ->
    {Q, Opts, Expected} = suggestions(N - 1, <<"alpha">>),
    % "alpha" is a longer completion here and takes one of the eight places.
    ?assertEqual(lists:sublist(Expected, 8) ++ lists:nthtail(9, Expected),
        pages(Q#{<<"q">> := <<"al">>}, Opts)).

prefix_exact_test() ->
    {Q, Opts, [Exact | _]} = suggestions(129, <<"al">>),
    ?assert(lists:member(Exact, pages(maps:remove(<<"sort">>, Q), Opts))).

prefix_selection_test() ->
    {Q, Opts, Expected} = suggestions(129, <<"al">>),
    ?assertEqual(Expected, pages(Q#{<<"limit">> => 3}, Opts)),
    Ranked = [{-(hb_util:int(I) rem 4 + 1), hb_util:int(I), ID}
        || <<"al", I/binary>> = ID <- Expected],
    {ok, Page} = request(maps:remove(<<"sort">>, Q), Opts),
    ?assertEqual([ID || {_, _, ID} <- lists:sort(Ranked)], maps:get(<<"ids">>, Page)),
    Weight = round(256 * math:log(133 / 2.5)),
    ?assertEqual([-V * Weight || {V, _, _} <- lists:sort(Ranked)], maps:get(<<"scores">>, Page)).

prefix_filtered_test() ->
    {Q, Opts, _} = suggestions(129, <<"al">>),
    W = where(#{<<"genre">> => <<"1">>, <<"flag">> => 0}),
    ?assertEqual([<<"al3">>, <<"al9">>], pages(maps:merge(Q, W), Opts)).

prefix_images_test() ->
    {Q, Opts, A} = suggestions(129, <<"ala">>),
    {_, More, B} = suggestions(1000, <<"alb">>),
    Stores = lists:append([maps:get(<<"search-index-segments">>, O) || O <- [Opts, More]]),
    % At "al" neither of the two longer stems is an exact word.
    Top = lists:append([[X, Y] || {X, Y} <- lists:zip(lists:sublist(A, 8), lists:sublist(B, 8))]),
    ?assertEqual(Top ++ lists:nthtail(9, A) ++ lists:nthtail(9, B),
        pages(Q#{<<"q">> := <<"al">>, <<"limit">> => 2},
            Opts#{<<"search-index-segments">> := Stores})).

%% @doc Live selection has no shared frequency counter. A full word
%% and the first eight strictly longer words survive a broad probe.
prefix_live_selection_test() ->
    Tail = test_lmdb(),
    Opts = #{<<"search-index-fields">> => [<<"headline">>], <<"search-index-store">> => Tail},
    IDs = [<<"al">> | [<<"al", (hb_util:bin(I))/binary>> || I <- lists:seq(100, 228)]],
    lists:foreach(fun(ID) ->
        ok = dev_search_index_live:publish(Tail, 100, ID, #{<<$w, ID/binary>> => 1},
            {[-1, 0], <<>>}, Opts)
    end, IDs),
    Q = #{<<"q">> => <<"al">>, <<"mode">> => <<"prefix">>},
    ?assertEqual(lists:sublist(IDs, 9), pages(Q, Opts)).

%% @doc A required word can also complete the prefix. Its own impact
%% is no upper bound on the other completion in the same vector.
prefix_overlap_test() ->
    Tail = test_lmdb(),
    Opts = #{<<"search-index-fields">> => [<<"headline">>], <<"search-index-store">> => Tail},
    ok = dev_search_index_live:publish(Tail, 101, <<"first">>, #{<<"walo">> => 2},
        {[-1, 0], <<>>}, Opts),
    ok = dev_search_index_live:publish(Tail, 100, <<"both">>, #{<<"walo">> => 0, <<"waloe">> => 3},
        {[-1, 0], <<>>}, Opts),
    Q = #{<<"q">> => <<"alo al">>, <<"mode">> => <<"prefix">>, <<"limit">> => 1},
    ?assertEqual([<<"both">>, <<"first">>], pages(Q, Opts)).

prefix_tail_test() ->
    {Q, Opts, Expected} = suggestions(129, <<"al">>),
    Tail = test_lmdb(),
    Both = Opts#{<<"search-index-store">> => Tail},
    ok = dev_search_index_live:publish(Tail, 101000, <<"live">>, #{<<"walpaca">> => 1},
        {[-1, 0], <<>>}, Both),
    ?assertEqual([<<"live">> | Expected], pages(Q, Both)).

prefix_after_write_test() ->
    {Q, Opts, [_ | Rest]} = suggestions(129, <<"al">>),
    Tail = test_lmdb(),
    Both = Opts#{<<"search-index-store">> => Tail},
    {ok, #{<<"cursor">> := Cursor}} = request(Q#{<<"limit">> => 1}, Both),
    More = Q#{<<"cursor">> => Cursor},
    ?assertEqual(Rest, search(More, Both)),
    ok = dev_search_index_live:publish(Tail, 101000, <<"live">>, #{<<"walpaca">> => 1},
        {[-1, 0], <<>>}, Both),
    ?assertEqual(Rest, search(More, Both)).

%% @doc A broad live prefix still searches its selected completions.
%% Bind group values to the cursor independently of time and sort.
expansion_test() ->
    Opts = catalogue(),
    [Tail] = dev_search_index_live:stores(Opts),
    Words = maps:from_list([
        {<<"wcompletion", (integer_to_binary(N))/binary>>, 0} || N <- lists:seq(1, 129)
    ]),
    ok = dev_search_index_live:publish(Tail, 100, <<"a">>, Words, {[-1, 0], <<>>}, Opts),
    Q = #{<<"q">> => <<"completion">>, <<"mode">> => <<"prefix">>},
    ?assertEqual([<<"a">>], search(Q, Opts)),
    write(catalogue_item(), Opts),
    Page = #{<<"limit">> => 1, <<"where">> => <<"{\"colour\":[\"gold\",\"blue\"]}">>},
    {ok, #{<<"cursor">> := Cursor}} = request(Page, Opts),
    ?assertMatch({error, #{<<"status">> := 400}},
        request(Page#{<<"where">> := <<"{\"colour\":[\"gold\",\"red\"]}">>,
            <<"cursor">> => Cursor}, Opts)).

%% @doc A day tie across two lanes must be resolved by ascending
%% locator, even when only the oldest hit is requested.
frozen_oldest_test() ->
    Store = test_lmdb(),
    V = #{<<"wgarden">> => 1},
    New = [{-2, hb_util:bin(I), V} || I <- lists:seq(101, 163)],
    Old = [{-1, K, V} || K <- [<<"aaa">>, <<"bbb">>]],
    build(Store, New ++ Old),
    Q = #{<<"q">> => <<"garden">>, <<"sort">> => <<"oldest">>, <<"limit">> => 1},
    ?assertEqual([ID || {_, ID, _} <- Old ++ New],
        pages(Q, #{<<"search-index-segments">> => [Store]})).

%% @doc Expanding a prefix after a write must preserve the original
%% request's cursor. A different prefix still needs its own cursor.
prefix_cursor_test() ->
    Opts = catalogue(),
    Item = catalogue_item(),
    write(Item#{<<"label">> := <<"garden">>, <<"made">> := 30}, Opts),
    Next = write(Item#{<<"label">> := <<"garage">>, <<"made">> := 20}, Opts),
    Q = #{<<"q">> => <<"gar">>, <<"mode">> => <<"prefix">>,
        <<"sort">> => <<"newest">>, <<"limit">> => 1},
    {ok, #{<<"cursor">> := C}} = request(Q, Opts),
    More = Q#{<<"cursor">> => C},
    ?assertEqual([Next], search(More, Opts)),
    write(Item#{<<"label">> := <<"garlic">>, <<"made">> := 40}, Opts),
    ?assertEqual([Next], search(More, Opts)),
    ?assertMatch({error, #{<<"status">> := 400}}, request(More#{<<"q">> := <<"ga">>}, Opts)).

%% @doc A repeated edit can encode the same number as a decimal text.
%% A genuinely different comparison value must still cause a fork.
equivalent_edit_test() ->
    Opts = catalogue(),
    Root = write(catalogue_item(), Opts),
    Edit = #{<<"kind">> => <<"change">>, <<"serial">> => <<"x">>,
        <<"origin">> => Root, <<"parent">> => Root, <<"step">> => 1,
        <<"op">> => <<"rename">>, <<"label">> => <<"Cotton">>,
        <<"clock">> => 4, <<"token-id">> => <<"one">>},
    V1 = write(Edit, Opts),
    Q = where(#{<<"item">> => Root}),
    ?assertEqual([V1], search(Q, Opts)),
    V2 = write(Edit#{<<"clock">> := <<"4">>}, Opts),
    ?assertEqual([min(V1, V2)], search(Q, Opts)),
    write(Edit#{<<"clock">> := <<"5">>}, Opts),
    ?assertEqual([Root], search(Q, Opts)).

%% @doc Only the configured shorthand fields can be flat. Keep unrelated
%% transport metadata out of the selection.
flat_predicate_test() ->
    Opts = catalogue(),
    ID = write(catalogue_item(), Opts),
    Q = #{<<"q">> => <<"linen">>},
    ?assertEqual([], search(maps:merge(Q, where(#{<<"since">> => 50})), Opts)),
    ?assertEqual([ID], search(Q#{<<"x-trace">> => <<"ok">>}, Opts)),
    lists:foreach(
        fun(Key) ->
            ?assertMatch({error, #{<<"status">> := 400}}, request(Q#{Key => <<"50">>}, Opts))
        end,
        [<<"since">>, <<"until">>, <<"min-length">>, <<"max-length">>,
            <<"colour">>, <<"not-colour">>, <<"all-colour">>, <<"not-maker">>]
    ).

%% @doc Compare complete walks, including every page size, against a
%% total sort of the input. Vary impact, day, cost and locator
%% independently. Equal scores and equal times cross lane boundaries.
tied_walks_test_() -> {timeout, 600, fun tied_walks/0}.

tied_walks() ->
    rand:seed(exsss, {7, 8, 9}),
    Rows = lists:sort([
        {1 - rand:uniform(5), hb_util:encode(rand:bytes(9)),
            rand:uniform(4) - 1, rand:uniform(7)}
    ||
        _ <- lists:seq(1, 300)
    ]),
    {A, Rest} = lists:split(100, Rows),
    {B, C} = lists:split(100, Rest),
    Fields = numeric_fields(),
    Tail = test_lmdb(),
    Live = Fields#{<<"search-index-store">> => Tail},
    lists:foreach(
        fun({T, ID, I, Cost}) ->
            ok = dev_search_index_live:publish(Tail, -T, ID,
                #{<<"wleaf">> => I}, {[-1, Cost], <<0,"leaf",0>>}, Live)
        end,
        C
    ),
    All = tied_image(Rows, Fields),
    Parts = [tied_image(P, Fields) || P <- [A, B]],
    tied_walks(Rows, Fields#{<<"search-index-segments">> => [All]}),
    tied_walks(C, Live),
    tied_walks(Rows, Live#{<<"search-index-segments">> => Parts}).

tied_image(Rows, Fields) ->
    Store = test_lmdb(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Source = fun(0, _) ->
        [{T, ID, #{<<"wleaf">> => I}, {[-1, A], <<0,"leaf",0>>}} || {T, ID, I, A} <- Rows]
    end,
    dev_search_index_build:build(Store, Dir, length(Rows), Source, 1, Fields),
    Store.

tied_walks(Rows, Opts) ->
    lists:foreach(
        fun({Sort, Key}) ->
            Expected = [ID || {_, _, ID} <- lists:sort([
                {Key(T, I, A), T, ID} || {T, ID, I, A} <- Rows
            ])],
            lists:foreach(
                fun(Limit) ->
                    Q = #{<<"sort">> => Sort, <<"q">> => <<"leaf">>, <<"limit">> => Limit},
                    ?assertEqual(Expected, tied_pages(Q, Opts, Expected))
                end,
                lists:seq(1, 100)
            )
        end,
        [
            {<<"newest">>, fun(T, _, _) -> T end},
            {<<"oldest">>, fun(T, _, _) -> -T end},
            {<<"relevance">>, fun(_, I, _) -> -I end},
            {<<"cost-asc">>, fun(_, _, A) -> A end},
            {<<"cost-desc">>, fun(_, _, A) -> -A end}
        ]
    ).

tied_pages(Req, Opts, Expected) ->
    {ok, Page = #{<<"ids">> := IDs}} = dev_search_index_query:run(Req, Opts),
    Limit = maps:get(<<"limit">>, Req),
    {Want, Rest} = lists:split(min(length(Expected), Limit), Expected),
    ?assertEqual(Want, IDs),
    case maps:find(<<"cursor">>, Page) of
        error -> IDs;
        {ok, Cursor} ->
            ?assertEqual(Limit, length(IDs)),
            IDs ++ tied_pages(Req#{<<"cursor">> => Cursor}, Opts, Rest)
    end.

%% @doc Check the metadata through the same lookup used for dispatch.
device_info_test() ->
    Base = #{<<"device">> => <<"search-index@1.0">>},
    ?assertEqual(#{exports => [<<"index">>, <<"query">>]}, hb_device:device_info(Base, #{})).
%% @doc A bare state key belongs to another application. It can neither
%% block publication nor supply the generation for a query.
namespace_test() ->
    S = test_lmdb(),
    ok = hb_store:write(S, #{<<"s1/state">> => <<"busy">>}, #{}),
    build(S, [{-1, <<"a">>, #{<<"wleaf">> => 1}}]),
    ?assertEqual({ok, <<"busy">>}, hb_store:read(S, <<"s1/state">>, #{})),
    ?assertMatch({ok, <<7, _/binary>>}, hb_store:read(S, <<"~search-index@1.0/s1/state">>, #{})),
    ?assertEqual([<<"a">>], search(#{<<"q">> => <<"leaf">>}, #{<<"search-index-segments">> => [S]})),
    ?assertEqual({ok, [<<"state">>]}, hb_store:list(S, <<"s1">>, #{})).

%% @doc The vocabulary cap limits new words, not the frequencies of
%% retained words. A late repetition still increases the impact.
frequency_limit_test() ->
    Label = [<<" token", (hb_util:bin(I))/binary>> || I <- lists:seq(1, 999)],
    Text = iolist_to_binary([<<"pearl">>, Label, <<" excess pearl pearl pearl">>]),
    {Terms, _} = dev_search_index_text:project(#{<<"headline">> => Text},
        #{<<"search-index-fields">> => [<<"headline">>]}),
    ?assertEqual(1001, map_size(Terms)),
    ?assertNot(maps:is_key(<<"wexcess">>, Terms)),
    ?assertEqual(1, maps:get(<<"wpearl">>, Terms)).

%% @doc Missing or invalid length must never satisfy a numeric range.
missing_duration_test() ->
    Opts = catalogue(),
    Item = catalogue_item(),
    write(maps:remove(<<"seconds">>, Item), Opts),
    [write(Item#{<<"seconds">> := V}, Opts) || V <- [<<>>, <<"oops">>, -1]],
    Zero = write(Item#{<<"seconds">> := <<"0">>}, Opts),
    ?assertEqual([Zero], search(where(#{<<"max-length">> => 0}), Opts)).

%% @doc Numbered values can have gaps. Only numeric positions count.
numbered_values_test() ->
    Opts = catalogue(),
    Values = #{<<"1">> => <<"red">>, <<"8">> => <<"blue">>, <<"x">> => <<"green">>},
    ID = write((catalogue_item())#{<<"dyes">> := Values}, Opts),
    ?assertEqual([ID], search(where(#{<<"colour">> => <<"blue">>}), Opts)),
    ?assertEqual([], search(where(#{<<"colour">> => <<"green">>}), Opts)).

%% @doc Missing ancestry is replayable. A published entry missing its
%% metadata is a store failure, not an unrecognized predecessor.
predecessor_test() ->
    Store = test_lmdb(),
    ID = hb_util:encode(crypto:strong_rand_bytes(32)),
    Lookup = fun() -> dev_search_index_versions:parent(Store, ID, 1, ID, #{}) end,
    ?assertEqual(missing, Lookup()),
    Entry = hb_util:encode(<<0, 0:256, 0, ID/binary, 0:256>>),
    Key = <<"~search-index@1.0/s2/v/", ID/binary, "/", Entry/binary>>,
    ok = hb_store:write(Store, #{Key => <<>>}, #{}),
    ?assertEqual({error, not_found}, Lookup()).

-endif.
