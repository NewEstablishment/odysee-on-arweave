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
    Samples = lists:append([verify(rows(File), Expected) || File <- Logs]),
    Groups = lists:foldl(
        fun({K, Us, Calls}, A) -> A#{ K => [{Us, Calls} | maps:get(K, A, [])] }
        end,
        #{}, Samples
    ),
    true = map_size(Groups) * 2 =:= map_size(Expected) andalso map_size(Groups) > 0,
    io:format("~p verified samples~n", [length(Samples)]),
    io:format("case n p50-us p95-us p99-us max-us min-calls max-calls~n"),
    [report(K, Values) || {K, Values} <- lists:sort(maps:to_list(Groups))],
    ok.

rows(File) ->
    {ok, Contents} = file:read_file(File),
    [binary:split(L, <<"|">>, [global]) || L <- binary:split(Contents, <<"\n">>, [global])].

%% @doc Require a timed first page per image and case. A full first
%% page always has a continuation, even when the next page is empty.
verify(Rows, Expected) ->
    Samples = [sample(F, Expected) || [<<"query">> | F] <- Rows],
    Names = lists:usort([Name || {Name, _, _, _, _} <- Samples]),
    true = Names =/= [],
    Seen = maps:from_keys([{Name, Case, R} || {Name, Case, R, _, _} <- Samples], true),
    Missing = [
        {Name, Case, Page}
    ||
        Name <- Names,
        {{Case, Page}, {N, _}} <- maps:to_list(Expected),
        Page =:= <<"1">> orelse N =/= <<"0">> orelse
            element(1, maps:get({Case, <<"1">>}, Expected)) =:= <<"20">>,
        not is_map_key({Name, Case, Page}, Seen)
    ],
    Missing =:= [] orelse error({'missing-pages', Missing}),
    [{K, Us, Calls} || {_, K, <<"1">>, Us, Calls} <- Samples].

sample([Name, Round, K, Us, Calls, N, Hash], Expected) ->
    R = binary_to_integer(Round),
    Page = case R of -1 -> <<"2">>; _ when R >= 0 -> <<"1">> end,
    case maps:get({K, Page}, Expected) of
        {N, Hash} -> ok;
        _ -> error({'incorrect-result', Name, K, Round})
    end,
    Kind = case R of 0 -> warmup; _ -> Page end,
    {Name, K, Kind, binary_to_integer(Us), binary_to_integer(Calls)}.

report(K, Values) ->
    {Times, Calls} = lists:unzip(lists:sort(Values)),
    N = length(Times),
    P = fun(Percent) -> lists:nth((N * Percent + 99) div 100, Times) end,
    io:format("~s ~p ~p ~p ~p ~p ~p ~p~n", [
        K, N, P(50), P(95), P(99), lists:last(Times), lists:min(Calls), lists:max(Calls)
    ]).

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

continuation_test() ->
    Want = #{{<<"term">>, <<"1">>} => {<<"20">>, <<"first">>},
        {<<"term">>, <<"2">>} => {<<"0">>, <<"end">>}},
    First = [<<"query">>, <<"a">>, <<"1">>, <<"term">>, <<"3">>, <<"4">>, <<"20">>, <<"first">>],
    Next = [<<"query">>, <<"a">>, <<"-1">>, <<"term">>, <<"2">>, <<"4">>, <<"0">>, <<"end">>],
    ?assertError({'missing-pages', _}, verify([First, First], Want)),
    ?assertError({'missing-pages', _}, verify([First, Next, [<<"query">>, <<"b">> | lists:nthtail(2, First)]], Want)),
    ?assertEqual([{<<"term">>, 3, 4}], verify([First, Next], Want)).

-endif.
