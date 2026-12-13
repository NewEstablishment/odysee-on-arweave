%%% @doc Run the same control cases as the HTTP comparison while
%%% counting actual LMDB read and list calls inside the local reader.
-module(search_controls).
-export([run/0]).

run() ->
    {ok, _} = application:ensure_all_started(prometheus),
    hb:init(),
    Store = (search_build:store(os:getenv("IMAGE", "legacy")))#{<<"read-only">> => true},
    Tail = search_build:store("controls"),
    Opts = (search_legacy:options())#{
        <<"search-index-store">> => Tail, <<"search-index-segments">> => [Store]
    },
    ok = hb_store:start([Store, Tail]),
    {ok, File} = file:read_file(search_corpus:path("controls.json")),
    Cases = json:decode(File),
    Counters = [{hb_store_lmdb, F, 3} || F <- [read, list]],
    [erlang:trace_pattern(M, true, [call_count]) || M <- Counters],
    [round(I, Cases, Counters, Opts) || I <- lists:seq(0, 3)],
    ok = hb_store:stop([Store, Tail]).

round(I, Cases, Counters, Opts) ->
    io:format("~s", [os:cmd("uptime")]),
    lists:foreach(
        fun([Label, Query]) ->
            [erlang:trace_pattern(M, restart, [call_count]) || M <- Counters],
            {Time, Result} = timer:tc(dev_search_index_query, run, [Query, Opts]),
            Calls = lists:sum([C || M <- Counters,
                {call_count, C} <- [erlang:trace_info(M, call_count)]]),
            Answer = case Result of
                {ok, #{<<"ids">> := IDs}} -> length(IDs);
                {error, #{<<"status">> := Status}} -> Status
            end,
            io:format("~B ~s ~B ~B ~B~n", [I, Label, Time, Calls, Answer])
        end,
        Cases
    ).
