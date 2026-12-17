%%% @doc One offline build, with a fresh LMDB environment on every run.
-module(search_build).
-export([run/0, store/1]).

store(Name) ->
    #{
        <<"store-module">> => hb_store_lmdb,
        <<"name">> => hb_util:bin(search_corpus:path(Name)),
        <<"capacity">> => list_to_integer(os:getenv("CAPACITY", "55000000000"))
    }.

run() ->
    {ok, _} = application:ensure_all_started(prometheus),
    hb:init(),
    Name = os:getenv("RUN_NAME"),
    Store = store(Name),
    Workers = list_to_integer(os:getenv("WORKERS", "6")),
    Sampler = spawn_link(fun sample/0),
    Start = erlang:monotonic_time(millisecond),
    {N, Source} = search_full:source(),
    Ready = erlang:monotonic_time(millisecond),
    io:format("~s ~p vectors loaded in ~p ms ~s", [
        Name, N, Ready - Start, os:cmd("uptime")
    ]),
    ok = hb_store:start(Store),
    Stats = dev_search_index_build:build(
        Store, search_corpus:path(Name ++ "-runs"), N, Source, Workers
    ),
    ok = hb_store:stop(Store),
    Done = erlang:monotonic_time(millisecond),
    Sampler ! stop,
    Size = filelib:file_size(search_corpus:path(Name ++ "/data.mdb")),
    io:format("prefix|~s|~p|~p|~p~n", [Name, maps:get(prefixes, Stats),
        maps:get(prefix_bytes, Stats), maps:get(prefix_ms, Stats)]),
    io:format("built|~s|~p|~p|~p|~p|~p|~p|~s", [
        Name, N, maps:get(terms, Stats), maps:get(postings, Stats),
        Size, Done - Ready, Done - Start, os:cmd("uptime")
    ]).

%% @doc The BEAM allocator total excludes LMDB's file mapping.
sample() ->
    receive stop -> ok
    after 30000 ->
        io:format("sample|~p|~s", [erlang:memory(total), os:cmd("uptime")]),
        sample()
    end.
