%%% @doc Grouped predicates over frozen windows. Form membership before
%%% scoring, check attributes before reducing to K, and read each group
%%% of winning locators once. All work uses the caller's single budget.
-module(dev_search_index_select).
-export([search/4, time/2, phrase/2]).

%% @doc Clip the ordinal range before opening any posting leaves.
search(Ctx, Count, Roots, P = #{weights := Weights}) ->
    {Start, Stop} = range(Ctx, Count, P),
    Streams = maps:map(fun(_, {_, Pages}) -> bounds(Pages, Count) end, Roots),
    Max = dev_search_index_plan:score(P, [
        {K, Q * (1 + lists:max([0 | [M || {_, M, _} <- Pages]]))}
    ||
        {K, Q} <- Weights, Q > 0, {_, Pages} <- [maps:get(K, Roots)]
    ]),
    Plan = P#{screen => screen(P), maximum => Max, start => Start, stop => Stop},
    try traverse(Ctx, Streams, Plan)
    catch
        throw:{complete, Hits} -> Hits;
        throw:{short, Hits} -> {short, Hits}
    end.

%% @doc The first ordinal past the cursor applies only at its score.
%% Lower scores can still win anywhere in the original date range.
traverse(Ctx, Streams, P = #{
        phrase := _, sort := <<"relevance">>, cut := {Neg, T, ID},
        start := A, stop := Z, maximum := Max
    }) when A < Z ->
    First = dev_search_index_rank:lower_bound(Ctx, {T, ID}, A, Z),
    Plan = P#{score_cut => {-Neg, First}, maximum := min(Max, -Neg)},
    case is_map_key(pair, P) andalso -Neg =< Max of
        false -> windows(Ctx, Streams, Plan, false, gb_sets:empty());
        true when map_get(ranges, P) =/= [] ->
            % A numeric predicate opens details for every surviving
            % lane. Carry the earlier winners forward to prune those reads.
            Before = Plan#{stop := First, ceiling => -Neg - 1},
            Hits = windows(Ctx, Streams, Before, false, gb_sets:empty()),
            windows(Ctx, Streams, Plan#{start := First}, false, gb_sets:from_list(Hits));
        true ->
            % Only the suffix can fill the page at the cursor score.
            % Each half visits ties in order. A lower score can win
            % in either half, so keep independent heaps until the merge.
            K = maps:get(limit, P),
            Later = windows(Ctx, Streams, Plan#{start := First}, false, gb_sets:empty()),
            case length(Later) =:= K andalso element(1, lists:last(Later)) =:= Neg of
                true -> Later;
                false ->
                    Before = Plan#{stop := First, ceiling => -Neg - 1},
                    Earlier = windows(Ctx, Streams, Before, false, gb_sets:empty()),
                    lists:sublist(lists:merge(Earlier, Later), K)
            end
    end;
%% A long leading tie (often missing dates) is already in ID
%% order. Seek past the previous ID, then scan that date forwards.
%% Only if the page is still short do we need the newer dates.
traverse(Ctx, Streams, P = #{sort := <<"oldest">>, start := A, stop := Z}) when Z - A > 256 ->
    {T, _} = dev_search_index_rank:locate(Ctx, Z - 1),
    case dev_search_index_rank:locate(Ctx, Z - 256) of
        {T, _} ->
            First = dev_search_index_rank:lower_bound(Ctx, {T, <<>>}, A, Z),
            From = case maps:get(cut, P) of
                {_, T, ID} -> dev_search_index_rank:lower_bound(Ctx, {T, ID}, First, Z);
                _ -> First
            end,
            Hits = windows(Ctx, Streams, P#{start := From}, false, gb_sets:empty()),
            case length(Hits) =:= maps:get(limit, P) of
                true -> Hits;
                false -> windows(Ctx, Streams, P#{stop := First}, true, gb_sets:from_list(Hits))
            end;
        _ -> windows(Ctx, Streams, P, true, gb_sets:empty())
    end;
traverse(Ctx, Streams, P) ->
    windows(Ctx, Streams, P, maps:get(sort, P) =:= <<"oldest">>, gb_sets:empty()).

%% @doc Reverse windows, streams, lanes and bits together. Bounds are
%% always half-open, including the two pieces of a split window.
windows(_, _, #{start := A, stop := Z}, _, Top) when A >= Z -> gb_sets:to_list(Top);
windows(Ctx, Streams, P = #{start := A, stop := Z}, Reverse, Top) ->
    Ws = lists:seq(A div 16384, (Z - 1) div 16384),
    case Reverse of
        false -> scan(Ws, Streams, Ctx, P#{reverse => false}, Top);
        true ->
            Back = maps:map(fun(_, L) -> lists:reverse(L) end, Streams),
            try scan(lists:reverse(Ws), Back, Ctx, P#{reverse => true}, Top)
            catch
                throw:{tie, T} ->
                    Stop = dev_search_index_rank:lower_bound(Ctx, {T + 1, <<>>}, A, Z),
                    traverse(Ctx, Streams, P#{stop := Stop})
            end
    end.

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
    {Next, After} =
        try step(W, Streams, Ctx, P, Top)
        catch throw:'budget-exceeded' -> checkpoint(P, Top) end,
    first_date(Ctx, W, P, Top, After),
    scan(Rest, Next, Ctx, P, After).

%% @doc The first matching date can follow a gap. If it extends back
%% at least 256 more rows, the leading-tie seek can walk it in ID order.
%% No earlier date may be discarded by restarting at this date.
first_date(Ctx, W, #{phrase := _, reverse := true, start := A}, Before, After)
        when W * 16384 >= A + 256 ->
    case gb_sets:is_empty(Before) andalso not gb_sets:is_empty(After) of
        true ->
            {_, T, _} = gb_sets:smallest(After),
            case dev_search_index_rank:locate(Ctx, W * 16384 - 256) of
                {T, _} -> throw({tie, T});
                _ -> ok
            end;
        false -> ok
    end;
first_date(_, _, _, _, _) -> ok.

%% @doc Only a date-ordered phrase can resume from the last complete
%% window. Reverse traversal may have seen just the higher IDs of its
%% last date. Drop that entire tie before issuing any continuation.
checkpoint(#{phrase := _, sort := Sort, reverse := Reverse}, Top)
        when Sort =:= <<"newest">>; Sort =:= <<"oldest">> ->
    Hits = gb_sets:to_list(Top),
    Prefix = case Reverse andalso Hits =/= [] of
        true ->
            {_, Last, _} = lists:last(Hits),
            [Hit || Hit = {_, T, _} <- Hits, T > Last];
        false -> Hits
    end,
    case Prefix of
        [] -> throw('budget-exceeded');
        _ -> throw({short, Prefix})
    end;
checkpoint(_, _) -> throw('budget-exceeded').

step(W, Streams, Ctx, P, Top) ->
    Screen = case gb_sets:size(Top) =:= maps:get(limit, P) of
        true -> maps:get(screen, P);
        false -> none
    end,
    {Next, Words, {Mask, Exact}} = candidates(Ctx, W, Streams, P, Top, Screen),
    Start = max(0, maps:get(start, P) - W * 16384),
    Stop = min(16384, maps:get(stop, P) - W * 16384),
    Bits = Mask band ((1 bsl Stop) - (1 bsl Start)),
    After = case Bits of
        0 -> Top;
        _ ->
            Lanes = case maps:get(reverse, P) of
                true -> lists:seq(255, 0, -1);
                false -> lists:seq(0, 255)
            end,
            Proof = case Exact of
                0 -> <<0:16384>>;
                _ -> <<Exact:16384/little>>
            end,
            Masks = {<<Bits:16384/little>>, Proof, maxima(Ctx, W, P)},
            lanes(Lanes, Masks, W, Words, Ctx, P, Top)
    end,
    {Next, After}.

%% @doc Screen a single alternative group or a phrase with mandatory
%% words. An earlier required word may also complete a prefix, so a
%% multi-word prefix must keep all its hits until final scoring.
screen(#{sort := <<"relevance">>, groups := [[<<$w, _/binary>>, _ | _] = Keys | Rest],
        weights := Weights} = P) ->
    case lists:any(fun([<<$w, _/binary>> | _]) -> true; (_) -> false end, Rest) of
        true -> none;
        false ->
            {Q, K} = lists:max([{V, Term} || {Term, V} <- Weights]),
            case is_map_key(completions, P) of
                true -> {Keys, Rest, {prefix, Q}};
                false -> {Keys, Rest, {any, K, Q}}
            end
    end;
screen(#{sort := <<"relevance">>, phrase := _}) -> phrase;
screen(_) -> none.

%% @doc With a full page, ties lose in forward ordinal order. First
%% examine the word streams. Do not open filter leaves for a window
%% with no possible improvement, even if it contains many low hits.
candidates(Ctx, W, Streams, P, Top, {Keys, Rest, Test}) ->
    Floor = floor_score(Top, P),
    Terms = maps:with(Keys, Streams),
    Filters = maps:without(Keys, Streams),
    {Later, Blocks} = read_window(Ctx, W, Terms, false),
    Words = words(P, Blocks),
    Eligible = eligible(Ctx, Test, Floor, Blocks, Words),
    case Eligible of
        0 -> {maps:merge(Later, Filters), Words, {0, 0}};
        _ ->
            {Next, Data} = read_window(Ctx, W, Filters, false),
            {Mask, Exact} = membership(P#{groups := Rest}, Data),
            {maps:merge(Later, Next), Words, {Eligible band Mask, Exact}}
    end;
candidates(Ctx, W, Streams, #{pair := _, sort := <<"relevance">>} = P, Top, Screen) ->
    Floor = case Screen of phrase -> floor_score(Top, P); none -> 0 end,
    Ceiling = maps:get(ceiling, P, maps:get(maximum, P)),
    {Next, Data} = read_window(Ctx, W, Streams, false),
    Words = words(P, Data),
    {Mask, Exact} = membership(P, Data),
    Hits = pair_scores(Words, Mask, Floor, Ceiling),
    {Next, Words, {Hits, Exact}};
candidates(Ctx, W, Streams, P, Top, phrase) ->
    Floor = floor_score(Top, P),
    {Next, Data} = read_window(Ctx, W, Streams, false),
    Words = words(P, Data),
    % Each mandatory word may lose at most Slack points, even if
    % every other word achieves its window maximum on the same row.
    Max = lists:sum([Q * (M + 1) || {_, Q, {_, _, _, M}} <- Words]),
    Slack = Max - Floor - 1,
    case Slack < 0 of
        true -> {Next, Words, {0, 0}};
        false ->
            Threshold = maps:from_list([
                {K, max(0, M - Slack div Q)} || {K, Q, {_, _, _, M}} <- Words
            ]),
            {Next, Words, membership(P, Data, Threshold)}
    end;
candidates(Ctx, W, Streams, P, _, none) ->
    {Next, Data} = read_window(Ctx, W, Streams, maps:get(reverse, P)),
    {Next, words(P, Data), membership(P, Data)}.

%% @doc Intersect the four impact levels of each word before opening
%% a lane. At most sixteen combinations survive the word intersection.
%% A repeated word contributes once. Keep scores in (Floor, Ceiling].
pair_scores(_, 0, _, _) -> 0;
pair_scores([Only], Mask, Floor, Ceiling) ->
    lists:sum([M || {S, M} <- levels(Only, Mask), S > Floor, S =< Ceiling]);
pair_scores([Left, Right], Mask, Floor, Ceiling) ->
    A = levels(Left, Mask),
    B = levels(Right, Mask),
    lists:sum([X band Y || {S, X} <- A, {T, Y} <- B, S + T > Floor, S + T =< Ceiling]).

%% @doc Successive thresholds are nested. Their differences are
%% disjoint, so the sum of any subset is its union.
levels({_, Q, Block}, Mask) ->
    A = Mask band mask(Block, 1),
    B = A band mask(Block, 2),
    C = B band mask(Block, 3),
    [{Q, Mask bxor A}, {2 * Q, A bxor B}, {3 * Q, B bxor C}, {4 * Q, C}].

floor_score(Top, P) ->
    {Cut, _, _} = gb_sets:largest(Top),
    -Cut < maps:get(maximum, P) orelse throw({complete, gb_sets:to_list(Top)}),
    -Cut.

read_window(Ctx, W, Streams, Reverse) ->
    maps:fold(
        fun(K, Pages, {A, D}) ->
            {Later, Block} = window(Ctx, K, W, Pages, Reverse),
            {A#{K => Later}, D#{K => Block}}
        end,
        {#{}, #{}}, Streams
    ).

words(P, Data) ->
    [{K, Q, B} || {K, Q} <- maps:get(weights, P), Q > 0,
        B <- [maps:get(K, Data)], B =/= missing].

%% @doc All completions have the same weight and only the strongest
%% one scores. For a sum, a word is necessary if every other word at
%% its maximum still loses. Charge a sparse probe before scoring it.
eligible(_, {prefix, Q}, Floor, Blocks, _) ->
    union(Blocks, Floor div Q);
eligible(Ctx, {any, Key, Q}, Floor, Blocks, Words) ->
    Rest = [{Len, V, Bin, Max} || {K, V, {Len, _, Bin, Max}} <- Words, K =/= Key],
    Bound = lists:sum([V * (1 + Max) || {_, V, _, Max} <- Rest]),
    case maps:get(Key, Blocks) of
        _ when Floor < Bound -> union(Blocks, 0);
        missing -> 0;
        {_, _, _, M} when Floor >= Bound + Q * (M + 1) -> 0;
        {Len, _, Bin, _} when Len < 4096 ->
            dev_search_index_query:charge(element(2, Ctx), Len div 2),
            competitive_words(Bin, Rest, Q, Floor, 0);
        _ -> union(Blocks, 0)
    end.

competitive_words(<<>>, _, _, _, Mask) -> Mask;
competitive_words(<<N:14, I:2, Bin/binary>>, Rest, Q, Floor, Mask) ->
    Score = Q * (1 + I) + lists:sum([
        S || B <- Rest, S <- [dev_search_index_rank:match(N, [B], 0)], S =/= miss
    ]),
    Next = case Score > Floor of true -> Mask bor (1 bsl N); false -> Mask end,
    competitive_words(Bin, Rest, Q, Floor, Next).

%% @doc A leaf can span many sparse windows. Keep it until the scan
%% crosses its boundary, also when walking backwards for oldest first.
window(_, _, _, [], _) -> {[], missing};
window(Ctx, K, W, [{A, Z, _} | Tail], Rev) when
        Rev andalso W < A; not Rev andalso W > Z ->
    window(Ctx, K, W, Tail, Rev);
window(_, _, W, [{A, Z, _} | _] = Pages, _) when W < A; W > Z ->
    {Pages, missing};
window(Ctx, K, W, [{A, Z, external} | Tail], Rev) ->
    Key = dev_search_index_block:leaf(dev_search_index_block:term(Ctx, K), A),
    Data = dev_search_index_query:required(Ctx, Key),
    window(Ctx, K, W, [{A, Z, Data} | Tail], Rev);
window(_, _, W, [{_, _, Bin} | _] = Pages, _) ->
    case dev_search_index_rank:seek(Bin, W) of
        <<W:14, M:2, Len:16, B:Len/binary, _/binary>> ->
            {Pages, {Len, 1, B, M}};
        _ -> {Pages, missing}
    end.

union(Blocks, Min) ->
    maps:fold(fun(_, Block, A) -> A bor mask(Block, Min) end, 0, Blocks).

mask(missing, _) -> 0;
mask({_, _, _, Max}, Min) when Max < Min -> 0;
mask({6144, _, B, _}, Min) ->
    binary:decode_unsigned(<<
        <<(at_least(M, Low, High, Min)):64/little>>
    || <<M:64, Low:64, High:64>> <= B >>, little);
mask({_, _, B, _}, Min) -> sparse(B, Min, 0, 0, <<>>).

at_least(M, _, _, 0) -> M;
at_least(_, L, H, 1) -> L bor H;
at_least(_, _, H, 2) -> H;
at_least(_, L, H, 3) -> L band H.

%% @doc Accumulate sparse bits in a small integer. Appending each
%% completed lane once avoids copying a window-sized integer per hit.
sparse(<<>>, _, _, Bits, Out) ->
    binary:decode_unsigned(<<Out/binary, Bits:64/little>>, little);
sparse(<<_:14, I:2, B/binary>>, Min, Base, Bits, Out) when I < Min ->
    sparse(B, Min, Base, Bits, Out);
sparse(<<N:14, _:2, B/binary>>, Min, Base, Bits, Out) when N < Base + 64 ->
    sparse(B, Min, Base, Bits bor (1 bsl (N - Base)), Out);
sparse(<<N:14, _:2, B/binary>>, Min, Base, Bits, Out) ->
    Next = N band (bnot 63),
    sparse(B, Min, Next, 1 bsl (N - Next),
        <<Out/binary, Bits:64/little, 0:(Next - Base - 64)>>).

membership(P, Data) -> membership(P, Data, #{}).

membership(#{groups := Groups, exclude := Exclude} = P, Data, Threshold) ->
    Masks = maps:map(fun(K, Block) -> mask(Block, maps:get(K, Threshold, 0)) end, Data),
    Union = fun(Keys) ->
        lists:foldl(fun(K, A) -> A bor maps:get(K, Masks) end, 0, Keys)
    end,
    Hits = lists:foldl(fun(G, A) -> A band Union(G) end, bnot Union(Exclude), Groups),
    dev_search_index_pairs:narrow(P, Data, Masks, Hits).

lanes([], _, _, _, _, _, Top) -> Top;
lanes([I | Rest], Masks = {Bits, Exact, Bounds}, W, Words, Ctx, P, Top) ->
    <<_:(I * 8)/binary, Lane:64/little, _/binary>> = Bits,
    M = competitive_mask(Lane, I, Bounds, Top, maps:get(limit, P)),
    Next = case M of
        0 -> Top;
        _ ->
            <<_:(I * 8)/binary, Proven:64/little, _/binary>> = Exact,
            N = W * 16384 + I * 64,
            dev_search_index_query:charge(element(2, Ctx), 64),
            Numbers = numbers(Ctx, N, P),
            Plan = P#{base => N, proven => Proven},
            collect(M, I * 64, Words, {N, none}, Numbers, Ctx, Plan, Top)
    end,
    lanes(Rest, Masks, W, Words, Ctx, P, Next).

%% @doc Only descending numeric order can use the stored maxima.
%% In forward ordinal order every later tie loses on date or ID.
maxima(Ctx, W, #{sort := {I, -1}, ranges := Ranges}) ->
    Limit = lists:min([infinity | [Hi || {J, _, Hi} <- Ranges, J =:= I]]),
    {Limit, dev_search_index_query:required(Ctx, dev_search_index_build:maxima(W, I))};
maxima(_, _, _) -> none.

competitive_mask(0, _, _, _, _) -> 0;
competitive_mask(M, _, none, _, _) -> M;
competitive_mask(M, I, {Limit, Bounds}, Top, K) ->
    case gb_sets:size(Top) =:= K of
        false -> M;
        true ->
            {Neg, _, _} = gb_sets:largest(Top),
            <<_:(20 * I)/binary, Max:48, Mid:48, High:64, _/binary>> = Bounds,
            if
                Max =< -Neg; Limit =< -Neg -> 0;
                Mid =< -Neg -> M band High;
                true -> M
            end
    end.

numbers(Ctx, N, #{sort := Sort, ranges := Ranges, columns := Fields})
        when is_tuple(Sort); Ranges =/= [] ->
    {6 * length(Fields), dev_search_index_query:required(Ctx, dev_search_index_build:details(N))};
numbers(_, _, _) -> none.

values(none, _) -> [];
values({Size, Bin}, I) ->
    <<_:(I * Size)/binary, Row:Size/binary, _/binary>> = Bin,
    [V - 1 || <<V:48>> <= Row].

%% @doc Visit one lane in traversal order. Check eligibility before
%% displacing a winner, and retain the locator block for the next bit.
collect(0, _, _, _, _, _, _, Top) -> Top;
collect(M, N, Words, {Rows, Block}, Numbers, Ctx, P = #{sort := Sort, proven := Proven}, Top) ->
    I = position(M, maps:get(reverse, P)),
    Bit = 1 bsl I,
    Values = values(Numbers, I),
    S = dev_search_index_plan:score(P, [
        {K, IScore * Q}
    ||
        {K, Q, B} <- Words,
        IScore <- [dev_search_index_rank:match(N + I, [B], 0)],
        IScore =/= miss
    ]),
    Ordinal = maps:get(base, P) + I,
    Check = after_cursor(S, Ordinal, P) andalso
        dev_search_index_plan:ranges(Values, P) andalso competitive(S, Values, Top, P),
    {Match, Current} = case Check of
        false -> {false, Block};
        true when Proven band Bit =/= 0 -> {true, Block};
        true -> dev_search_index_column:phrase(Ctx, Ordinal, P, Block)
    end,
    {Later, Next} = case Match of
        false -> {Rows, Top};
        true ->
            Loaded = locators(Ctx, Rows),
            {T, ID} = dev_search_index_block:row(Loaded, I),
            complete(T, Top, P),
            Key = {dev_search_index_plan:order(Sort, S, -T, Values), T, ID},
            Eligible = fun() ->
                dev_search_index_versions:visible(dev_search_index_versions:overlay(Ctx), ID)
            end,
            {Loaded, dev_search_index_plan:keep(Key, P, Top, Eligible)}
    end,
    collect(M bxor Bit, N, Words, {Later, Current}, Numbers, Ctx, P, Next).

%% @doc Apply the score and tie-break before reading positions or IDs.
after_cursor(S, N, #{score_cut := {Score, First}}) ->
    S < Score orelse (S =:= Score andalso N >= First);
after_cursor(_, _, _) -> true.

%% @doc Visit the oldest ordinal first even inside one lane. Splitting
%% the high-bit lookup keeps a nearly full 64-bit mask from rounding up
%% to the next power of two during conversion to floating point.
position(M, false) -> trunc(math:log2(M band (-M)));
position(M, true) when M bsr 32 > 0 -> 32 + trunc(math:log2(M bsr 32));
position(M, true) -> trunc(math:log2(M)).

%% @doc A ranked scan visits tied hits in final order. Once the heap
%% fills, only a better score needs the locator column. Skip a whole
%% lane read when no candidate passes the range and score tests.
competitive(_, _, Top, #{sort := Sort, limit := K, reverse := false})
        when Sort =:= <<"newest">>; Sort =:= <<"oldest">> ->
    gb_sets:size(Top) < K orelse throw({complete, gb_sets:to_list(Top)});
competitive(S, _, Top, #{sort := <<"relevance">>, limit := K} = P) ->
    case gb_sets:size(Top) =:= K of
        false -> true;
        true -> S > floor_score(Top, P)
    end;
competitive(_, _, _, #{sort := <<"oldest">>}) -> true;
competitive(_, Values, Top, #{sort := Sort, limit := K}) ->
    gb_sets:size(Top) < K orelse
        dev_search_index_plan:order(Sort, 0, 0, Values) < element(1, gb_sets:largest(Top)).

locators(Ctx, N) when is_integer(N) ->
    dev_search_index_query:required(Ctx, dev_search_index_block:rows(N));
locators(_, Loaded) -> Loaded.

%% @doc Reverse windows can split a group of equal dates. Finish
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

time(T, P = #{timed := true}) ->
    T > 0 andalso T >= maps:get(<<"since">>, P, 0) andalso T =< maps:get(<<"until">>, P, T);
time(_, _) -> true.
