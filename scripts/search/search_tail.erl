%%% @doc Feed the same projected export, in export order, to each
%%% standalone tail. For the earlier reader load its query and live
%%% modules compiled with +export_all and set PREVIOUS to that directory.
-module(search_tail).
-export([run/0]).

run() ->
    {ok, _} = application:ensure_all_started(prometheus),
    hb:init(),
    {Mode, Name} = case os:getenv("PREVIOUS") of
        false -> {current, "tail-current"};
        Dir ->
            lists:foreach(fun(M) ->
                {module, M} = code:load_abs(filename:join(Dir, atom_to_list(M)))
            end, [dev_search_index_live, dev_search_index_query]),
            {previous, "tail-previous"}
    end,
    Store = (search_build:store(Name))#{<<"capacity">> := 4200000000},
    false = filelib:is_dir(search_corpus:path(Name)),
    ok = hb_store:start(Store),
    lists:foreach(fun(M) -> erlang:trace_pattern(M, true, [call_count]) end, counters()),
    Opts = (search_legacy:options())#{<<"search-index-store">> => Store},
    io:format("~p ~s", [Mode, os:cmd("uptime")]),
    try lists:foldl(fun(F, Acc) ->
        lists:foldl(fun(Row, A) -> insert(Mode, Store, Row, Opts, A) end, Acc, search_legacy:page(F))
    end, {0, 0, []}, search_corpus:files())
    catch throw:complete -> ok end,
    ok = hb_store:stop(Store).

insert(Mode, Store, {T, ID, Msg}, Opts, {N, Hits, Best}) ->
    {Terms, Details} = dev_search_index_text:project(Msg, Opts),
    case Mode of
        previous ->
            Row = dev_search_index_live:row(-T, ID),
            ok = dev_search_index_live:publish(Store, Row, Terms, Opts);
        current -> ok = dev_search_index_live:publish(Store, -T, ID, Terms, Details, Opts)
    end,
    {Count, Top} = case maps:find(<<"wthe">>, Terms) of
        error -> {Hits, Best};
        {ok, Impact} ->
            {Hits + 1, lists:sublist(lists:sort([{-Impact, T, ID} | Best]), 20)}
    end,
    case N + 1 of
        I when I rem 10000 =:= 0 ->
            io:format("rows ~p matches ~p ~s", [I, Count, os:cmd("uptime")]);
        _ -> ok
    end,
    Stage = Count > Hits andalso lists:member(Count, [1000, 10000, 16256, 16257]),
    case Stage orelse N + 1 =:= 75000 of
        true ->
            Expected = [Key || {_, _, Key} <- Top],
            io:format("stage ~p ~p ~p ~s", [N + 1, Count, erlang:phash2(Expected), os:cmd("uptime")]),
            [measure(I, Q, Opts, Expected) || I <- lists:seq(0, 3), Q <- [<<"the">>, <<"music">>]];
        false -> ok
    end,
    N + 1 < 75000 orelse throw(complete),
    {N + 1, Count, Top}.

counters() -> [{hb_store_lmdb, F, 3} || F <- [read, list]].

measure(I, Q, Opts, Expected) ->
    [erlang:trace_pattern(M, restart, [call_count]) || M <- counters()],
    {Us, Result} = timer:tc(dev_search_index_query, run, [#{<<"q">> => Q}, Opts]),
    Calls = [C || M <- counters(), {call_count, C} <- [erlang:trace_info(M, call_count)]],
    Status = case Result of
        {ok, #{<<"ids">> := IDs}} ->
            true = Q =/= <<"the">> orelse IDs =:= Expected,
            200;
        {error, #{<<"status">> := 422}} -> 422
    end,
    io:format("~p ~s ~p ~p ~p~n", [I, Q, Us, Calls, Status]).
