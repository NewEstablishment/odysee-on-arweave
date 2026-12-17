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

%% @doc IDs, hashes, numbers and key names are not words, alone or inside
%% prose. Each scalar is still an exact value under its key. Commitments
%% and private keys are neither.
identifiers_test() ->
    Opts = test_opts(),
    Target = hb_util:human_id(crypto:strong_rand_bytes(32)),
    Hash = binary:encode_hex(crypto:hash(sha256, <<"payload">>), lowercase),
    Msg = #{
        <<"headline">> => <<"visible prose">>,
        <<"target">> => Target,
        <<"digest">> => Hash,
        <<"inline">> => <<"see ", Target/binary, " and ", Hash/binary>>,
        <<"count">> => 4242,
        <<"priv">> => #{ <<"note">> => <<"concealed">> }
    },
    {Terms, _} = dev_search_index_text:project(Msg, #{}),
    ?assertEqual(
        [<<"wand">>, <<"wprose">>, <<"wsee">>, <<"wvisible">>],
        lists:sort([K || <<$w, _/binary>> = K <- maps:keys(Terms)])
    ),
    ID = write(Msg, Opts),
    ?assertEqual([ID], search(#{ <<"q">> => <<"visible">> }, Opts)),
    lists:foreach(
        fun(Q) -> ?assertEqual([], search(#{ <<"q">> => Q }, Opts)) end,
        [<<"4242">>, <<"headline">>, <<"target">>, <<"concealed">>, <<"httpsig">>]
    ),
    ?assertEqual(
        [ID],
        search(
            where(#{ <<"target">> => Target, <<"digest">> => Hash, <<"count">> => 4242 }),
            Opts
        )
    ),
    ?assertEqual([], search(where(#{ <<"note">> => <<"concealed">> }), Opts)).

%% @doc A message of an application this device has never seen is found
%% by the words of its values at any depth, and filtered by its own keys.
%% A key that looks like an operator is only a key.
unfamiliar_fields_test() ->
    Opts = test_opts(),
    Stew = #{
        <<"dish">> => <<"Smoky Lentil Stew">>,
        <<"steps">> => [<<"Soak the beans">>, <<"Simmer with paprika">>],
        <<"meta">> => #{ <<"cuisine">> => <<"Basque">>, <<"serves">> => 4, <<"vegan">> => true },
        <<"not-blue">> => <<"navy">>
    },
    A = write(Stew, Opts),
    B = write(
        Stew#{
            <<"dish">> := <<"Lentil Soup">>,
            <<"meta">> := #{ <<"cuisine">> => <<"Basque">>, <<"serves">> => 2 }
        },
        Opts
    ),
    Both = lists:sort([A, B]),
    ?assertEqual([A], search(#{ <<"q">> => <<"smoky paprika">> }, Opts)),
    ?assertEqual(Both, lists:sort(search(#{ <<"q">> => <<"basque lentil">> }, Opts))),
    ?assertEqual([], search(#{ <<"q">> => <<"cuisine">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"dish">> }, Opts)),
    ?assertEqual(Both, lists:sort(search(where(#{ <<"cuisine">> => <<"Basque">> }), Opts))),
    ?assertEqual([A], search(where(#{ <<"serves">> => 4, <<"vegan">> => true }), Opts)),
    ?assertEqual([A], search(where(#{ <<"dish">> => <<"Smoky Lentil Stew">> }), Opts)),
    ?assertEqual([A], search(where(#{ <<"dish">> => <<"smoky lentil stew">> }), Opts)),
    ?assertEqual([], search(where(#{ <<"dish">> => <<"Smoky Lentil">> }), Opts)),
    ?assertEqual(Both,
        lists:sort(search(where(#{ <<"steps">> => <<"Simmer with paprika">> }), Opts))),
    ?assertEqual(Both, lists:sort(search(where(#{ <<"not-blue">> => <<"navy">> }), Opts))),
    ?assertEqual([B],
        search(where(#{ <<"cuisine">> => <<"Basque">> }, #{ <<"serves">> => [4, 8] }), Opts)),
    ?assertEqual([], search(where(#{ <<"serves">> => 3 }), Opts)).

%% @doc A key another application gives meaning to is an ordinary key. A
%% claim projects exactly like the same values under made-up keys, and a
%% tag such as `mature' is neither dropped nor treated as a flag.
claim_keys_test() ->
    Claim = fun(Outputs, Value, ClaimID, Name, Tags, Title, Type) ->
        #{
            Outputs => #{
                <<"0">> => #{
                    ClaimID => <<"5398cff749ced5cfdea824dfbff0387ded22261b">>,
                    Name => <<"wild-swim">>,
                    Value => #{
                        Type => <<"video">>,
                        Tags => [<<"mature">>, <<"Outdoors">>],
                        Title => <<"Wild Swimming">>
                    }
                }
            }
        }
    end,
    Odysee = Claim(<<"outputs">>, <<"value">>, <<"claim-id">>, <<"claim-name">>,
        <<"tags">>, <<"title">>, <<"stream_type">>),
    Other = Claim(<<"a">>, <<"d">>, <<"b">>, <<"c">>, <<"f">>, <<"g">>, <<"e">>),
    {Terms, Text} = dev_search_index_text:project(Odysee, #{}),
    {Plain, Text} = dev_search_index_text:project(Other, #{}),
    Words = fun(T) -> maps:filter(fun(K, _) -> binary:first(K) =:= $w end, T) end,
    ?assertEqual(Words(Plain), Words(Terms)),
    ?assertEqual(
        [<<"wmature">>, <<"woutdoors">>, <<"wswim">>, <<"wswimming">>, <<"wvideo">>, <<"wwild">>],
        lists:sort(maps:keys(Words(Terms)))
    ),
    ?assertEqual(map_size(Plain), map_size(Terms)),
    Opts = test_opts(),
    ID = write(Odysee, Opts),
    ?assertEqual([ID], search(where(#{ <<"tags">> => <<"mature">> }), Opts)),
    ?assertEqual([ID], search(#{ <<"q">> => <<"mature swimming">> }, Opts)),
    ?assertEqual([ID], search(where(#{ <<"claim-id">> =>
        <<"5398cff749ced5cfdea824dfbff0387ded22261b">> }), Opts)),
    ?assertEqual([], search(where(#{ <<"type">> => <<"stream">> }), Opts)).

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
    Keys = [<<"groups">>, <<"exclude">>, <<"timed">>],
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

%% @doc Writing a message again leaves one key for each of its words,
%% under its signed ID only.
reindex_test() ->
    Opts = #{ <<"search-index-store">> := Store } = test_opts(),
    Signed = hb_message:commit(#{ <<"headline">> => <<"written twice">> }, Opts),
    {ok, _} = hb_cache:write(Signed, Opts),
    {ok, _} = hb_cache:write(Signed, Opts),
    ID = hb_message:id(Signed, signed, Opts),
    ?assertEqual([ID], search(#{ <<"q">> => <<"twice">> }, Opts)),
    Live = <<"~search-index@1.0/s1/live/", (hb_util:encode(<<"wtwice">>))/binary>>,
    {ok, [Row]} = hb_store:list(Store, Live, Opts),
    ?assertEqual(ID, binary:part(Row, byte_size(Row), -byte_size(ID))).

%% @doc A write cut short after its place was recorded completes at that
%% place, and only there.
resume_test() ->
    Opts = #{ <<"search-index-store">> := [Store] } = test_opts(),
    Signed = hb_message:commit(#{ <<"headline">> => <<"interrupted write">> }, Opts),
    ID = hb_message:id(Signed, signed, Opts),
    Seen = <<"~search-index@1.0/s1/i/", (hb_util:encode(ID))/binary>>,
    ok = hb_store:write(Store, #{ Seen => <<"42">> }, Opts),
    ?assertEqual([], search(#{ <<"q">> => <<"interrupted">> }, Opts)),
    {ok, _} = hb_cache:write(Signed, Opts),
    {ok, _} = hb_cache:write(Signed, Opts),
    Q = #{ <<"q">> => <<"interrupted">> },
    ?assertEqual([ID], search(Q#{ <<"until">> => 42 }, Opts)),
    ?assertEqual([], search(Q#{ <<"since">> => 43 }, Opts)).

%% @doc A message whose commitments name no committer is found under them.
%% A message without a commitment, such as a part of a larger message that
%% the cache writes separately, is not a document. A node without a store
%% for the index indexes nothing.
unsigned_test() ->
    Opts = test_opts(),
    Msg = hb_message:commit(
        #{ <<"headline">> => <<"unsigned words">> },
        Opts,
        #{ <<"type">> => <<"unsigned">> }
    ),
    {ok, _} = hb_cache:write(Msg, Opts),
    ?assertEqual(
        maps:keys(maps:get(<<"commitments">>, Msg)),
        search(#{ <<"q">> => <<"unsigned">> }, Opts)
    ),
    {ok, _} = hb_cache:write(#{ <<"headline">> => <<"uncommitted words">> }, Opts),
    ?assertEqual([], search(#{ <<"q">> => <<"uncommitted">> }, Opts)),
    Without = maps:remove(<<"search-index-store">>, Opts),
    write(#{ <<"headline">> => <<"storeless words">> }, Without),
    ?assertEqual([], search(#{ <<"q">> => <<"storeless">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"storeless">> }, Without)).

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
    Opts = #{ <<"search-index-store">> := Store } = test_opts(),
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
    ID = write(#{ <<"headline">> => <<"official words">> }, Opts),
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

%% @doc Build a genuine immutable segment in an isolated test store. Rows
%% without text have an empty phrase sequence.
build(Store, Rows) ->
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(
        Store, Dir, length(Rows),
        fun(Offset, N) ->
            [{T, ID, Terms, <<>>} || {T, ID, Terms} <- lists:sublist(Rows, Offset + 1, N)]
        end,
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
    {Terms, _} = dev_search_index_text:project(Msg, #{}),
    ?assert(is_map_key(<<"wbefore">>, Terms)),
    ?assertNot(is_map_key(<<"winside">>, Terms)),
    ?assert(is_map_key(<<"wafter">>, Terms)).

%% @doc Filters are exact, do not split phrases, and derive the signer
%% from the selected commitment even when the body names another signer.
filters_test() ->
    Opts = test_opts(),
    Signed = hb_message:commit(
        #{
            <<"headline">> => <<"music to relax">>,
            <<"genre">> => <<"stream">>,
            <<"shelf">> => <<"CaseSensitive">>,
            <<"shade">> => [<<"New Wave">>, <<"other">>],
            <<"signer">> => <<"impostor">>
        },
        Opts
    ),
    {ok, _} = hb_cache:write(Signed, Opts),
    ID = hb_message:id(Signed, signed, Opts),
    Signer = hb_util:deep_get(
        [ID, <<"committer">>], maps:get(<<"commitments">>, Signed), Opts
    ),
    ?assert(is_binary(Signer)),
    New = write(#{ <<"shade">> => <<"New Wave">> }, Opts#{ <<"priv-wallet">> := ar_wallet:new() }),
    Shade = #{ <<"shade">> => <<"New Wave">> },
    ?assertEqual(lists:sort([New, ID]), lists:sort(search(where(Shade), Opts))),
    ?assertEqual([], search(where(#{ <<"shade">> => <<"wave">> }), Opts)),
    ?assertEqual([ID], search(where(#{ <<"shelf">> => <<"casesensitive">> }), Opts)),
    ?assertEqual([ID], search(where(#{ <<"shelf">> => <<"CASESENSITIVE">> }), Opts)),
    % Twenty-one ligatures fit in 64 bytes but normalize to far more.
    Ligatures = binary:copy(<<"\x{FDFA}"/utf8>>, 21),
    ?assertMatch(
        {error, #{ <<"status">> := 400 }},
        request(where(#{ <<"shelf">> => Ligatures }), Opts)
    ),
    ?assertEqual([], search(#{ <<"signer">> => <<"impostor">> }, Opts)),
    ?assertEqual([ID], search(#{ <<"signer">> => Signer }, Opts)),
    ?assertEqual(
        [ID],
        search(
            (where(Shade#{ <<"genre">> => <<"stream">>, <<"shelf">> => <<"CaseSensitive">> }))#{
                <<"q">> => <<"relax">>,
                <<"signer">> => Signer
            },
            Opts
        )
    ),
    ?assertMatch(
        {error, #{ <<"status">> := 400 }},
        request(where(#{ <<"signer">> => Signer }), Opts)
    ).

%% @doc Each `any' object needs one of its pairs, whatever their keys,
%% and every object must match.
any_test() ->
    Opts = test_opts(),
    Shelf = write(#{ <<"shelf">> => <<"left">>, <<"shade">> => [<<"red">>, <<"blue">>] }, Opts),
    Rack = write(#{ <<"rack">> => <<"left">>, <<"shade">> => <<"red">> }, Opts),
    _ = write(#{ <<"shelf">> => <<"right">>, <<"shade">> => <<"red">> }, Opts),
    Either = #{ <<"shelf">> => <<"left">>, <<"rack">> => <<"left">> },
    Any = fun(Objects) -> #{ <<"any">> => hb_util:bin(json:encode(Objects)) } end,
    ?assertEqual(lists:sort([Shelf, Rack]), lists:sort(search(Any(Either), Opts))),
    ?assertEqual([Shelf], search(Any([Either, #{ <<"shade">> => <<"blue">> }]), Opts)),
    ?assertEqual(
        [Shelf],
        search(Any([#{ <<"shade">> => <<"red">> }, #{ <<"shade">> => <<"blue">> }]), Opts)
    ),
    ?assertEqual([Rack], search((Any(Either))#{ <<"where">> => <<"{\"rack\":\"left\"}">> }, Opts)),
    ?assertEqual([Shelf], search((Any(Either))#{ <<"q">> => <<"blue">> }, Opts)),
    [
        ?assertMatch({error, #{ <<"status">> := 400 }}, request(Any(Bad), Opts))
    ||
        Bad <- [[#{}], #{ <<"signer">> => <<"x">> }, lists:duplicate(65, Either), [<<"left">>]]
    ].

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
                {I - N, hb_util:bin(I), #{ <<"wpartial">> => 1 }, <<>>}
            ||
                I <- lists:seq(0, N - 1)
            ];
           (16384, 1) ->
            {ok, [Run]} = file:list_dir(Dir),
            ok = file:write_file(filename:join(Dir, Run), <<>>),
            [{0, <<"last">>, #{}, <<>>}]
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
    Opts = test_opts(),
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
            #{ <<"since">> => -1 },
            #{ <<"until">> => <<"soon">> },
            where(#{ <<"shade">> => binary:copy(<<"x">>, 65) }),
            where(#{ <<"shade">> => <<>> }),
            where(#{ <<"commitments">> => <<"x">> })
        ]
    ),
    Huge = << <<(integer_to_binary(I))/binary, 32>> || I <- lists:seq(10, 1000009) >>,
    {Terms, _} = dev_search_index_text:project(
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
    {Limited, _} = dev_search_index_text:project(#{ <<"body">> => Short }, #{}),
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
    ?assertEqual(lists:sort(IDs), lists:sort(search(#{ <<"q">> => <<"shared">> }, Opts))).

%% @doc An exact multi-segment page can straddle score and time ties. The
%% tail orders a write by the time it was first indexed.
merged_test() ->
    A = hb_test_utils:test_store(),
    B = hb_test_utils:test_store(),
    Terms = #{ <<"wacross">> => 0, dev_search_index_text:filter(<<"shade">>, <<"first">>) => 0 },
    build(A, [{-4, <<"a">>, Terms}, {-2, <<"b">>, Terms}]),
    build(B, [{-4, <<"z">>, Terms}, {-1, <<"c">>, Terms#{ <<"wacross">> := 2 }}]),
    Opts = (test_opts())#{<<"search-index-segments">> => [A, B]},
    ID = write(#{ <<"headline">> => <<"across">> }, Opts),
    Q = #{ <<"q">> => <<"across">>, <<"limit">> => 2 },
    {ok, #{ <<"ids">> := First, <<"cursor">> := Cursor }} = request(Q, Opts),
    ?assertEqual([<<"c">>, ID], First),
    ?assertMatch(
        {error, #{ <<"status">> := 400 }},
        request(Q#{ <<"cursor">> => Cursor }, Opts#{ <<"search-index-segments">> => [A] })
    ),
    ?assertEqual([<<"a">>, <<"z">>], search(Q#{ <<"cursor">> => Cursor }, Opts)),
    ?assertEqual([ID, <<"a">>], search(Q#{ <<"sort">> => <<"newest">> }, Opts)),
    ?assertEqual(
        [<<"a">>, <<"z">>, <<"b">>, <<"c">>],
        search(where(#{ <<"shade">> => <<"first">> }), Opts)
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
    Opts = #{<<"search-index-segments">> => [Store]},
    Video = where(#{ <<"genre">> => <<"video">> }),
    ?assertEqual([ID(N) || N <- lists:seq(3, 79, 4)], search(Video#{ <<"q">> => <<"full">> }, Opts)),
    ?assertEqual(
        [ID(33411), ID(0), ID(777)],
        search(Video#{ <<"q">> => <<"sparse">>, <<"limit">> => 3 }, Opts)
    ).

%% @doc Mix a fresh writable store with a closed image. These predicates
%% must apply to the union before cutting a result page.
selection_test_() -> {timeout, 30, fun selection/0}.
selection() ->
    Store = test_lmdb(),
    Tail = test_lmdb(),
    Opts = #{<<"search-index-store">> => Tail, <<"search-index-segments">> => [Store]},
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Rows = [
        fixture(50, <<"a">>, <<"A">>, <<"green garden tea">>, [<<"red">>]),
        fixture(40, <<"b">>, <<"B">>, <<"green tea">>, [<<"red">>, <<"blue">>]),
        fixture(40, <<"c">>, <<"C">>, <<"other">>, [<<"blue">>]),
        fixture(0, <<"z">>, <<"C">>, <<"green">>, [])
    ],
    dev_search_index_build:build(Store, Dir, 4, fun(0, 4) -> Rows end, 1),
    {_, _, Terms, Text} = fixture(45, <<"d">>, <<"D">>, <<"green tea">>, [<<"red">>]),
    ok = dev_search_index_live:publish(Tail, 45, <<"d">>, Terms, Text, Opts),
    Group = where(#{<<"shelf">> => [<<"B">>, <<"D">>, <<"A">>],
        <<"locale">> => [<<"de">>, <<"en">>]}, #{<<"shelf">> => <<"A">>}),
    ?assertEqual([<<"d">>, <<"b">>], search(Group, Opts)),
    Shade = where(#{<<"shade">> => [<<"red">>, <<"blue">>]}, #{<<"shade">> => [<<"red">>]}),
    ?assertEqual([<<"c">>], search(Shade, Opts)),
    Dates = (where(#{<<"flag">> => 0}))#{<<"since">> => 40, <<"until">> => <<"45">>},
    ?assertEqual([<<"d">>, <<"b">>, <<"c">>], search(Dates, Opts)),
    ?assertEqual([<<"b">>, <<"c">>], search(#{<<"since">> => 40, <<"until">> => 40}, Opts)),
    ?assertEqual([<<"a">>, <<"d">>], search(where(#{}, #{<<"shelf">> => [<<"B">>, <<"C">>]}), Opts)),
    ?assertEqual([<<"b">>, <<"c">>, <<"d">>], search(Dates#{<<"sort">> => <<"oldest">>}, Opts)),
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
        [<<"newest">>, <<"oldest">>]
    ),
    ?assertMatch({error, #{<<"status">> := 422}},
        request(Group, Opts#{<<"search-index-max-calls">> => 3})).

fixture(T, ID, Shelf, Headline, Shades) ->
    Words = dev_search_index_text:split(Headline),
    Filters = [{<<"shelf">>, Shelf}, {<<"locale">>, <<"en">>}, {<<"flag">>, <<"0">>} |
        [{<<"shade">>, Shade} || Shade <- Shades]],
    Terms = maps:from_keys([<<"*">>] ++ [<<$w, W/binary>> || W <- Words] ++
        [dev_search_index_text:filter(K, V) || {K, V} <- Filters], 0),
    {-T, ID, Terms, dev_search_index_text:sequence(Words)}.

pages(Req, Opts) ->
    {ok, Page = #{<<"ids">> := IDs}} = request(Req, Opts),
    case maps:find(<<"cursor">>, Page) of
        error -> IDs;
        {ok, Cursor} -> IDs ++ pages(Req#{<<"cursor">> => Cursor}, Opts)
    end.

%% @doc Include a second phrase block and a value boundary, and refuse an
%% image in the previous format explicitly.
columns_test() ->
    Store = test_lmdb(),
    Opts = #{<<"search-index-segments">> => [Store]},
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Rows = [
        begin
            Headline = case I of 17 -> <<"green tea">>; _ -> <<"green">> end,
            {Terms, Text} = dev_search_index_text:project(
                #{<<"headline">> => Headline, <<"label">> => <<"tea">>}, #{}
            ),
            {I - 18, integer_to_binary(I), Terms, Text}
        end
    ||
        I <- lists:seq(1, 17)
    ],
    dev_search_index_build:build(Store, Dir, 17, fun(0, 17) -> Rows end, 1),
    Phrase = #{<<"q">> => <<"green tea">>, <<"mode">> => <<"phrase">>},
    ?assertEqual([<<"17">>], search(Phrase, Opts)),
    ?assertEqual([], search(Phrase#{<<"q">> => <<"tea green">>}, Opts)),
    ok = hb_store:write(Store, #{<<"~search-index@1.0/s1/state">> => <<7, 17:32, 0:128>>}, Opts),
    ?assertMatch({error, #{<<"status">> := 503}}, request(Phrase, Opts)).

%% @doc The compact spelling of an exact value cannot merge two
%% different strings or bleed into another field with the same value.
%% Case folds before packing, and bytes that are not text have no term.
exact_keys_test() ->
    Key = fun(Field, V) ->
        dev_search_index_block:term(dev_search_index_text:filter(Field, V))
    end,
    ID = <<"ab0123456789ab0123456789">>,
    Short = Key(<<"first">>, ID),
    ?assert(byte_size(Short) < byte_size(Key(<<"first">>, <<"xy0123456789ab0123456789">>))),
    ?assertEqual(Short, Key(<<"first">>, string:uppercase(ID))),
    ?assertNotEqual(Short, Key(<<"second">>, ID)),
    ?assertEqual(none, dev_search_index_text:filter(<<"first">>, binary:decode_hex(ID))),
    ?assertNotEqual(Short, Key(<<"first">>, <<"xy0123456789ab0123456789">>)).

%% @doc An exact value held by few documents shares a bucket with other
%% values. Its digest finds it there, and a value that no document holds
%% misses on both reads.
shared_roots_test() ->
    Store = test_lmdb(),
    Rows = [
        {-N, integer_to_binary(N), #{
            dev_search_index_text:filter(<<"serial">>, integer_to_binary(N)) => 0,
            dev_search_index_text:filter(<<"genre">>, <<"common">>) => 0
        }}
    ||
        N <- lists:seq(300, 1, -1)
    ],
    build(Store, Rows),
    Opts = #{<<"search-index-segments">> => [Store]},
    Serial = dev_search_index_text:filter(<<"serial">>, <<"42">>),
    ?assertEqual({error, not_found},
        hb_store:read(Store, dev_search_index_block:term(Serial), #{})),
    {Bucket, _} = dev_search_index_block:shared(Serial),
    ?assertMatch({ok, _}, hb_store:read(Store, Bucket, #{})),
    ?assertEqual([<<"42">>], search(where(#{<<"serial">> => 42}), Opts)),
    ?assertEqual([<<"42">>, <<"7">>],
        search(where(#{<<"serial">> => [7, 42], <<"genre">> => <<"common">>}), Opts)),
    ?assertEqual([], search(where(#{<<"serial">> => 301}), Opts)),
    ?assertEqual(300, length(pages(where(#{<<"genre">> => <<"common">>}), Opts))).

%% @doc A phrase containing two equal words cannot bridge two values.
%% Every neighbouring pair must match in order even when the initial
%% placement has collisions or the encoder stores literal text.
phrase_positions_test() ->
    Store = test_lmdb(),
    Opts = #{<<"search-index-segments">> => [Store]},
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Row = fun(I, N) ->
        Words = [integer_to_binary(K) || K <- lists:seq(1000, N)],
        Headline = iolist_to_binary(lists:join(<<" ">>, Words)),
        {Terms, Text} = dev_search_index_text:project(#{<<"headline">> => [Headline, Headline]}, #{}),
        {-I, integer_to_binary(I), Terms, Text}
    end,
    Rows = [Row(2, 1200), Row(1, 3100)],
    dev_search_index_build:build(Store, Dir, 2, fun(0, 2) -> Rows end, 1),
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

%% @doc Count before deduplication, across `where', `not' and `signer'.
%% Whitespace keeps the JSON valid at both sides of the byte boundary.
selection_bounds_test() ->
    Max = iolist_to_binary(json:encode(#{<<"shelf">> => lists:seq(1, 2048)})),
    Padded = <<Max/binary, (binary:copy(<<" ">>, 128 * 1024 - byte_size(Max)))/binary>>,
    Opts = test_opts(),
    ?assertEqual([], search(#{<<"where">> => Padded}, Opts)),
    ?assertMatch({error, #{<<"status">> := 400}},
        request(#{<<"where">> => Max, <<"signer">> => <<"someone">>}, Opts)),
    ?assertMatch({error, #{<<"status">> := 400}},
        request(where(#{<<"shade">> => lists:duplicate(300, <<"a">>)},
            #{<<"shade">> => lists:duplicate(1749, <<"b">>)}), Opts)),
    lists:foreach(
        fun(W) ->
            ?assertMatch({error, #{<<"status">> := 400}},
                request(#{<<"where">> => W}, Opts))
        end,
        [<<"[">>, <<"[]">>, <<"{\"shade\":[]}">>, <<"{\"shade\":null}">>,
            <<"{\"shade\":{\"a\":1}}">>,
            iolist_to_binary(json:encode(#{<<"shade">> => lists:seq(1, 2049)})),
            <<Padded/binary, " ">>]
    ).

%% @doc The default hook indexes public keys and values for every signer.
default_hook_test() ->
    Opts = test_opts(),
    Msg = #{<<"rainfall">> => <<"Highlands rainfall">>, <<"cookie">> => <<"sensitive">>},
    A = write(Msg, Opts),
    B = write(Msg, Opts#{<<"priv-wallet">> := ar_wallet:new()}),
    ?assertEqual(lists:sort([A, B]), lists:sort(search(#{<<"q">> => <<"rainfall highlands">>}, Opts))),
    ?assertEqual([], search(#{<<"q">> => <<"sensitive">>}, Opts)),
    ?assertMatch({error, #{<<"status">> := 400}},
        request(where(#{<<"cookie">> => <<"sensitive">>}), Opts)).

where(Fields) ->
    #{<<"where">> => iolist_to_binary(json:encode(Fields))}.

where(Fields, Not) ->
    (where(Fields))#{<<"not">> => iolist_to_binary(json:encode(Not))}.

%% @doc At most one page read and K vector reads for this ranked
%% word. The earlier time scan cannot reach the planted late high scores.
impact_test() ->
    Tail = test_lmdb(),
    Opts = #{<<"search-index-store">> => Tail, <<"search-index-max-calls">> => 21},
    Rows = [
        begin
            ID = integer_to_binary(1000 + I),
            Terms = #{<<"wcommon">> => I rem 4, <<"wother">> => (I div 5) rem 4},
            ok = dev_search_index_live:publish(Tail, 600 - I, ID, Terms, <<>>, Opts),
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

%% @doc A long run of equal dates already has the required ID order.
%% Reversing that run would spend one visibility check per candidate.
oldest_budget_test_() ->
    {timeout, 60, fun oldest_budget/0}.

oldest_budget() ->
    Store = test_lmdb(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    ID = fun(I) -> hb_util:bin(100000 + I) end,
    Source = fun(Start, Count) -> [
        {case I < 7 of true -> -15; false -> -5 end,
            ID(I), #{<<"wleaf">> => 1}, <<0,"leaf",0>>}
    ||
        I <- lists:seq(Start, Start + Count - 1)
    ] end,
    dev_search_index_build:build(Store, Dir, 17000, Source, 2),
    Tail = test_lmdb(),
    Opts = #{<<"search-index-store">> => Tail, <<"search-index-segments">> => [Store],
        <<"search-index-max-calls">> => 200},
    Q = #{<<"q">> => <<"le">>, <<"mode">> => <<"prefix">>,
        <<"sort">> => <<"oldest">>, <<"limit">> => 100},
    Expected = [ID(I) || I <- lists:seq(7, 16999) ++ lists:seq(0, 6)],
    ?assertEqual(Expected, pages(Q, Opts)).

%% @doc On a date walk the last complete window is a safe checkpoint.
%% Put a date tie across each boundary, with both an earlier segment and
%% a tail hit in the merge. A ranked walk has no such guarantee.
phrase_checkpoint_test_() -> {timeout, 60, fun phrase_checkpoint/0}.

phrase_checkpoint() ->
    Terms = #{<<"wsea">> => 1, <<"wblue">> => 1},
    Phrase = <<0,"blue",0,"sea",0>>,
    Date = fun(I) -> I div 7 - 10000 end,
    ID = fun(I) -> hb_util:bin(100000 + I) end,
    Hit = fun(I) -> I rem 4096 =:= 0 orelse I rem 16384 =:= 16383 end,
    Source = fun(Start, Count) -> [
        case Hit(I) of
            true -> {Date(I), ID(I), Terms, Phrase};
            false when I rem 256 =:= 0 ->
                {Date(I), ID(I), Terms, <<0,"sea",0,"blue",0>>};
            false -> {Date(I), ID(I), #{}, <<>>}
        end
    ||
        I <- lists:seq(Start, Start + Count - 1)
    ] end,
    Image = fun(N, Read) ->
        Store = test_lmdb(),
        Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
        ok = filelib:ensure_dir(Dir),
        dev_search_index_build:build(Store, Dir, N, Read, 2),
        Store
    end,
    Tiny = Image(1, fun(0, 1) -> [{-9000, <<"tiny">>, Terms, Phrase}] end),
    Large = Image(49152, Source),
    Tail = test_lmdb(),
    Opts = #{<<"search-index-store">> => Tail, <<"search-index-segments">> => [Tiny, Large],
        <<"search-index-max-calls">> => 155},
    ok = dev_search_index_live:publish(Tail, 4000, <<"tail">>, Terms, Phrase, Opts),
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
        Alone = #{<<"search-index-segments">> => [Large], <<"search-index-max-calls">> => 155},
        ?assertEqual([Key || {_, <<"1", _/binary>> = Key} <- Order], pages(Req, Alone)),
        Unread = Opts#{<<"search-index-segments">> := [Large, Tiny]},
        ?assertMatch({error, #{<<"status">> := 422}}, request(Req, Unread))
    end, [{<<"newest">>, 1}, {<<"oldest">>, -1}]),
    % The first match is in a long tie behind an unmatched date.
    Tied = Image(49152, fun(Start, Count) -> [
        case hb_util:int(Key) < 149052 of
            true -> {-300, Key, Words, Text};
            false -> {-10, Key, #{}, <<>>}
        end
    ||
        {_, Key, Words, Text} <- Source(Start, Count)
    ] end),
    Once = #{<<"search-index-segments">> => [Tied], <<"search-index-max-calls">> => 184},
    ?assertEqual([ID(I) || I <- lists:seq(0, 49051), Hit(I)],
        pages(Q#{<<"sort">> => <<"oldest">>}, Once)).

%% @doc Both required words occur in every lane. Once the page is
%% competitive the second window needs only the high-impact groups.
%% The highest possible score belongs to a non-adjacent occurrence.
phrase_score_test_() -> {timeout, 60, fun phrase_score/0}.

phrase_score() ->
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
        {I - 33000, hb_util:bin(I), #{<<"wblue">> => A, <<"wsea">> => B}, Text}
    end,
    Source = fun(Start, Count) -> [Row(I) || I <- lists:seq(Start, Start + Count - 1)] end,
    Store = test_lmdb(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(Store, Dir, 33000, Source, 2),
    Opts = #{<<"search-index-segments">> => [Store], <<"search-index-max-calls">> => 290},
    Q = #{<<"q">> => <<"blue sea">>, <<"mode">> => <<"phrase">>, <<"limit">> => 1},
    {ok, #{<<"ids">> := [<<"17000">>], <<"cursor">> := Cursor}} = request(Q, Opts),
    ?assertEqual([<<"0">>], search(Q#{<<"cursor">> => Cursor}, Opts)).

%% @doc A full window of unrelated co-occurrences cannot consume the
%% position budget. Exercise a repeated word, a value boundary, a row
%% with many different pairs and a final sparse window.
quoted_pairs_test_() -> {timeout, 60, fun quoted_pairs/0}.

quoted_pairs() ->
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
                dev_search_index_text:sequence(Words(I))}
        ||
            I <- lists:seq(Start, Start + N - 1)
        ]
    end,
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(Store, Dir, Count, Source, 2),
    Opts = #{<<"search-index-segments">> => [Store], <<"search-index-max-calls">> => 64},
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
        {I - 512, hb_util:bin(I), Terms, dev_search_index_text:sequence(Words(I))}
    ||
        I <- lists:seq(0, 511)
    ] end,
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(Store, Dir, 512, Source, 1),
    #{ <<"search-index-segments">> => [Store], <<"search-index-max-calls">> => 12 }.

%% @doc Both orders are present in long rows. Only the row with
%% forward adjacency contributes to the forward posting.
exact_pair_test() ->
    #{<<"search-index-segments">> := [Store]} = pair_image(),
    Key = dev_search_index_block:term(<<$p, "blue", 0, "sea">>),
    {ok, Bin} = hb_store:read(Store, Key, #{}),
    ?assertMatch({32, _}, dev_search_index_block:root(Bin)),
    ?assertEqual({error, not_found},
        hb_store:read(Store, dev_search_index_block:term(<<$p>>), #{})).

%% @doc Two large rows force separate runs. Deduplicate within each
%% row, and merge the last ordinary row into the same posting.
pair_spill_test() ->
    Store = test_lmdb(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(Store, Dir, 512, fun spill_rows/2, 1),
    Key = dev_search_index_block:term(<<$p, "74", 0, "10">>),
    {ok, Bin} = hb_store:read(Store, Key, #{}),
    ?assertMatch({3, _}, dev_search_index_block:root(Bin)),
    Opts = #{<<"search-index-segments">> => [Store]},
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
    [{I - 512, hb_util:bin(I), Terms, dev_search_index_text:sequence(Words(I))}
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
        ?assertError({'build-failed', _},
            dev_search_index_build:build(Store, Dir, 512, Source, 1)),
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
        {-10, hb_util:bin(10000 + I), Terms, Text}
    end,
    Source = fun(0, 4096) -> [Row(I) || I <- lists:seq(0, 4095)] end,
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(Store, Dir, 4096, Source, 1),
    #{ <<"search-index-segments">> => [Store] }.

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
        Key = dev_search_index_block:term(K),
        dev_search_index_block:root(dev_search_index_query:required(Ctx, Key))
    end,
    Req = #{<<"mode">> => <<"phrase">>, <<"q">> => <<"blue sea">>, <<"limit">> => Limit},
    {P, <<>>} = dev_search_index_plan:parse(Req),
    Keys = dev_search_index_plan:keys(P),
    Roots = maps:from_list([{K, Read(K)} || K <- Keys]),
    {Plan, Open} = dev_search_index_pairs:open(P, Roots, Read),
    dev_search_index_select:search(Ctx, 4096, Open,
        Plan#{weights => [{K, 1} || K <- Keys], cut => Cut}).

%% @doc A phrase scan needs one position read per group, and no
%% locator read at all for a lane with no actual phrase matches.
phrase_group_test() ->
    Store = test_lmdb(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Source = fun(0, 256) ->
        [
            {I - 300, hb_util:bin(I), #{<<"win">> => 1, <<"wgo">> => 1},
                case I rem 127 of
                    0 -> <<0,"in",0,"go",0>>;
                    _ -> <<0,"go",0,"in",0>>
                end}
        ||
            I <- lists:seq(1, 256)
        ]
    end,
    dev_search_index_build:build(Store, Dir, 256, Source, 1),
    Opts = #{<<"search-index-segments">> => [Store], <<"search-index-max-calls">> => 21},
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
            }, <<0, W/binary, 0>>}
        ||
            {I, W} <- lists:sublist(Rows, Offset + 1, Count)
        ]
    end,
    Store = test_lmdb(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    dev_search_index_build:build(Store, Dir, length(Rows), Source, 2),
    Q = #{<<"q">> => Stem, <<"mode">> => <<"prefix">>, <<"sort">> => <<"newest">>},
    {Q, #{<<"search-index-segments">> => [Store]}, Expected}.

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
    Opts = #{<<"search-index-store">> => Tail},
    IDs = [<<"al">> | [<<"al", (hb_util:bin(I))/binary>> || I <- lists:seq(100, 228)]],
    lists:foreach(fun(ID) ->
        ok = dev_search_index_live:publish(Tail, 100, ID, #{<<$w, ID/binary>> => 1}, <<>>, Opts)
    end, IDs),
    Q = #{<<"q">> => <<"al">>, <<"mode">> => <<"prefix">>},
    ?assertEqual(lists:sublist(IDs, 9), pages(Q, Opts)).

%% @doc A required word can also complete the prefix. Its own impact
%% is no upper bound on the other completion in the same vector.
prefix_overlap_test() ->
    Tail = test_lmdb(),
    Opts = #{<<"search-index-store">> => Tail},
    ok = dev_search_index_live:publish(Tail, 101, <<"first">>, #{<<"walo">> => 2}, <<>>, Opts),
    ok = dev_search_index_live:publish(Tail, 100, <<"both">>, #{<<"walo">> => 0, <<"waloe">> => 3},
        <<>>, Opts),
    Q = #{<<"q">> => <<"alo al">>, <<"mode">> => <<"prefix">>, <<"limit">> => 1},
    ?assertEqual([<<"both">>, <<"first">>], pages(Q, Opts)).

prefix_tail_test() ->
    {Q, Opts, Expected} = suggestions(129, <<"al">>),
    Tail = test_lmdb(),
    Both = Opts#{<<"search-index-store">> => Tail},
    ok = dev_search_index_live:publish(Tail, 101000, <<"live">>, #{<<"walpaca">> => 1}, <<>>, Both),
    ?assertEqual([<<"live">> | Expected], pages(Q, Both)).

prefix_after_write_test() ->
    {Q, Opts, [_ | Rest]} = suggestions(129, <<"al">>),
    Tail = test_lmdb(),
    Both = Opts#{<<"search-index-store">> => Tail},
    {ok, #{<<"cursor">> := Cursor}} = request(Q#{<<"limit">> => 1}, Both),
    More = Q#{<<"cursor">> => Cursor},
    ?assertEqual(Rest, search(More, Both)),
    ok = dev_search_index_live:publish(Tail, 101000, <<"live">>, #{<<"walpaca">> => 1}, <<>>, Both),
    ?assertEqual(Rest, search(More, Both)).

%% @doc A broad live prefix still searches its selected completions.
%% Bind group values to the cursor independently of time and sort.
expansion_test() ->
    Opts = test_opts(test_lmdb()),
    [Tail] = dev_search_index_live:stores(Opts),
    Words = maps:from_list([
        {<<"wcompletion", (integer_to_binary(N))/binary>>, 0} || N <- lists:seq(1, 129)
    ]),
    ok = dev_search_index_live:publish(Tail, 100, <<"a">>, Words, <<>>, Opts),
    Q = #{<<"q">> => <<"completion">>, <<"mode">> => <<"prefix">>},
    ?assertEqual([<<"a">>], search(Q, Opts)),
    write(#{<<"colour">> => [<<"gold">>, <<"aqua">>]}, Opts),
    Page = (where(#{<<"colour">> => [<<"gold">>, <<"blue">>]}))#{<<"limit">> => 1},
    {ok, #{<<"cursor">> := Cursor}} = request(Page, Opts),
    ?assertMatch({error, #{<<"status">> := 400}},
        request((where(#{<<"colour">> => [<<"gold">>, <<"red">>]}))#{
            <<"limit">> => 1, <<"cursor">> => Cursor}, Opts)).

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
    Opts = test_opts(test_lmdb()),
    [Tail] = dev_search_index_live:stores(Opts),
    Publish = fun(T, Label) ->
        {Terms, Text} = dev_search_index_text:project(#{<<"label">> => Label}, #{}),
        ok = dev_search_index_live:publish(Tail, T, Label, Terms, Text, Opts)
    end,
    Publish(30, <<"garden">>),
    Publish(20, <<"garage">>),
    Q = #{<<"q">> => <<"gar">>, <<"mode">> => <<"prefix">>,
        <<"sort">> => <<"newest">>, <<"limit">> => 1},
    {ok, #{<<"cursor">> := C}} = request(Q, Opts),
    More = Q#{<<"cursor">> => C},
    ?assertEqual([<<"garage">>], search(More, Opts)),
    Publish(40, <<"garlic">>),
    ?assertEqual([<<"garage">>], search(More, Opts)),
    ?assertMatch({error, #{<<"status">> := 400}}, request(More#{<<"q">> := <<"ga">>}, Opts)).

%% @doc Compare complete walks, including every page size, against a
%% total sort of the input. Vary impact, day and locator independently.
%% Equal scores and equal times cross lane boundaries.
tied_walks_test_() -> {timeout, 600, fun tied_walks/0}.

tied_walks() ->
    rand:seed(exsss, {7, 8, 9}),
    Rows = lists:sort([
        {1 - rand:uniform(5), hb_util:encode(rand:bytes(9)), rand:uniform(4) - 1}
    ||
        _ <- lists:seq(1, 300)
    ]),
    {A, Rest} = lists:split(100, Rows),
    {B, C} = lists:split(100, Rest),
    Tail = test_lmdb(),
    Live = #{<<"search-index-store">> => Tail},
    lists:foreach(
        fun({T, ID, I}) ->
            ok = dev_search_index_live:publish(Tail, -T, ID, #{<<"wleaf">> => I},
                <<0,"leaf",0>>, Live)
        end,
        C
    ),
    All = tied_image(Rows),
    Parts = [tied_image(P) || P <- [A, B]],
    tied_walks(Rows, #{<<"search-index-segments">> => [All]}),
    tied_walks(C, Live),
    tied_walks(Rows, Live#{<<"search-index-segments">> => Parts}).

tied_image(Rows) ->
    Store = test_lmdb(),
    Dir = filename:join("tmp", hb_util:list(hb_util:encode(crypto:strong_rand_bytes(12)))),
    ok = filelib:ensure_dir(Dir),
    Source = fun(0, _) ->
        [{T, ID, #{<<"wleaf">> => I}, <<0,"leaf",0>>} || {T, ID, I} <- Rows]
    end,
    dev_search_index_build:build(Store, Dir, length(Rows), Source, 1),
    Store.

tied_walks(Rows, Opts) ->
    lists:foreach(
        fun({Sort, Key}) ->
            Expected = [ID || {_, _, ID} <- lists:sort([
                {Key(T, I), T, ID} || {T, ID, I} <- Rows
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
            {<<"newest">>, fun(T, _) -> T end},
            {<<"oldest">>, fun(T, _) -> -T end},
            {<<"relevance">>, fun(_, I) -> -I end}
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
    ?assertMatch({ok, <<8, _/binary>>}, hb_store:read(S, <<"~search-index@1.0/s1/state">>, #{})),
    ?assertEqual([<<"a">>], search(#{<<"q">> => <<"leaf">>}, #{<<"search-index-segments">> => [S]})),
    ?assertEqual({ok, [<<"state">>]}, hb_store:list(S, <<"s1">>, #{})).

%% @doc The vocabulary cap limits new words, not the frequencies of
%% retained words. A late repetition still increases the impact.
frequency_limit_test() ->
    Label = [<<" token", (hb_util:bin(I))/binary>> || I <- lists:seq(1, 999)],
    Text = iolist_to_binary([<<"pearl">>, Label, <<" excess pearl pearl pearl">>]),
    {Terms, _} = dev_search_index_text:project(#{<<"headline">> => Text}, #{}),
    ?assertEqual(1001, map_size(Terms)),
    ?assertNot(maps:is_key(<<"wexcess">>, Terms)),
    ?assertEqual(1, maps:get(<<"wpearl">>, Terms)).

%% @doc Numbered values can have gaps. Only numeric positions take the
%% key above them.
numbered_values_test() ->
    Opts = test_opts(),
    Values = #{<<"1">> => <<"red">>, <<"8">> => <<"blue">>, <<"x">> => <<"green">>},
    ID = write(#{<<"colour">> => Values}, Opts),
    ?assertEqual([ID], search(where(#{<<"colour">> => <<"blue">>}), Opts)),
    ?assertEqual([], search(where(#{<<"colour">> => <<"green">>}), Opts)),
    ?assertEqual([ID], search(where(#{<<"x">> => <<"green">>}), Opts)).

-endif.
