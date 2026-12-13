%%% @doc `search-index@1.0': keyword search over the messages a node writes,
%%% with the node's own store as the index. There is no search server.
%%%
%%% Indexing is a handler of the kernel's `cache-write' hook, beside the
%%% `~match@1.0' index:
%%%
%%% ```
%%% #{ <<"device">> => <<"search-index@1.0">>, <<"path">> => <<"index">> }
%%% '''
%%%
%%% The index is kept in the node's `search-index-store': a store, or a list
%%% of stores. A node without the option indexes nothing and finds nothing.
%%%
%%% A message is indexed under each of its signed IDs. A write without one,
%%% such as a nested message that the cache stores on its own, is not a
%%% result: its words are found through the signed message that links to it.
%%%
%%% The words of a message are those of its text values, however deeply they
%%% are nested: links are followed through the node's local stores. Names of
%%% keys, `commitments', private keys, numbers, atoms, values that are not
%%% UTF-8 and values over 64 KiB carry no words. A text is normalized (NFKC),
%%% case folded, and split at everything but letters, digits and marks. A word
%%% is between 2 and 64 bytes. An identifier is not a word: a run of 32 or more
%%% of `a-z', `0-9', `_' and `-', 16 or more of them letters and digits in a
%%% row, as an ID or a hash is. `~match@1.0' finds a message by a value that it
%%% holds. A message is indexed by the first 1,000 distinct words found in it.
%%%
%%% The index is two kinds of key:
%%%
%%% ```
%%% ~search-index@1.0/word/<word>/<size><id> => <<>>
%%% ~search-index@1.0/size/<id>              => <size>
%%% '''
%%%
%%% `<size>' is the number of distinct words the message is indexed by, as
%%% four digits. The keys of a message are one store write, and writing them
%%% again changes nothing. The keys of a word sort by size and then by ID,
%%% which is the order of results: a message of fewer words comes first, as
%%% the words of a query are more of it.
%%%
%%% `GET /~search-index@1.0/query?q=<words>&limit=<n>&after=<id>' returns the
%%% signed IDs of the messages that hold every word of `q': at most `limit' of
%%% them (20 unless given, and never more than 100), after the message of
%%% `after', which is the last ID of the page before. Each word's keys are
%%% listed one at a time, from the least key the other words have reached, so a
%%% page costs the keys that it steps over rather than the keys of its words.
%%%
%%% A result is an ID and nothing more. The index holds every signed message
%%% that the node writes, whoever signed it, so a caller reads the message and
%%% decides by its committers whether to trust it.
-module(dev_search_index).
-implements(<<"search-index@1.0">>).
-export([info/1, index/3, query/3]).
-include_lib("hb/include/hb.hrl").

%%% The paths of the two kinds of key.
-define(WORD_PREFIX, <<"~search-index@1.0/word/">>).
-define(SIZE_PREFIX, <<"~search-index@1.0/size/">>).
%%% A run of the characters that words and identifiers are made of, and a
%%% run that is an identifier if it is long enough.
-define(RUN, <<"[\\p{L}\\p{N}\\p{M}_-]+">>).
-define(IDENTIFIER, <<"^[a-z0-9_-]*[a-z0-9]{16}[a-z0-9_-]*$">>).
-define(MIN_IDENTIFIER_SIZE, 32).
%%% The bounds of a text, of a word, and of the words of a message.
-define(MAX_TEXT_SIZE, 65536).
-define(MIN_WORD_SIZE, 2).
-define(MAX_WORD_SIZE, 64).
-define(MAX_WORDS, 1000).
-define(SIZE_DIGITS, 4).
%%% The bounds of a page of results.
-define(DEFAULT_LIMIT, 20).
-define(MAX_LIMIT, 100).

%% @doc The keys of the device.
info(_Opts) ->
    #{ exports => [<<"index">>, <<"query">>] }.

%%% Writing the index.

%% @doc Index the message in the request's `body' under each signed ID that the
%% request gives, and return the request as it came, for the hook's next
%% handler. Only the kernel's `cache-write' hook is served: it marks its
%% request in a private key, which a request over HTTP cannot carry.
index(_Base, Req, Opts) ->
    case hb_private:get(<<"hook-caller">>, Req, Opts) of
        <<"kernel">> ->
            index_message(
                hb_maps:get(<<"signed-ids">>, Req, [], Opts),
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

%% @doc Unsigned messages have no IDs to index; a signed message writes its
%% size and a key for each of its words, per ID, in one store write. A node
%% without a store that takes the keys writes nothing.
index_message([], Req, _Opts) ->
    {ok, Req};
index_message(IDs, Req, Opts) ->
    Msg =
        hb_message:convert(
            hb_private:reset(hb_maps:get(<<"body">>, Req, #{}, Opts)),
            <<"structured@1.0">>,
            tabm,
            Opts
        ),
    Words = maps:keys(words(Msg, #{}, hb_store:scope(Opts, local))),
    Size = hb_util:bin(io_lib:format("~*..0B", [?SIZE_DIGITS, length(Words)])),
    Keys =
        maps:from_list(
            [
                {<<?SIZE_PREFIX/binary, ID/binary>>, Size}
            ||
                ID <- IDs
            ] ++
            [
                {
                    <<
                        ?WORD_PREFIX/binary, Word/binary, "/",
                        Size/binary, ID/binary
                    >>,
                    <<>>
                }
            ||
                ID <- IDs,
                Word <- Words
            ]
        ),
    case hb_store:write(store(Opts), Keys, Opts) of
        ok -> {ok, Req};
        {error, not_found} -> {ok, Req};
        Error -> Error
    end.

%% @doc The stores of the index: none unless the node names them.
store(Opts) ->
    hb_opts:get(<<"search-index-store">>, [], Opts).

%%% The words of a message.

%% @doc Add the words of a value to the distinct words found so far, until
%% they are as many as a message is indexed by. The keys of a message are
%% walked in order, so the words that a large message is indexed by are the
%% same each time it is written.
words(_Value, Words, _Opts) when map_size(Words) >= ?MAX_WORDS ->
    Words;
words(Msg, Words, Opts) when is_map(Msg) ->
    maps:fold(
        fun(_Key, Value, Acc) -> words(Value, Acc, Opts) end,
        Words,
        maps:iterator(hb_message:uncommitted(Msg, Opts), ordered)
    );
words(List, Words, Opts) when is_list(List) ->
    lists:foldl(fun(Value, Acc) -> words(Value, Acc, Opts) end, Words, List);
words({link, URI, _LinkOpts}, Words, Opts) ->
    case linked(URI, Opts) of
        {ok, Value} -> words(Value, Words, Opts);
        _ -> Words
    end;
words(Text, Words, _Opts)
        when is_binary(Text), byte_size(Text) =< ?MAX_TEXT_SIZE ->
    lists:foldl(
        fun(Word, Acc) when map_size(Acc) < ?MAX_WORDS -> Acc#{ Word => [] };
           (_Word, Acc) -> Acc
        end,
        Words,
        split(Text)
    );
words(_Value, Words, _Opts) ->
    Words.

%% @doc Read what a link names: a message by its ID, or a value by its hash.
%% A link that the stores given do not hold has no words, and neither does any
%% other URI: reading one runs the device of its scheme.
linked(<<"ao:", ID/binary>>, Opts) when ?IS_ID(ID) ->
    hb_cache:read(ID, Opts);
linked(<<"ni:", _/binary>> = Name, Opts) ->
    hb_cache:read(Name, Opts);
linked(_URI, _Opts) ->
    {error, not_found}.

%% @doc The words of a text, in the order they are found. A text that is not
%% UTF-8 has none.
split(Text) ->
    case unicode:characters_to_nfkc_binary(Text) of
        Normalized when is_binary(Normalized) ->
            [
                Word
            ||
                Run <- runs(string:casefold(Normalized)),
                not identifier(Run),
                Word <- binary:split(Run, [<<"-">>, <<"_">>], [global]),
                byte_size(Word) >= ?MIN_WORD_SIZE,
                byte_size(Word) =< ?MAX_WORD_SIZE
            ];
        _ ->
            []
    end.

%% @doc The runs of a text.
runs(Text) ->
    case re:run(Text, ?RUN, [unicode, global, {capture, first, binary}]) of
        {match, Runs} -> lists:append(Runs);
        nomatch -> []
    end.

%% @doc Whether a run is an identifier.
identifier(Run) ->
    byte_size(Run) >= ?MIN_IDENTIFIER_SIZE andalso
        re:run(Run, ?IDENTIFIER, [{capture, none}]) =:= match.

%%% Reading the index.

%% @doc Return the signed IDs of the messages that hold every word of the
%% request's `q', in the order of their keys: at most `limit' of them, after
%% the message that `after' names.
query(_Base, Req, Opts) ->
    Words = maps:keys(words(hb_maps:get(<<"q">>, Req, <<>>, Opts), #{}, Opts)),
    Limit =
        min(
            hb_util:int(hb_maps:get(<<"limit">>, Req, ?DEFAULT_LIMIT, Opts)),
            ?MAX_LIMIT
        ),
    maybe
        {ok, From} ?= from(hb_maps:find(<<"after">>, Req, Opts), Opts),
        Keys =
            matches(
                [ <<?WORD_PREFIX/binary, Word/binary>> || Word <- Words ],
                From,
                Limit,
                Opts
            ),
        {ok, [ ID || <<_:?SIZE_DIGITS/binary, ID/binary>> <- Keys ]}
    end.

%% @doc The key that a page starts from: the least of all, or the one just
%% past the key of the message that the page comes after.
from(error, _Opts) ->
    {ok, <<>>};
from({ok, ID}, Opts) when ?IS_ID(ID) ->
    maybe
        {ok, Size} ?=
            hb_store:read(
                store(Opts),
                <<?SIZE_PREFIX/binary, ID/binary>>,
                Opts
            ),
        {ok, <<Size/binary, ID/binary, 0>>}
    end;
from({ok, _ID}, _Opts) ->
    {error, not_found}.

%% @doc The keys that every group holds, in order from a key, up to a count.
%% A query without words matches nothing.
matches([], _From, _Limit, _Opts) ->
    [];
matches(_Groups, _From, Limit, _Opts) when Limit =< 0 ->
    [];
matches(Groups, From, Limit, Opts) ->
    case leap(Groups, From, 0, Opts) of
        {ok, Key} ->
            [Key | matches(Groups, <<Key/binary, 0>>, Limit - 1, Opts)];
        _ ->
            []
    end.

%% @doc The least key at or after `From' that every group holds. Each group
%% in turn lists its least key at or after the key the group before it gave;
%% a key that as many groups in a row give as there are groups is in all of
%% them.
leap(Groups, Key, Agreed, _Opts) when Agreed =:= length(Groups) ->
    {ok, Key};
leap([Group | Groups], From, Agreed, Opts) ->
    Req = #{ <<"list">> => Group, <<"from">> => From, <<"limit">> => 1 },
    case hb_store:list(store(Opts), Req, Opts) of
        {ok, [From]} -> leap(Groups ++ [Group], From, Agreed + 1, Opts);
        {ok, [Key]} -> leap(Groups ++ [Group], Key, 1, Opts);
        _ -> {error, not_found}
    end.

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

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
    {ok, IDs} =
        hb_ao:resolve(
            #{ <<"device">> => <<"search-index@1.0">> },
            Req#{ <<"path">> => <<"query">> },
            Opts
        ),
    IDs.

%% @doc A message is found by a word of a value, in any case.
single_word_test() ->
    Opts = test_opts(),
    ID = write(#{ <<"title">> => <<"The Quick brown fox">> }, Opts),
    _ = write(#{ <<"title">> => <<"A lazy dog">> }, Opts),
    ?assertEqual([ID], search(#{ <<"q">> => <<"quick">> }, Opts)),
    ?assertEqual([ID], search(#{ <<"q">> => <<"QUICK">> }, Opts)).

%% @doc A query of several words finds the messages that hold them all,
%% whichever values hold them, on each kind of store.
all_words_test() ->
    all_words(test_opts()).
all_words_lmdb_test() ->
    all_words(test_opts(hb_test_utils:test_store(hb_store_lmdb))).
all_words(Opts) ->
    Both =
        write(
            #{ <<"title">> => <<"apple pie">>, <<"note">> => <<"with cream">> },
            Opts
        ),
    _ = write(#{ <<"title">> => <<"apple tart">> }, Opts),
    _ = write(#{ <<"title">> => <<"cream cheese">> }, Opts),
    ?assertEqual([Both], search(#{ <<"q">> => <<"apple cream">> }, Opts)),
    ?assertEqual([Both], search(#{ <<"q">> => <<"cream pie apple">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"apple cheese">> }, Opts)).

%% @doc A word of a nested message, of a list, or of a long value of a nested
%% message finds the signed message that holds them, on each kind of store.
nested_word_test() ->
    nested_word(test_opts()).
nested_word_lmdb_test() ->
    nested_word(test_opts(hb_test_utils:test_store(hb_store_lmdb))).
nested_word(Opts) ->
    ID =
        write(
            #{
                <<"title">> => <<"outer">>,
                <<"tags">> => [<<"listed">>, <<"twice listed">>],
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

%% @doc Commitments, private keys, numbers, names of keys and identifiers are
%% not words of a message.
skipped_values_test() ->
    Opts = test_opts(),
    ID =
        write(
            #{
                <<"title">> => <<"visible">>,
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
    ?assertEqual([], search(#{ <<"q">> => <<"4242">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"heading">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"abcdefgh">> }, Opts)).

%% @doc A word that no message holds, and a query without words, find nothing.
unknown_word_test() ->
    Opts = test_opts(),
    _ = write(#{ <<"title">> => <<"something here">> }, Opts),
    ?assertEqual([], search(#{ <<"q">> => <<"absent">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"something absent">> }, Opts)),
    ?assertEqual([], search(#{ <<"q">> => <<"? !">> }, Opts)),
    ?assertEqual([], search(#{}, Opts)).

%% @doc Results come in order of the number of distinct words of a message,
%% the fewest first.
ranking_test() ->
    Opts = test_opts(),
    Long = write(#{ <<"title">> => <<"tea with milk and two sugars">> }, Opts),
    Short = write(#{ <<"title">> => <<"tea">> }, Opts),
    Middle = write(#{ <<"title">> => <<"green tea leaves">> }, Opts),
    ?assertEqual(
        [Short, Middle, Long],
        search(#{ <<"q">> => <<"tea">> }, Opts)
    ).

%% @doc A limit cuts a page, and the last ID of a page starts the next, on
%% each kind of store.
paging_test() ->
    paging(test_opts()).
paging_lmdb_test() ->
    paging(test_opts(hb_test_utils:test_store(hb_store_lmdb))).
paging(Opts) ->
    IDs =
        [
            write(
                #{
                    <<"title">> => <<"page turner">>,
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
    ?assertEqual([First, Second], search(Query#{ <<"limit">> => 2 }, Opts)),
    ?assertEqual(
        [Third, Fourth],
        search(Query#{ <<"limit">> => <<"2">>, <<"after">> => Second }, Opts)
    ),
    ?assertEqual([Fifth], search(Query#{ <<"after">> => Fourth }, Opts)),
    ?assertEqual([], search(Query#{ <<"after">> => Fifth }, Opts)).

%% @doc Writing a message again leaves one key for each of its words.
reindex_test() ->
    Opts = #{ <<"search-index-store">> := Store } = test_opts(),
    Signed = hb_message:commit(#{ <<"title">> => <<"written twice">> }, Opts),
    {ok, _} = hb_cache:write(Signed, Opts),
    {ok, _} = hb_cache:write(Signed, Opts),
    ID = hb_message:id(Signed, signed, Opts),
    ?assertEqual([ID], search(#{ <<"q">> => <<"twice">> }, Opts)),
    ?assertEqual(
        {ok, [<<"0002", ID/binary>>]},
        hb_store:list(Store, <<?WORD_PREFIX/binary, "twice">>, Opts)
    ).

%% @doc An unsigned message is not indexed, and neither is any message on a
%% node without a store for the index.
unindexed_test() ->
    Opts = test_opts(),
    {ok, _} = hb_cache:write(#{ <<"title">> => <<"unsigned words">> }, Opts),
    ?assertEqual([], search(#{ <<"q">> => <<"unsigned">> }, Opts)),
    Without = maps:remove(<<"search-index-store">>, Opts),
    _ = write(#{ <<"title">> => <<"unsigned words">> }, Without),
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
                <<"title">> => <<"dangling">>,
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
    Node =
        hb_http_server:start_node(
            Opts#{
                <<"port">> => 0,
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
    ID = write(#{ <<"title">> => <<"official words">> }, Opts),
    Query =
        fun(Words) ->
            {ok, Res} =
                hb_http:get(
                    Node,
                    <<"/~search-index@1.0/query?q=", Words/binary>>,
                    #{}
                ),
            hb_util:message_to_ordered_list(maps:remove(<<"status">>, Res))
        end,
    ?assertEqual([ID], Query(<<"official">>)),
    ?assertEqual([ID], Query(<<"words+official">>)),
    ?assertMatch(
        {error, #{ <<"status">> := 401 }},
        hb_http:post(
            Node,
            #{
                <<"path">> => <<"/~search-index@1.0/index">>,
                <<"body">> => #{ <<"title">> => <<"official planted">> },
                <<"signed-ids">> =>
                    [hb_util:human_id(crypto:strong_rand_bytes(32))],
                <<"priv">> => #{ <<"hook-caller">> => <<"kernel">> }
            },
            #{}
        )
    ),
    ?assertEqual([], Query(<<"planted">>)),
    ?assertEqual([ID], Query(<<"official">>)),
    ?assertEqual(
        {error, not_found},
        hb_store:list(Store, <<?WORD_PREFIX/binary, "planted">>, Opts)
    ).

-endif.
