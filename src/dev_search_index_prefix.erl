%%% @doc Reduce a sorted word dictionary to the most frequent longer
%%% completions of each broad prefix. The stack holds only the branches
%%% on the path to the last word, independent of vocabulary size.
-module(dev_search_index_prefix).
-export([build/1, expand/3]).

-define(LIMIT, 128).
-define(TOP, 8).
-define(WORDS, dev_search_index_block:path(<<"s2/words">>)).

%% @doc Complete and flush this pass before publishing the generation.
build(Store) ->
    Start = erlang:monotonic_time(millisecond),
    {Count, Bytes} = page(Store, <<>>, [{<<>>, 0, []}], {0, 0}),
    ok = hb_store:flush(Store, #{}),
    #{prefixes => Count, prefix_bytes => Bytes,
        prefix_ms => erlang:monotonic_time(millisecond) - Start}.

page(Store, From, Stack, Stats) ->
    Req = #{<<"list">> => ?WORDS, <<"from">> => From, <<"limit">> => 4096},
    case hb_store:list(Store, Req, #{}) of
        {ok, [_ | _] = Keys} ->
            {Next, Batch} = lists:foldl(
                fun(K, Acc) -> push(Store, binary:decode_hex(K), Acc) end,
                {Stack, #{}}, Keys
            ),
            After = <<(lists:last(Keys))/binary, 0>>,
            page(Store, After, Next, write(Store, Batch, Stats));
        End when End =:= {ok, []}; End =:= {error, not_found} ->
            {[_], Batch} = close(0, Stack, #{}),
            write(Store, Batch, Stats)
    end.

push(Store, W, {[{Last, _, _} | _] = Stack, Batch}) ->
    {ok, <<_:8, DF:32, _/binary>>} = hb_store:read(Store, dev_search_index_build:word(W), #{}),
    Shared = binary:longest_common_prefix([Last, W]),
    {Parents, Next} = close(Shared, Stack, Batch),
    {[{W, 1, [{-DF, W}]} | Parents], Next}.

%% @doc The next word closes every branch deeper than Shared. Insert a
%% new parent at Shared when the common prefix ends between two branches.
%% Keep one spare winner in case the literal occupies a place.
close(Shared, [{P, N, Top}, {Base, Count, Best} | Rest], Batch) when byte_size(P) > Shared ->
    Depth = max(byte_size(Base), Shared),
    Next = emit(P, Depth, N, Top, Batch),
    case Depth =:= Shared andalso Depth > byte_size(Base) of
        true -> {[{binary:part(P, 0, Depth), N, Top}, {Base, Count, Best} | Rest], Next};
        false ->
            Winners = lists:sublist(lists:merge(Top, Best), ?TOP + 1),
            close(Shared, [{Base, Count + N, Winners} | Rest], Next)
    end;
close(_, Stack, Batch) -> {Stack, Batch}.

%% @doc Every byte prefix on a compressed edge covers the same subtree.
%% The literal can only occur at the longest prefix on that edge.
emit(_, _, N, _, Batch) when N =< ?LIMIT -> Batch;
emit(P, Depth, _, Top, Batch) ->
    lists:foldl(
        fun(L, A) ->
            Stem = binary:part(P, 0, L),
            Longer = lists:sublist([W || {_, W} <- Top, W =/= Stem], ?TOP),
            A#{key(Stem) => << <<(byte_size(W)), W/binary>> || W <- Longer >>}
        end,
        Batch, lists:seq(max(1, Depth) + 1, byte_size(P))
    ).

key(Stem) ->
    dev_search_index_block:path(<<"s4/top/", (binary:encode_hex(Stem))/binary>>).

write(_, Batch, Stats) when map_size(Batch) =:= 0 -> Stats;
write(Store, Batch, {Count, Bytes}) ->
    ok = hb_store:write(Store, Batch, #{}),
    Size = maps:fold(fun(K, V, N) -> N + byte_size(K) + byte_size(V) end, Bytes, Batch),
    {Count + map_size(Batch), Size}.

%% @doc Select independently per dictionary, then search the union in
%% every store. A literal sorts first even when its frequency is low.
expand(Stem, Static, Live) ->
    Words = [select(C, Stem, frozen) || C <- Static] ++ [select(C, Stem, live) || C <- Live],
    lists:usort([<<$w, W/binary>> || W <- lists:append(Words)]).

select(Ctx, Stem, Kind) ->
    From = binary:encode_hex(Stem),
    Size = byte_size(From),
    Keys = dev_search_index_query:list(Ctx, ?WORDS, From, ?LIMIT + 1),
    Words = [binary:decode_hex(K) || K = <<Part:Size/binary, _/binary>> <- Keys, Part =:= From],
    case length(Words) > ?LIMIT of
        false -> Words;
        true ->
            Literal = [Stem || hd(Words) =:= Stem],
            Literal ++ longer(Kind, Ctx, Stem, Words)
    end.

longer(live, _, Stem, Words) -> lists:sublist(Words -- [Stem], ?TOP);
longer(frozen, Ctx, Stem, _) ->
    Bin = dev_search_index_query:required(Ctx, key(Stem)),
    Longer = [W || <<N, W:N/binary>> <= Bin],
    length(Longer) =:= ?TOP orelse throw('unavailable'),
    Longer.
