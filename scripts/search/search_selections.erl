%%% @doc Twelve consecutive pages per selection, interleaved by page.
%%% Round zero warms the reader. Count actual LMDB attempts, including misses.
-module(search_selections).
-export([run/0]).

run() ->
    {ok, _} = application:ensure_all_started(prometheus),
    hb:init(),
    Store = (search_build:store(os:getenv("IMAGE", "legacy")))#{<<"read-only">> => true},
    Tail = search_build:store("selection-tail"),
    Opts = (search_legacy:options())#{
        <<"search-index-store">> => Tail, <<"search-index-segments">> => [Store]
    },
    ok = hb_store:start([Store, Tail]),
    {ok, Input} = file:read_file(search_corpus:path("selections.json")),
    Counters = [{hb_store_lmdb, F, 3} || F <- [read, list]],
    [erlang:trace_pattern(M, true, [call_count]) || M <- Counters],
    lists:foreach(
        fun(I) ->
            io:format("~s", [os:cmd("uptime")]),
            lists:foldl(
                fun(P, Cases) ->
                    lists:filtermap(fun(C) -> page(C, I, P, Opts, Counters) end, Cases)
                end,
                json:decode(Input), lists:seq(1, 12)
            )
        end,
        lists:seq(0, 3)
    ),
    ok = hb_store:stop([Store, Tail]).

page([Label, Query], I, P, Opts, Counters) ->
    [erlang:trace_pattern(M, restart, [call_count]) || M <- Counters],
    {Us, Result} = timer:tc(dev_search_index_query, run, [Query, Opts]),
    Calls = lists:sum([C || M <- Counters, {call_count, C} <- [erlang:trace_info(M, call_count)]]),
    {Status, IDs, Next} = case Result of
        {ok, #{<<"ids">> := Hits, <<"cursor">> := Cursor}} ->
            {200, Hits, {true, [Label, Query#{<<"cursor">> => Cursor}]}};
        {ok, #{<<"ids">> := Hits}} -> {200, Hits, false};
        {error, #{<<"status">> := Code} = Error} ->
            false = maps:is_key(<<"ids">>, Error),
            {Code, [], false}
    end,
    true = Calls =< 16384 andalso (Calls > 0 orelse Status =:= 400),
    io:format("~s~n", [json:encode([I, P, Label, byte_size(maps:get(<<"where">>, Query)),
        Us, Calls, Status, IDs])]),
    Next.
