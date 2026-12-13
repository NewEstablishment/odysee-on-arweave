%%% @doc Grouped predicates over frozen windows. Form membership before
%%% scoring, check attributes before reducing to K, and read each group
%%% of winning locators once. All work uses the caller's single budget.
-module(dev_search_index_select).
-export([search/4, duration/2, time/2, phrase/2]).

%% @doc Clip the ordinal range first. An oldest scan reverses windows,
%% posting streams, lanes and bits together, including the two endpoints.
search(Ctx, Count, Roots, P = #{sort := Sort, weights := Weights}) ->
    {Start, Stop} = range(Ctx, Count, P),
    Last = (Stop - 1) div 16384,
    First = Start div 16384,
    Reverse = Sort =:= <<"oldest">>,
    Order = fun(X) -> case Reverse of true -> lists:reverse(X); false -> X end end,
    Streams = maps:map(fun(_, {_, Pages}) -> Order(bounds(Pages, Count)) end, Roots),
    Max = dev_search_index_plan:score(P, [
        {K, Q * (1 + lists:max([0 | [M || {_, M, _} <- Pages]]))}
    ||
        {K, Q} <- Weights, Q > 0, {_, Pages} <- [maps:get(K, Roots)]
    ]),
    Windows = case Start < Stop of true -> Order(lists:seq(First, Last)); false -> [] end,
    Plan = P#{maximum => Max, reverse => Reverse, start => Start, stop => Stop},
    try scan(Windows, Streams, Ctx, Plan, gb_sets:empty())
    catch throw:{complete, Hits} -> Hits end.

%% @doc A zero time is missing on an imported row. An explicit range
%% requires a date. A cursor can also narrow a forward date scan.
range(Ctx, Count, P) ->
    Lower = fun(T) -> dev_search_index_rank:lower_bound(Ctx, {T, <<>>}, 0, Count) end,
    Start = case maps:find(<<"until">>, P) of
        {ok, Hi} -> Lower(-Hi);
        error -> 0
    end,
    Stop = case maps:get(timed, P) of
        true -> Lower(1 - max(1, maps:get(<<"since">>, P, 0)));
        false -> Count
    end,
    case P of
        #{sort := <<"newest">>, cut := {_, T, ID}} when Start < Stop ->
            {dev_search_index_rank:lower_bound(Ctx, {T, ID}, Start, Stop), Stop};
        #{sort := <<"oldest">>, cut := {_, T, _}} -> {Start, min(Stop, Lower(T + 1))};
        _ -> {Start, Stop}
    end.

bounds([], _) -> [];
bounds([{W, _, Value}], Count) -> [{W, Count div 16384, Value}];
bounds([{W, _, Value}, {Next, _, _} | _] = Pages, Count) ->
    [{W, Next - 1, Value} | bounds(tl(Pages), Count)].

scan([], _, _, _, Top) -> gb_sets:to_list(Top);
scan([W | Rest], Streams, Ctx, P, Top) ->
    {Next, Data} = maps:fold(
        fun(K, Pages, {A, D}) ->
            {Later, Block} = window(Ctx, K, W, Pages, maps:get(reverse, P)),
            {A#{K => Later}, D#{K => Block}}
        end,
        {#{}, #{}}, Streams
    ),
    Mask = membership(P, Data),
    Start = max(0, maps:get(start, P) - W * 16384),
    Stop = min(16384, maps:get(stop, P) - W * 16384),
    Bits = Mask band ((1 bsl Stop) - (1 bsl Start)),
    After = case Bits of
        0 -> Top;
        _ ->
            Words = [{K, Q, B} || {K, Q} <- maps:get(weights, P), Q > 0,
                {_, B} <- [maps:get(K, Data)], B =/= missing],
            Lanes = case maps:get(reverse, P) of
                true -> lists:seq(255, 0, -1);
                false -> lists:seq(0, 255)
            end,
            lanes(Lanes, <<Bits:16384/little>>, W, Words, Ctx, P, Top)
    end,
    scan(Rest, Next, Ctx, P, After).

%% @doc A leaf can span many sparse windows. Keep it until the scan
%% crosses its boundary, also when walking backwards for oldest first.
window(_, _, _, [], _) -> {[], {0, missing}};
window(Ctx, K, W, [{A, Z, _} | Tail], Rev) when
        Rev andalso W < A; not Rev andalso W > Z ->
    window(Ctx, K, W, Tail, Rev);
window(_, _, W, [{A, Z, _} | _] = Pages, _) when W < A; W > Z ->
    {Pages, {0, missing}};
window(Ctx, K, W, [{A, Z, external} | Tail], Rev) ->
    Key = dev_search_index_block:leaf(dev_search_index_block:term(Ctx, K), A),
    Data = dev_search_index_query:required(Ctx, Key),
    window(Ctx, K, W, [{A, Z, Data} | Tail], Rev);
window(_, _, W, [{_, _, Bin} | _] = Pages, _) ->
    case dev_search_index_rank:seek(Bin, W) of
        <<W:14, M:2, Len:16, B:Len/binary, _/binary>> ->
            {Pages, {mask(B), {Len, 1, B, M}}};
        _ -> {Pages, {0, missing}}
    end.

mask(B) when byte_size(B) =:= 6144 ->
    binary:decode_unsigned(<< <<M:64/little>> || <<M:64, _:128>> <= B >>, little);
mask(B) -> sparse(B, 0).

sparse(<<>>, Mask) -> Mask;
sparse(<<N:14, _:2, Tail/binary>>, Mask) -> sparse(Tail, Mask bor (1 bsl N)).

membership(#{groups := Groups, exclude := Exclude}, Data) ->
    Union = fun(Keys) ->
        lists:foldl(fun(K, A) -> A bor element(1, maps:get(K, Data)) end, 0, Keys)
    end,
    lists:foldl(fun(G, A) -> A band Union(G) end, bnot Union(Exclude), Groups).

lanes([], _, _, _, _, _, Top) -> Top;
lanes([I | Rest], Bits, W, Words, Ctx, P, Top) ->
    <<_:(I * 8)/binary, M:64/little, _/binary>> = Bits,
    Next = case M of
        0 -> Top;
        _ ->
            N = W * 16384 + I * 64,
            dev_search_index_query:charge(element(2, Ctx), 64),
            Numbers = numbers(Ctx, N, P),
            collect(M, I * 64, Words, {N, none}, Numbers, Ctx, P#{base => N}, Top)
    end,
    lanes(Rest, Bits, W, Words, Ctx, P, Next).

numbers(Ctx, N, P = #{sort := Sort}) when
        Sort =:= <<"amount-asc">>; Sort =:= <<"amount-desc">>;
        is_map_key(<<"min-duration">>, P); is_map_key(<<"max-duration">>, P) ->
    dev_search_index_query:required(Ctx, dev_search_index_build:details(N));
numbers(_, _, _) -> none.

%% @doc Visit one lane in traversal order. Check eligibility before
%% displacing a winner, and retain the locator block for the next bit.
collect(0, _, _, _, _, _, _, Top) -> Top;
collect(M, N, Words, {Rows, Block}, Numbers, Ctx, P = #{sort := Sort}, Top) ->
    I = position(M, maps:get(reverse, P)),
    Bit = 1 bsl I,
    {Duration, Amount} = case Numbers of
        none -> {-1, 0};
        _ ->
            <<_:(I * 12)/binary, D:48, A:48, _/binary>> = Numbers,
            {D - 1, A}
    end,
    S = dev_search_index_plan:score(P, [
        {K, IScore * Q}
    ||
        {K, Q, B} <- Words,
        IScore <- [dev_search_index_rank:match(N + I, [B], 0)],
        IScore =/= miss
    ]),
    {Match, Current} = case duration(Duration, P) andalso competitive(S, Top, P) of
        false -> {false, Block};
        true -> dev_search_index_column:phrase(Ctx, maps:get(base, P) + I, P, Block)
    end,
    {Later, Next} = case Match of
        false -> {Rows, Top};
        true ->
            Loaded = locators(Ctx, Rows),
            {T, ID} = dev_search_index_block:row(Loaded, I),
            complete(T, Top, P),
            Key = {dev_search_index_plan:order(Sort, S, -T, Amount), T, ID},
            Eligible = fun() ->
                dev_search_index_versions:visible(dev_search_index_versions:overlay(Ctx), ID)
            end,
            {Loaded, dev_search_index_plan:keep(Key, P, Top, Eligible)}
    end,
    collect(M bxor Bit, N, Words, {Later, Current}, Numbers, Ctx, P, Next).

%% @doc Visit the oldest ordinal first even inside one lane. Splitting
%% the high-bit lookup keeps a nearly full 64-bit mask from rounding up
%% to the next power of two during conversion to floating point.
position(M, false) -> trunc(math:log2(M band (-M)));
position(M, true) when M bsr 32 > 0 -> 32 + trunc(math:log2(M bsr 32));
position(M, true) -> trunc(math:log2(M)).

%% @doc A ranked scan visits tied hits in final order. Once the heap
%% fills, only a better score needs the locator column. Skip a whole
%% lane read when no candidate passes the duration and score tests.
competitive(_, Top, #{sort := <<"newest">>, limit := K}) ->
    gb_sets:size(Top) < K orelse throw({complete, gb_sets:to_list(Top)});
competitive(S, Top, #{sort := <<"relevance">>, limit := K, maximum := Max}) ->
    case gb_sets:size(Top) =:= K of
        false -> true;
        true ->
            {Floor, _, _} = gb_sets:largest(Top),
            -Floor < Max orelse throw({complete, gb_sets:to_list(Top)}),
            S > -Floor
    end;
competitive(_, _, _) -> true.

locators(Ctx, N) when is_integer(N) ->
    dev_search_index_query:required(Ctx, dev_search_index_block:rows(N));
locators(_, Loaded) -> Loaded.

%% @doc Reverse windows can split a group of equal timestamps. Finish
%% that entire tie before claiming the earliest page is complete.
complete(T, Top, #{limit := Limit, sort := Sort}) ->
    case gb_sets:size(Top) =:= Limit of
        false -> ok;
        true ->
            {_, Last, _} = gb_sets:largest(Top),
            case Sort of
                <<"oldest">> when T < Last -> throw({complete, gb_sets:to_list(Top)});
                _ -> ok
            end
    end.

phrase(Text, #{phrase := Seq}) -> binary:match(Text, Seq) =/= nomatch;
phrase(_, _) -> true.

duration(D, P) when is_map_key(<<"min-duration">>, P); is_map_key(<<"max-duration">>, P) ->
    D >= maps:get(<<"min-duration">>, P, 0) andalso D =< maps:get(<<"max-duration">>, P, D);
duration(_, _) -> true.

time(T, P = #{timed := true}) ->
    T > 0 andalso T >= maps:get(<<"since">>, P, 0) andalso T =< maps:get(<<"until">>, P, T);
time(_, _) -> true.
