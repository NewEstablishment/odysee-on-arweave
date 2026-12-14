%%% @doc Brute-force reference for the two-million-row quoted pair sample.
%%% Read the input to inversion, never the index. Compare adjacent words
%%% within each value and rank with the original two word frequencies.
-module(search_pairs).
-export([run/0, boundary/0]).

run() ->
    {ok, JSON} = file:read_file(search_corpus:path("pairs.json")),
    Queries = json:decode(JSON),
    Pairs = maps:from_list([{list_to_tuple(binary:split(Q, <<" ">>)), Q} || Q <- Queries]),
    Words = maps:from_keys(lists:append([tuple_to_list(K) || K <- maps:keys(Pairs)]), true),
    {N, Source} = search_generate:source(2000000),
    Workers = erlang:system_info(schedulers_online),
    Parent = self(),
    Jobs = [
        spawn_monitor(fun() ->
            Starts = lists:seq(I * 1024, N - 1, 1024 * Workers),
            Result = lists:foldl(fun(Start, State) ->
                Rows = Source(Start, min(1024, N - Start)),
                lists:foldl(fun(R, A) -> row(R, Words, Pairs, A) end, State, Rows)
            end, {#{}, #{}}, Starts),
            Parent ! {self(), Result}
        end)
    ||
        I <- lists:seq(0, Workers - 1)
    ],
    {DF, Hits} = lists:foldl(fun join/2, {#{}, #{}}, Jobs),
    io:format("word counts ~p~n", [lists:sort([{V, W} || {W, V} <- maps:to_list(DF)])]),
    Weight = maps:map(fun(_, F) -> max(1, round(256 * math:log((N + 1) / (F + 0.5)))) end, DF),
    Results = maps:from_list([
        {Q, order(maps:get(Q, Hits, []), maps:get(A, Weight), maps:get(B, Weight))}
    ||
        {{A, B}, Q} <- maps:to_list(Pairs)
    ]),
    file:write_file(search_corpus:path("pair-results.json"), json:encode(Results)).

join({Pid, Ref}, {Counts, Hits}) ->
    receive
        {Pid, {DF, Found}} ->
            erlang:demonitor(Ref, [flush]),
            {maps:merge_with(fun(_, A, B) -> A + B end, Counts, DF),
                maps:merge_with(fun(_, A, B) -> B ++ A end, Hits, Found)};
        {'DOWN', Ref, process, Pid, Why} -> error(Why)
    end.

row({Time, ID, Terms, {_, Text}}, Words, Pairs, {Counts, Hits}) ->
    Selected = maps:from_list([{W, I} || {<<$w, W/binary>>, I} <- Terms, is_map_key(W, Words)]),
    DF = maps:fold(fun(W, _, M) -> M#{W => maps:get(W, M, 0) + 1} end, Counts, Selected),
    Found = lists:foldl(fun(Value, Set) ->
        adjacent(binary:split(Value, <<0>>, [global, trim_all]), Pairs, Set)
    end, #{}, binary:split(Text, <<1>>, [global])),
    Next = maps:fold(fun({A, B}, Q, M) ->
        case Selected of
            #{A := X, B := Y} -> M#{Q => [{Time, ID, X, Y} | maps:get(Q, M, [])]};
            _ -> M
        end
    end, Hits, Found),
    {DF, Next}.

adjacent([A, B | Rest], Pairs, Set) ->
    Key = {A, B},
    Next = case Pairs of
        #{Key := Query} -> Set#{Key => Query};
        _ -> Set
    end,
    adjacent([B | Rest], Pairs, Next);
adjacent(_, _, Set) -> Set.

order(Rows, U, V) ->
    #{
        count => length(Rows),
        newest => first([{0, T, ID} || {T, ID, _, _} <- Rows]),
        oldest => first([{0, -T, ID} || {T, ID, _, _} <- Rows]),
        relevance => first([
            {-(U * (1 + X) + V * (1 + Y)), T, ID} || {T, ID, X, Y} <- Rows
        ])
    }.

first(Rows) ->
    % Keep complete short lists for cursor walks and the first 100 otherwise.
    Limit = case length(Rows) =< 512 of true -> 512; false -> 100 end,
    [[ID, -Loss] || {Loss, _, ID} <- lists:sublist(lists:sort(Rows), Limit)].

%% @doc Both phrases are absent. Put their words together in reverse
%% order once per 32 rows, in 512 and 511 rows per full window.
boundary() ->
    {ok, _} = application:ensure_all_started(prometheus),
    hb:init(),
    Store = search_build:store("pair-boundary"),
    Opts = #{<<"search-index-fields">> => [<<"prose">>], <<"search-index-segments">> => [Store]},
    [Both, One, Other] = [
        dev_search_index_text:project(#{<<"prose">> => Text}, Opts)
    ||
        Text <- [<<"sea blue ash oak">>, <<"sea blue">>, <<"field">>]
    ],
    N = 2000000,
    Row = fun(I) ->
        {Terms, Extra} = case I rem 16384 of
            0 -> One;
            _ when I rem 32 =:= 0 -> Both;
            _ -> Other
        end,
        {I - N, hb_util:bin(I), Terms, Extra}
    end,
    Source = fun(Start, Count) -> [Row(I) || I <- lists:seq(Start, Start + Count - 1)] end,
    ok = hb_store:start(Store),
    dev_search_index_build:build(Store, search_corpus:path("pair-runs"), N, Source, 6, Opts),
    Counters = [{hb_store_lmdb, F, 3} || F <- [read, list]],
    [erlang:trace_pattern(M, true, [call_count]) || M <- Counters],
    [
        probe(Q, Sort, Opts, Counters)
    ||
        _ <- lists:seq(1, 3),
        Sort <- [<<"newest">>, <<"relevance">>, <<"oldest">>],
        Q <- [<<"blue sea">>, <<"oak ash">>]
    ],
    ok = hb_store:stop(Store).

probe(Q, Sort, Opts, Counters) ->
    Req = #{<<"q">> => Q, <<"mode">> => <<"phrase">>, <<"sort">> => Sort, <<"limit">> => 20},
    [erlang:trace_pattern(M, restart, [call_count]) || M <- Counters],
    Status = case dev_search_index_query:run(Req, Opts) of
        {ok, #{<<"ids">> := []} = Page} ->
            false = maps:is_key(<<"cursor">>, Page),
            200;
        {error, #{<<"status">> := 422, <<"body">> := <<"query-budget-exceeded">>} = Page} ->
            false = maps:is_key(<<"ids">>, Page),
            false = maps:is_key(<<"cursor">>, Page),
            422
    end,
    Calls = lists:sum([C || M <- Counters, {call_count, C} <- [erlang:trace_info(M, call_count)]]),
    io:format("boundary|~s|~s|~p|~p~n", [Q, Sort, Status, Calls]),
    true = Calls > 0 andalso Calls =< 16384.
