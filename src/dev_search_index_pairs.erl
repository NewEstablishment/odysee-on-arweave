%%% @doc Skip unrelated co-occurrences of two frequent words before
%%% opening position groups. Each window is independent. A sparse word
%%% or an overflow row falls back to the ordinary position check.
-module(dev_search_index_pairs).
-export([index/3, open/3, narrow/4]).

-define(MIN, 512).
-define(OVERFLOW, <<$p>>).

%% @doc The same local frequency is available at read time in the length
%% of each word block. No training pass or separate vocabulary is needed.
index(Rows, Index, Count) ->
    Frequent = maps:fold(
        fun
            (<<$w, W/binary>>, L, Set) when length(L) >= ?MIN -> Set#{W => true};
            (_, _, Set) -> Set
        end,
        #{}, Index
    ),
    case map_size(Frequent) of
        0 -> {Index, Count};
        _ -> rows(Rows, Frequent, 0, Index, Count)
    end.

rows([], _, _, Index, Count) -> {Index, Count};
rows([{_, _, _, {_, Text}} | Rest], Frequent, N, Index, Count) ->
    Tokens = dev_search_index_column:tokens(Text),
    Keys = pairs(Tokens, Frequent, #{}),
    Next = maps:fold(fun(K, _, Acc) ->
        Acc#{K => [N bsl 2 | maps:get(K, Acc, [])]}
    end, Index, Keys),
    rows(Rest, Frequent, N + 1, Next, Count + map_size(Keys)).

%% @doc Keep each ordinal once per ordered pair. The separator between
%% values cannot be a word. Overflow rows must be candidates for all pairs.
pairs(_, _, Keys) when map_size(Keys) > 128 -> #{?OVERFLOW => true};
pairs([A, B | Rest], Set, Keys) when is_map_key(A, Set), is_map_key(B, Set) ->
    pairs([B | Rest], Set, Keys#{key(A, B) => true});
pairs([_ | Rest], Set, Keys) -> pairs(Rest, Set, Keys);
pairs([], _, Keys) -> Keys.

key(A, B) -> <<$p, A/binary, 0, B/binary>>.

%% @doc Consult the segment counts before spending two extra root reads.
%% The pair never contributes a score or changes the query's cursor.
open(#{phrase := Seq} = P, Roots, Read) ->
    case dev_search_index_column:tokens(Seq) of
        [A, B] ->
            Left = <<$w, A/binary>>,
            Right = <<$w, B/binary>>,
            case Roots of
                #{Left := {L, _}, Right := {R, _}} when L >= ?MIN, R >= ?MIN ->
                    K = key(A, B),
                    {P#{pair => {Left, Right, K}}, Roots#{K => Read(K), ?OVERFLOW => Read(?OVERFLOW)}};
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
            {Hits band (Exact bor maps:get(?OVERFLOW, Masks)), Exact};
        _ -> {Hits, 0}
    end;
narrow(_, _, _, Hits) -> {Hits, 0}.
