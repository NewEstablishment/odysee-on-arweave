%%% @doc Offline measurement input. Each page is an unmodified GET result
%%% from the local documents endpoint. Never store the raw pages in git.
-module(search_corpus).
-export([fetch/0, prepare/0, read/1, message/1, path/1, files/0, raw/1, pack/1]).

path(Name) -> filename:join(os:getenv("SEARCH_BENCH"), Name).

%% @doc Offline test corpus snapshot only. The serving node never calls fetch.
%% Local anonymous GETs only. Stop if the source changes mid-snapshot.
fetch() ->
    {ok, _} = application:ensure_all_started(inets),
    ok = file:make_dir(path("real")),
    Before = get_local("indexes"),
    fetch("odysee_claims", 0),
    fetch("hyperbeam_messages", 0),
    Before = get_local("indexes"),
    ok.

fetch(Index, Offset) ->
    Name = io_lib:format("~s-~6..0B.json", [Index, Offset]),
    URL = "indexes/" ++ Index ++ "/documents?offset=" ++
        integer_to_list(Offset) ++ "&limit=1000",
    Body = get_local(URL),
    #{ <<"total">> := Total, <<"results">> := Rows, <<"offset">> := Offset } =
        json:decode(Body),
    true = length(Rows) =:= min(1000, Total - Offset),
    ok = file:write_file(path("real/" ++ lists:flatten(Name)), Body, [exclusive]),
    case Offset + length(Rows) of
        Total -> ok;
        Next -> fetch(Index, Next)
    end.

get_local(Path) ->
    URL = "http://127.0.0.1:7700/" ++ Path,
    {ok, {{_, 200, _}, _, Body}} = httpc:request(
        get, {URL, []}, [{autoredirect, false}], [{body_format, binary}]
    ),
    Body.

files() ->
    filelib:wildcard(path("real/odysee_claims-*.json")) ++
        filelib:wildcard(path("real/hyperbeam_messages-*.json")).

%% @doc Time actual Unicode analysis and retain the input to the inverter
%% separately, so generated documents can resample whole field vectors.
prepare() ->
    ok = file:make_dir(path("vectors")),
    T = erlang:monotonic_time(millisecond),
    prepare(files(), 0, T).

prepare([], _, _) -> ok;
prepare(Files, N, T) ->
    {Pages, Rest} = lists:split(min(length(Files), 8), Files),
    Pids = [spawn_monitor(fun() -> page(F) end) || F <- Pages],
    lists:foreach(
        fun({Pid, Ref}) ->
            receive
                {'DOWN', Ref, process, Pid, normal} -> ok;
                {'DOWN', Ref, process, Pid, Why} -> error(Why)
            end
        end,
        Pids
    ),
    io:format("~p pages in ~p ms ~s", [
        N + length(Pages), erlang:monotonic_time(millisecond) - T,
        os:cmd("uptime")
    ]),
    prepare(Rest, N + length(Pages), T).

page(F) ->
    Policy = search_legacy:options(),
    Rows = [
        begin
            {Terms, Details} = dev_search_index_text:project(Msg, Policy),
            pack({T, ID, maps:to_list(Terms), Details})
        end
    ||
        {T, ID, Msg} <- search_legacy:page(F)
    ],
    ok = file:write_file(output(F), term_to_binary(Rows)).

read(F) ->
    {ok, Data} = file:read_file(output(F)),
    binary_to_term(Data, [safe]).

output(F) -> filename:join(path("vectors"), filename:basename(F) ++ ".etf").

%% @doc Map importer field names at the importer boundary.
message(D) ->
    maps:fold(
        fun
            (_, null, M) -> M;
            (<<"id">>, _, M) -> M;
            (K, V, M) ->
                Field = name(K),
                case M of
                    #{Field := V} -> M;
                    #{Field := _} -> error({'conflicting-field', Field});
                    _ -> M#{Field => V}
                end
        end,
        #{}, D
    ).

name(<<"channel_claim_id">>) -> <<"channel">>;
name(<<"claim_type">>) -> <<"type">>;
name(Key) -> binary:replace(Key, <<"_">>, <<"-">>, [global]).

raw(F) -> search_legacy:page(F).

%% @doc Keep impacts, numbers and the complete sequence in the population.
pack({Time, ID, Pairs, Details}) ->
    {Time, ID, {<< <<(byte_size(K)):16, I, K/binary>> || {K, I} <- Pairs >>, Details}}.

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

%% @doc Crossing the small-map boundary cannot change which alias wins.
alias_test() ->
    Aliases = #{<<"release-time">> => 10, <<"release_time">> => 20},
    Extra = maps:from_list([{hb_util:bin(I), I} || I <- lists:seq(1, 40)]),
    ?assertError({'conflicting-field', <<"release-time">>}, message(Aliases)),
    ?assertError({'conflicting-field', <<"release-time">>}, message(maps:merge(Aliases, Extra))),
    ?assertEqual(#{<<"type">> => <<"post">>},
        message(#{<<"type">> => <<"post">>, <<"claim_type">> => <<"post">>})).

-endif.
