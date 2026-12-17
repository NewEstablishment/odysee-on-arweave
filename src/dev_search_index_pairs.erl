%%% @doc Skip unrelated co-occurrences of two frequent words before
%%% opening position groups. Each window is independent. A sparse word
%%% falls back to the ordinary position check.
-module(dev_search_index_pairs).
-export([index/5, open/3, narrow/4]).

-define(MIN, 512).

%% @doc The same local frequency is available at read time in the length
%% of each word block. No training pass or separate vocabulary is needed.
index(Rows, Index, Path, Emit, Acc) ->
    Frequent = maps:fold(
        fun
            (<<$w, W/binary>>, L, Set) when length(L) >= ?MIN -> Set#{W => true};
            (_, _, Set) -> Set
        end,
        #{}, Index
    ),
    case map_size(Frequent) of
        0 -> {0, Acc};
        _ ->
            {Count, Pairs, Runs} = rows(Rows, Frequent, 0, #{}, 0, 0, Path, #{}),
            {Count, finish(Pairs, Runs, Path, Emit, Acc)}
    end.

%% @doc Flush only between rows. Each distinct pair gets exactly one
%% ordinal even if it occurs on both sides of a field boundary.
rows([], _, _, Index, _, Count, _, Runs) -> {Count, Index, Runs};
rows([{_, _, _, {_, Text}} | Rest], Frequent, N, Index, Size, Count, Path, Runs) ->
    Keys = pairs(dev_search_index_column:tokens(Text), Frequent, #{}),
    Next = maps:fold(fun(K, _, Acc) ->
        Acc#{K => [N bsl 2 | maps:get(K, Acc, [])]}
    end, Index, Keys),
    Added = map_size(Keys),
    case Size + Added >= 524288 orelse Added > 4096 of
        true ->
            More = spill(Next, Path, Runs),
            rows(Rest, Frequent, N + 1, #{}, 0, Count + Added, Path, More);
        false ->
            rows(Rest, Frequent, N + 1, Next, Size + Added, Count + Added, Path, Runs)
    end.

%% @doc A pair always goes to the same scratch partition. Retain the
%% full key and byte count. A failed or short write aborts the build.
spill(Index, Path, Runs) ->
    Parts = maps:fold(fun(K, L, Acc) ->
        I = erlang:phash2(K, 32),
        Data = << <<E:16>> || E <- L >>,
        Bin = <<(byte_size(K)):16, K/binary, (length(L)):16, Data/binary>>,
        Acc#{I => [Bin | maps:get(I, Acc, [])]}
    end, #{}, Index),
    maps:fold(fun(I, Data, Acc) ->
        File = Path ++ integer_to_list(I),
        Size = maps:get(File, Acc, 0) + iolist_size(Data),
        Size =< 8 * 1024 * 1024 orelse error('partition-too-large'),
        ok = file:write_file(File, Data, [append, raw, binary]),
        Acc#{File => Size}
    end, Runs, Parts).

%% @doc Assemble one partition at a time in reverse ordinal order,
%% exactly as for a window small enough to invert in memory.
finish(Pairs, Runs, _, Emit, Acc) when map_size(Runs) =:= 0 ->
    maps:fold(Emit, Acc, Pairs);
finish(Pairs, Runs, Path, Emit, Acc) ->
    maps:fold(fun(File, Size, Groups) ->
        {ok, Bin} = file:read_file(File),
        Size = byte_size(Bin),
        Next = maps:fold(Emit, Groups, merge(Bin, #{})),
        ok = file:delete(File),
        Next
    end, Acc, spill(Pairs, Path, Runs)).

merge(<<>>, Index) -> Index;
merge(<<Len:16, K:Len/binary, N:16, Data:(N * 2)/binary, Rest/binary>>, Index) ->
    L = [E || <<E:16>> <= Data],
    merge(Rest, Index#{K => L ++ maps:get(K, Index, [])}).

pairs([A, B | Rest], Set, Keys) when is_map_key(A, Set), is_map_key(B, Set) ->
    pairs([B | Rest], Set, Keys#{key(A, B) => true});
pairs([_ | Rest], Set, Keys) -> pairs(Rest, Set, Keys);
pairs([], _, Keys) -> Keys.

key(A, B) -> <<$p, A/binary, 0, B/binary>>.

%% @doc Consult the segment counts before spending an extra root read.
%% The pair never contributes a score or changes the query's cursor.
open(#{phrase := Seq} = P, Roots, Read) ->
    case dev_search_index_column:tokens(Seq) of
        [A, B] ->
            Left = <<$w, A/binary>>,
            Right = <<$w, B/binary>>,
            case Roots of
                #{Left := {L, _}, Right := {R, _}} when L >= ?MIN, R >= ?MIN ->
                    K = key(A, B),
                    {P#{pair => {Left, Right, K}}, Roots#{K => Read(K)}};
                _ -> {P, Roots}
            end;
        _ -> {P, Roots}
    end;
open(P, Roots, _) -> {P, Roots}.

%% @doc Sparse blocks use two bytes per posting. A dense block has
%% 6,144 bytes and at least 2,048 postings. Only covered windows can
%% treat a missing pair posting as evidence of absence. Return a second
%% mask for rows where the posting itself proves adjacency.
narrow(#{pair := {Left, Right, K}}, Blocks, Masks, Hits) ->
    case Blocks of
        #{Left := {L, _, _, _}, Right := {R, _, _, _}} when L >= 2 * ?MIN, R >= 2 * ?MIN ->
            Exact = maps:get(K, Masks),
            {Hits band Exact, Exact};
        _ -> {Hits, 0}
    end;
narrow(_, _, _, Hits) -> {Hits, 0}.
