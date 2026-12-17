%%% @doc Exact top K over one immutable segment. The posting streams and
%%% the tie-break have the same order. Once K documents are known, a
%%% later window must strictly improve the weakest retained score.
-module(dev_search_index_rank).
-export([search/5, lower_bound/4, locate/2, seek/2, match/3]).

-record(top, {left, hits, floor = -1, ceiling, cut, budget, ctx, overlay}).

%% @doc Each stream has a weight, root key and a directory ordered by
%% window number. The last page ends at the segment boundary.
search(Ctx, Count, Streams, Limit, Cursor) ->
    {Score, Start} = cut(Ctx, Count, Cursor),
    Max = lists:sum([
        Weight * (1 + lists:max([M || {_, M, _} <- Pages]))
    ||
        {Weight, _, Pages} <- Streams
    ]),
    Top = #top{
        left = Limit, hits = gb_sets:empty(), ceiling = Max,
        cut = {Score, Start}, budget = element(2, Ctx),
        ctx = Ctx, overlay = dev_search_index_versions:overlay(Ctx)
    },
    First = case Max of 0 -> Start div 16384; _ -> 0 end,
    Hits = scan(First, (Count + 16383) div 16384, Streams, Top, Ctx),
    [
        begin
            {T, ID} = locate(Ctx, -Neg),
            {-S, T, ID}
        end
    ||
        {S, Neg} <- gb_sets:to_list(Hits)
    ].

%% @doc The first ordinal past the last hit's tie-break, found once per
%% segment. A lower score is eligible at any ordinal.
cut(_, _, none) -> {infinity, 0};
cut(Ctx, Count, {Neg, Time, ID}) ->
    {-Neg, lower_bound(Ctx, {Time, ID}, 0, Count)}.

lower_bound(_, _, Lo, Lo) -> Lo;
lower_bound(Ctx, Key, Lo, Hi) ->
    Mid = (Lo + Hi) div 2,
    case locate(Ctx, Mid) =< Key of
        true -> lower_bound(Ctx, Key, Mid + 1, Hi);
        false -> lower_bound(Ctx, Key, Lo, Mid)
    end.

locate(Ctx, N) ->
    Key = dev_search_index_block:rows(N),
    dev_search_index_block:row(dev_search_index_query:required(Ctx, Key), N rem 64).

