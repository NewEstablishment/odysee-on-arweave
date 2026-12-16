%%% @doc Offline import of the operator's frozen Chainquery export.
%%% The serving hook independently admits verified LBRY commitments.
-module(search_legacy).
-export([run/0, options/0, options/1, page/1]).

options() -> options("config.json").

%% @doc Share the node policy without opening any of its stores.
options(Path) ->
    {ok, B} = file:read_file(Path),
    maps:with([<<"search-index-admit">>, <<"search-index-fields">>,
        <<"search-index-weights">>, <<"search-index-date">>, <<"search-index-numbers">>,
        <<"search-index-fold">>, <<"search-index-flat">>, <<"search-index-filters">>,
        <<"search-index-withdrawals">>], json:decode(B)).

page(File) ->
    {ok, B} = file:read_file(File),
    rows(B).

%% @doc Pages of the full export are gzip-compressed.
rows(<<31, 139, _/binary>> = B) -> rows(zlib:gunzip(B));
rows(B) ->
    [row(D) || D = #{<<"source_system">> := <<"legacy-chainquery">>} <-
        maps:get(<<"results">>, json:decode(B))].

row(#{<<"immutable_id">> := ID, <<"legacy_outpoint">> := ID} = D) ->
    match = re:run(ID, <<"^[0-9a-f]{64}:[0-9]+$">>, [{capture, none}]),
    Msg = search_corpus:message(D),
    T = dev_search_index_text:time(maps:get(<<"release-time">>, Msg, 0)),
    {-T, ID, Msg#{
        <<"media">> => maps:get(<<"media-type">>, Msg, <<>>),
        <<"amount">> => maps:get(<<"effective-amount">>, Msg, 0),
        <<"tag">> => maps:get(<<"tags">>, Msg, [])
    }}.

%% @doc Sort the raw records once. The unregistered private build data
%% is discarded before opening the image in any serving node.
run() ->
    {ok, _} = application:ensure_all_started(prometheus),
    hb:init(),
    Name = os:getenv("IMAGE", "legacy"),
    false = filelib:is_dir(search_corpus:path(Name)),
    Store = (search_build:store(Name))#{<<"capacity">> := 6000000000},
    Files = search_corpus:files(),
    Raw = lists:sort(lists:append([pack(F) || F <- Files])),
    Keys = ets:new(rows, [set, protected, {read_concurrency, true}]),
    N = load(Raw, Keys, 0),
    Config = options(),
    Source = fun(Offset, Count) ->
        [analyze(ets:lookup_element(Keys, I, 2), Config) ||
            I <- lists:seq(Offset + 1, Offset + Count)]
    end,
    io:format("~p rows ~s", [N, os:cmd("uptime")]),
    ok = hb_store:start(Store),
    Stats = dev_search_index_build:build(
        Store, search_corpus:path(Name ++ "-runs"), N, Source, 6, Config
    ),
    ets:delete(Keys),
    ok = hb_store:stop(Store),
    io:format("~p ~s", [Stats, os:cmd("uptime")]).

pack(F) -> [{T, binary:copy(ID), term_to_binary(D)} || {T, ID, D} <- page(F)].

load([], _, N) -> N;
load([Row | Rest], Tab, N) ->
    true = ets:insert(Tab, {N + 1, Row}),
    load(Rest, Tab, N + 1).

analyze({T, ID, B}, Config) ->
    {Terms, Details} = dev_search_index_text:project(binary_to_term(B, [safe]), Config),
    {T, ID, Terms, Details}.
