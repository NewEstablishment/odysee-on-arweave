%%% @doc One offline build, with a fresh LMDB environment on every run.
-module(search_build).
-export([run/0, store/1]).

store(Name) ->
    #{
        <<"store-module">> => hb_store_lmdb,
        <<"name">> => hb_util:bin(search_corpus:path(Name)),
        <<"capacity">> => 55000000000
    }.

run() ->
    {ok, _} = application:ensure_all_started(prometheus),
    hb:init(),
    Name = os:getenv("RUN_NAME"),
    Store = store(Name),
    Workers = list_to_integer(os:getenv("WORKERS", "6")),
    Mode = os:getenv("CORPUS"),
    Start = erlang:monotonic_time(millisecond),
    {N, Source} = case Mode of
        "real" -> search_sample:real(100000);
        "all" -> search_sample:real(all);
        _ ->
            Input = case os:getenv("ANALYZE") of "1" -> raw; _ -> vectors end,
            search_generate:source(list_to_integer(Mode), Input)
    end,
    Ready = erlang:monotonic_time(millisecond),
    io:format("~s ~p loaded in ~p ms ~s", [Name, N, Ready - Start, os:cmd("uptime")]),
    ok = hb_store:start(Store),
    Stats = dev_search_index_build:build(
        Store, search_corpus:path(Name ++ "-runs"), N, Source, Workers
    ),
    ok = hb_store:stop(Store),
    Done = erlang:monotonic_time(millisecond),
    Size = filelib:file_size(search_corpus:path(Name ++ "/data.mdb")),
    io:format("built|~s|~p|~p|~p|~p|~p|~p|~s", [
        Name, N, maps:get(terms, Stats), maps:get(postings, Stats),
        Size, Done - Ready, Done - Start, os:cmd("uptime")
    ]).