%% @doc Skip whole pages while any term is absent or the sum of upper
%% bounds cannot win. Load leaves only in overlapping competitive ranges.
scan(W, End, _, #top{ hits = Hits, floor = Floor, ceiling = Max }, _)
        when W >= End; Floor >= Max -> Hits;
scan(W, End, Streams, Top, Ctx) ->
    Current = [advance(W, S) || S <- Streams],
    {From, To, Max} = bounds(Current, W, End, 0),
    if
        From > W -> scan(From, End, Current, Top, Ctx);
        Max =< Top#top.floor -> scan(To, End, Current, Top, Ctx);
        true ->
            {Next, Data, Skip} = windows(Current, W, End, Ctx, [], [], W),
            case Skip of
                W ->
                    After = score(lists:sort(Data), W * 16384, Max, Top),
                    scan(W + 1, End, Next, After, Ctx);
                _ -> scan(Skip, End, Next, Top, Ctx)
            end
    end.

advance(W, {Q, Key, [_, {Start, _, _} | _] = Pages}) when Start =< W ->
    advance(W, {Q, Key, tl(Pages)});
advance(_, Stream) -> Stream.

bounds([], From, To, Sum) -> {From, To, Sum};
bounds([{Q, _, [{W, M, _} | Rest]} | Tail], From, To, Sum) ->
    End = case Rest of [] -> To; [{N, _, _} | _] -> min(To, N) end,
    bounds(Tail, max(W, From), End, Sum + Q * (M + 1)).

%% @doc Retain just the unread suffix of the current leaf. Encountering
%% a gap in any list advances every stream to the far side of the gap.
windows([], _, _, _, Acc, Data, W) -> {Acc, Data, W};
windows([{Q, Key, [{First, M, external} | Pages]} | Tail], W, End, Ctx, A, D, S) ->
    Path = dev_search_index_block:leaf(Key, First),
    Bin = dev_search_index_query:required(Ctx, Path),
    <<First:14, _/bitstring>> = Bin,
    Stream = {Q, Key, [{First, M, Bin} | Pages]},
    windows([Stream | Tail], W, End, Ctx, A, D, S);
windows([{Q, Key, [{First, M, Bin} | Pages]} | Tail], W, End, Ctx, A, D, S) ->
    Left = seek(Bin, W),
    {Next, Values, Skip} =
        case Left of
            <<>> ->
                Start = case Pages of [] -> End; [{N, _, _} | _] -> N end,
                {Left, D, Start};
            <<W:14, Impact:2, Len:16, Payload:Len/binary, Rest/binary>> ->
                {Rest, [{Len, Q, Payload, Impact} | D], W};
            <<Other:14, _/bitstring>> when Other > W -> {Left, D, Other}
        end,
    New = {Q, Key, [{First, M, Next} | Pages]},
    windows(Tail, W, End, Ctx, [New | A], Values, max(S, Skip)).

seek(<<Index:14, _:2, Len:16, _:Len/binary, Tail/binary>>, W) when Index < W ->
    seek(Tail, W);
seek(Bin, _) -> Bin.

%% @doc Intersect sparse lists in ordinal order. For an all-bitmap
%% intersection skip 64 documents at a time before examining any scores.
score([{6144, _, _, _} | _] = Data, Base, _, Top) ->
    Max = lists:sum([Q * (M + 1) || {_, Q, _, M} <- Data]),
    dense(Data, Base, 0, Max, Top);
score([{Len, Q, Bin, _} | Rest], Base, Max, Top) when Len < 4096 ->
    dev_search_index_query:charge(Top#top.budget, Len div 2),
    sparse(Bin, Q, Rest, Base, Max, Top).

sparse(_, _, _, _, Max, Top) when Top#top.floor >= Max -> Top;
sparse(<<>>, _, _, _, _, Top) -> Top;
sparse(<<N:14, I:2, Tail/binary>>, Q, Others, Base, Max, Top) ->
    case match(N, Others, Q * (I + 1)) of
        miss -> sparse(Tail, Q, Others, Base, Max, Top);
        S -> sparse(Tail, Q, Others, Base, Max, offer(Base + N, S, Top))
    end.

match(_, [], Score) -> Score;
match(N, [{6144, Q, Data, _} | Rest], Score) ->
    Offset = (N bsr 6) * 24,
    <<_:Offset/binary, Mask:64, Low:64, High:64, _/binary>> = Data,
    Bit = 1 bsl (N band 63),
    case Mask band Bit of
        0 -> miss;
        _ -> match(N, Rest, Score + Q * value(Bit, Low, High))
    end;
match(N, [{Len, Q, Data, _} | Rest], Score) ->
    case find(N, Data, 0, Len div 2) of
        miss -> miss;
        I -> match(N, Rest, Score + Q * (I + 1))
    end.

find(_, _, Lo, Lo) -> miss;
find(N, Data, Lo, Hi) ->
    Mid = (Lo + Hi) bsr 1,
    <<_:(Mid * 2)/binary, K:14, I:2, _/binary>> = Data,
    if
        K < N -> find(N, Data, Mid + 1, Hi);
        K > N -> find(N, Data, Lo, Mid);
        true -> I
    end.

%% @doc The mask also excludes impacts that cannot improve on the heap,
%% even if every other term achieves its page maximum.
dense(_, _, Offset, Max, Top) when Offset =:= 6144; Top#top.floor >= Max -> Top;
dense(Data, Base, Offset, Max, Top) ->
    {Mask, Bits} = lane(Data, Offset, -1, [], Max - Top#top.floor - 1),
    Next = case Mask of
        0 -> Top;
        _ ->
            dev_search_index_query:charge(Top#top.budget, 64),
            candidates(Mask, Bits, Base, Max, Top)
    end,
    dense(Data, Base + 64, Offset + 24, Max, Next).

lane([], _, Mask, Bits, _) -> {Mask, Bits};
lane(_, _, 0, _, _) -> {0, []};
lane([{_, Q, Bin, M} | Rest], Offset, Mask, Bits, Slack) ->
    <<_:Offset/binary, Present:64, Low:64, High:64, _/binary>> = Bin,
    Eligible =
        if
            M * Q =< Slack -> Present;
            (M - 1) * Q =< Slack -> Low bor High;
            (M - 2) * Q =< Slack -> High;
            true -> Low band High
        end,
    lane(Rest, Offset, Mask band Eligible, [{Q, Low, High} | Bits], Slack).

candidates(Mask, _, _, Max, Top) when Mask =:= 0; Top#top.floor >= Max -> Top;
candidates(Mask, Bits, Base, Max, Top) ->
    Bit = Mask band (-Mask),
    N = Base + trunc(math:log2(Bit)),
    S = total(Bits, Bit, 0),
    candidates(Mask bxor Bit, Bits, Base, Max, offer(N, S, Top)).

total([], _, Sum) -> Sum;
total([{Q, L, H} | Rest], Bit, Sum) ->
    total(Rest, Bit, Sum + Q * value(Bit, L, H)).

value(Bit, L, H) ->
    1 + min(1, Bit band L) + 2 * min(1, Bit band H).

%% @doc The cut applies before truncation. Equal scores arrive in the
%% required order, so a full heap only accepts strictly greater ones.
offer(N, S, Top = #top{ cut = {Score, Start}, floor = Floor })
        when S > Score; S =:= Score, N < Start; S =< Floor -> Top;
offer(N, S, Top = #top{overlay = none}) -> keep(N, S, Top);
offer(N, S, Top = #top{ctx = Ctx, overlay = Overlay}) ->
    {_, ID} = locate(Ctx, N),
    case dev_search_index_versions:visible(Overlay, ID) of
        true -> keep(N, S, Top);
        false -> Top
    end.

keep(N, S, Top = #top{ hits = Hits, left = Left }) ->
    Keep = case Left of
        0 -> element(2, gb_sets:take_smallest(Hits));
        _ -> Hits
    end,
    New = gb_sets:add({S, -N}, Keep),
    case Left > 1 of
        true -> Top#top{ hits = New, left = Left - 1 };
        false ->
            {Min, _} = gb_sets:smallest(New),
            Top#top{ hits = New, left = 0, floor = Min }
    end.
