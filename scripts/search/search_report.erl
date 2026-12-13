%%% @doc Compare first and continuation pages against the independent
%%% scan before reporting timing percentiles. Input is one reference log
%%% and one or more benchmark logs from the same population.
-module(search_report).
-export([run/0]).

run() ->
    [Reference | Logs] = init:get_plain_arguments(),
    Expected = maps:from_list([
        {{Case, Page}, {N, Hash}}
    ||
        [<<"reference">>, Case, Page, N, Hash] <- rows(Reference)
    ]),
    Samples = [
        sample(Fields, Expected)
    ||
        File <- Logs,
        [<<"query">> | Fields] <- rows(File)
    ],
    io:format("~p verified pages~n", [length(Samples)]),
    Groups = lists:foldl(
        fun(skip, A) -> A;
           ({K, Us, Calls}, A) -> A#{ K => [{Us, Calls} | maps:get(K, A, [])] }
        end,
        #{}, Samples
    ),
    true = map_size(Groups) * 2 =:= map_size(Expected) andalso map_size(Groups) > 0,
    io:format("case n p50-us p95-us p99-us max-us min-calls max-calls~n"),
    [report(K, Values) || {K, Values} <- lists:sort(maps:to_list(Groups))],
    ok.

rows(File) ->
    {ok, Contents} = file:read_file(File),
    [binary:split(L, <<"|">>, [global]) || L <- binary:split(Contents, <<"\n">>, [global])].

sample([Name, Round, K, Us, Calls, N, Hash], Expected) ->
    Page = case Round of <<"-1">> -> <<"2">>; _ -> <<"1">> end,
    case maps:get({K, Page}, Expected) of
        {N, Hash} -> ok;
        _ -> error({'incorrect-result', Name, K, Round})
    end,
    case binary_to_integer(Round) > 0 of
        true -> {K, binary_to_integer(Us), binary_to_integer(Calls)};
        false -> skip
    end.

report(K, Values) ->
    {Times, Calls} = lists:unzip(lists:sort(Values)),
    N = length(Times),
    P = fun(Percent) -> lists:nth((N * Percent + 99) div 100, Times) end,
    io:format("~s ~p ~p ~p ~p ~p ~p ~p~n", [
        K, N, P(50), P(95), P(99), lists:last(Times), lists:min(Calls), lists:max(Calls)
    ]).
