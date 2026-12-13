%%% @doc Measure vocabulary growth over a deterministic shuffle. Keep the
%%% full empirical vectors for bootstrapping, marking singleton terms so
%%% only the tail receives new spellings beyond the observed population.
-module(search_sample).
-export([run/0, load/1, pairs/1, real/1, real/2, read/1]).

run() ->
    Rows = load(all),
    N = length(Rows),
    Mixed = [R || {_, R} <- lists:sort([{erlang:phash2(ID), R}
        || R = {_, ID, _} <- Rows])],
    DFs = ets:new(frequencies, [set]),
    Counts = #{ $w => 0, $g => 0, $c => 0 },
    Curve = profile(Mixed, DFs, 0, Counts, 0, []),
    Head = ets:foldl(
        fun({<<$w, _/binary>> = K, DF}, Acc) when DF > N div 100 ->
                [{DF, K} | Acc];
           (_, Acc) -> Acc
        end,
        [], DFs
    ),
    io:format("head ~p~n", [lists:sublist(lists:reverse(lists:sort(Head)), 50)]),
    io:format("df ~p~n", [[ets:lookup(DFs, K) || K <-
        [<<"wlegacy">>, <<"wstream">>, <<"wlbry">>, <<"wunlisted">>,
         <<"wbeam">>, <<"wmeadow">>, <<"wphotosynthesis">>, <<"wquokka">>]]]),
    Singles = ets:foldl(
        fun({<<F, _/binary>>, 1}, A) when is_map_key(F, A) ->
                A#{ F := maps:get(F, A) + 1 };
            (_, A) -> A
        end,
        Counts, DFs
    ),
    [{N, Final}, {_, _}, {M, Earlier} | _] = Curve,
    Fit = maps:map(
        fun(F, V) ->
            Beta = math:log(V / maps:get(F, Earlier)) / math:log(N / M),
            {V, maps:get(F, Singles), Beta}
        end,
        Final
    ),
    io:format("growth from ~p to ~p ~p~n", [M, N, Fit]),
    Times = lists:sort([T || {T, _, _} <- Rows]),
    Tagged = [{tag(B, DFs), D} || {_, _, {B, D}} <- Mixed],
    ok = file:write_file(search_corpus:path("population"),
        term_to_binary({Fit, Times, Tagged})),
    disjoint(Head, Mixed).

%% @doc Count marginal occurrences and distinct terms at prefix cuts.
profile([], _, _, _, _, Curve) -> Curve;
profile([{_, _, {V, _}} | Rest], Tab, I, Counts, P, Curve) ->
    {Next, Total} = update(V, Tab, Counts, P),
    N = I + 1,
    case N rem 100000 =:= 0 orelse N =:= 20000 orelse Rest =:= [] of
        true ->
            io:format("~p docs ~p postings ~p~n", [N, Total, Next]),
            profile(Rest, Tab, N, Next, Total, [{N, Next} | Curve]);
        false -> profile(Rest, Tab, N, Next, Total, Curve)
    end.

update(<<>>, _, A, P) -> {A, P};
update(<<Len:16, _, K:Len/binary, Rest/binary>>, Tab, A, P) ->
    <<F, _/binary>> = K,
    Count = ets:update_counter(Tab, K, 1, {K, 0}),
    case Count =:= 1 andalso is_map_key(F, A) of
        true -> update(Rest, Tab, A#{ F := maps:get(F, A) + 1 }, P + 1);
        false -> update(Rest, Tab, A, P + 1)
    end.

tag(Bin, Tab) ->
    <<
        <<Len:16, (flag(K, Tab)):1, I:7, K/binary>>
    ||
        <<Len:16, I, K:Len/binary>> <= Bin
    >>.

flag(<<F, _/binary>> = K, Tab) when F =:= $w; F =:= $c; F =:= $g ->
    case ets:lookup_element(Tab, K, 2) of 1 -> 1; _ -> 0 end;
flag(_, _) -> 0.

%% @doc Search the head for naturally disjoint words independently of
%% the engine. Each mask is the union of all the words seen with its term.
disjoint(Head, Rows) ->
    Bits = maps:from_list([{K, 1 bsl I} || {I, {_, K}} <- lists:enumerate(Head)]),
    Seen = lists:foldl(
        fun({_, _, {B, _}}, Acc) ->
            Words = [K || <<Len:16, _, K:Len/binary>> <= B, is_map_key(K, Bits)],
            Mask = lists:foldl(fun(K, A) -> A bor maps:get(K, Bits) end, 0, Words),
            lists:foldl(
                fun(K, A) -> A#{ K => maps:get(K, A, 0) bor Mask } end,
                Acc, Words
            )
        end,
        #{}, Rows
    ),
    Pairs = [{min(A, B), X, Y} || {A, X} <- Head, {B, Y} <- Head, X < Y,
        maps:get(X, Seen) band maps:get(Y, Bits) =:= 0],
    io:format("disjoint ~p~n", [lists:sublist(lists:reverse(lists:sort(Pairs)), 10)]).

load(Count) -> load(Count, fun search_corpus:read/1).

load(all, Reader) ->
    lists:append([Reader(F) || F <- search_corpus:files()]);
load(N, Reader) ->
    first(search_corpus:files(), N, Reader).

first([F | Files], N, Reader) ->
    Rows = Reader(F),
    case length(Rows) >= N of
        true -> lists:sublist(Rows, N);
        false -> Rows ++ first(Files, N - length(Rows), Reader)
    end.

pairs(B) -> [{K, I} || <<Len:16, I, K:Len/binary>> <= B].

real(Which) -> real(Which, vectors).

real(Which, Input) ->
    Reader = case Input of
        raw -> fun search_corpus:raw/1;
        vectors -> fun search_corpus:read/1
    end,
    Rows = lists:sort(load(Which, Reader)),
    T = ets:new(real, [set, {read_concurrency, true}]),
    lists:foreach(fun({I, R}) -> ets:insert(T, {I, R}) end, lists:enumerate(0, Rows)),
    Policy = search_legacy:options(),
    {length(Rows), fun(Offset, Count) ->
        [
            case ets:lookup_element(T, I, 2) of
                {Time, ID, Msg} when is_map(Msg) ->
                    {Terms, Details} = dev_search_index_text:project(Msg, Policy),
                    {Time, ID, Terms, Details};
                Row -> read(Row)
            end
        ||
            I <- lists:seq(Offset, Offset + Count - 1)
        ]
    end}.

read({T, ID, {B, Details}}) -> {T, ID, pairs(B), Details}.
