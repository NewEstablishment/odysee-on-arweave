%%% @doc Frozen phrase positions and exact locator membership. A phrase
%%% candidate has already matched all its words in the inverted index.
%%% Codes need only distinguish the words of that one document.
-module(dev_search_index_column).
-export([pack/2, tokens/1, phrase/4, directory/3, buckets/1, absent/3]).

%% @doc Bound a phrase read to one group. Length prefixes permit an
%% unusually large value without shifting the following group.
pack(Rows, Offset) -> pack(Rows, Offset, #{}).

pack([], _, Acc) -> Acc;
pack(Rows, N, Acc) ->
    {Rest, Bin} = group(Rows, 16, <<>>),
    pack(Rest, N + 16, Acc#{key(N) => Bin}).

key(N) -> dev_search_index_block:path(<<"s3/x/", (hb_util:bin(N div 16))/binary>>).

group([], _, Bin) -> {[], Bin};
group(Rows, 0, Bin) -> {Rows, Bin};
group([{_, _, Terms, {_, Text}} | Rest], Left, Bin) ->
    Encoded = encode(Text, Terms),
    group(Rest, Left - 1, <<Bin/binary, (byte_size(Encoded)):32, Encoded/binary>>).

%% @doc Include unscored tokens after the vocabulary cap and terms
%% supplied separately by the producer. Code zero separates field values.
encode(Text, Terms) ->
    Words = tokens(Text),
    Keys = case is_map(Terms) of
        true -> maps:keys(Terms);
        false -> [K || {K, _} <- Terms]
    end,
    Set = maps:from_keys([<<1>> | Words] ++ [W || <<$w, W/binary>> <- Keys], true),
    Count = map_size(Set),
    case Count > 2048 of
        true -> <<0, Text/binary>>;
        false ->
            Bits = max(4, 2 + trunc(math:log2(Count))),
            Size = (Count + 3) div 4,
            case dictionary(maps:keys(Set), Bits, Size) of
                literal -> <<0, Text/binary>>;
                Seeds ->
                    Data = << <<(code(W, Bits, Seeds)):Bits>> || W <- Words >>,
                    Pad = (8 - bit_size(Data) rem 8) rem 8,
                    <<Bits, Size:16, Seeds/binary, Data/bitstring, 0:Pad>>
            end
    end.

tokens(Text) -> binary:split(Text, <<0>>, [global, trim_all]).
code(<<1>>, _, _) -> 0;
code(W, Bits, Seeds) ->
    Seed = binary:at(Seeds, erlang:phash2(W, byte_size(Seeds))),
    erlang:phash2({Seed, W}, 1 bsl Bits).

%% @doc Place larger buckets first. Each byte selects a function whose
%% codes are distinct and disjoint from those already taken. The bounded
%% search can always fall back to storing the original text.
dictionary(Words, Bits, Size) ->
    Buckets = lists:foldl(
        fun
            (<<1>>, A) -> A;
            (W, A) ->
                I = erlang:phash2(W, Size),
                A#{I => [W | maps:get(I, A, [])]}
        end,
        #{}, Words
    ),
    Order = lists:sort([{-length(L), I, L} || {I, L} <- maps:to_list(Buckets)]),
    case place(Order, Bits, 1, #{}) of
        literal -> literal;
        Chosen -> << <<(maps:get(I, Chosen, 0))>> || I <- lists:seq(0, Size - 1) >>
    end.

place([], _, _, Chosen) -> Chosen;
place([{_, I, Words} | Rest], Bits, Used, Chosen) ->
    case seed(Words, Bits, Used, 0) of
        literal -> literal;
        {N, Next} -> place(Rest, Bits, Next, Chosen#{I => N})
    end.

seed(_, _, _, 256) -> literal;
seed(Words, Bits, Used, N) ->
    case mark(Words, Bits, Used, N) of
        collision -> seed(Words, Bits, Used, N + 1);
        Next -> {N, Next}
    end.

mark([], _, Used, _) -> Used;
mark([W | Rest], Bits, Used, N) ->
    Flag = 1 bsl erlang:phash2({N, W}, 1 bsl Bits),
    case Used band Flag of
        0 -> mark(Rest, Bits, Used bor Flag, N);
        _ -> collision
    end.

%% @doc Each group of 16 belongs to exactly one locator lane. The
%% monotone scan can discard it as soon as it enters the next group.
phrase(Ctx, N, #{phrase := Sequence}, Current) ->
    Group = N div 16,
    Block = case Current of
        {Group, Loaded} -> Loaded;
        _ -> dev_search_index_query:required(Ctx, key(N))
    end,
    Match = case value(Block, N rem 16) of
        <<0, Text/binary>> -> binary:match(Text, Sequence) =/= nomatch;
        <<Bits, Size:16, Seeds:Size/binary, Data/binary>> ->
            Pattern = << <<(code(W, Bits, Seeds)):Bits>> || W <- tokens(Sequence) >>,
            contains(Data, Pattern, bit_size(Pattern), Bits)
    end,
    {Match, {Group, Block}};
phrase(_, _, _, _) -> {true, none}.

value(<<Size:32, Data:Size/binary, _/binary>>, 0) -> Data;
value(<<Size:32, _:Size/binary, Rest/binary>>, I) -> value(Rest, I - 1).

contains(Data, Pattern, Size, Bits) ->
    case Data of
        <<Pattern:Size/bitstring, _/bitstring>> -> true;
        <<_:Bits, Rest/bitstring>> -> contains(Rest, Pattern, Size, Bits);
        _ -> false
    end.

%% @doc Partition by the first eight bits during inversion. Reducers
%% group by the next nine. Each entry retains 15 bits and its ordinal.
directory([], _, Groups) -> Groups;
directory([{_, ID, _} | Rest], N, Groups) ->
    Hash = code_id(ID),
    B = 256 + (Hash bsr 24),
    Record = <<Hash:32, N:32>>,
    directory(Rest, N + 1, Groups#{B => [Record | maps:get(B, Groups, [])]}).

code_id(ID) -> erlang:phash2(ID, 1 bsl 32).

bucket(K) -> dev_search_index_block:path(<<"s3/id/", (hb_util:bin(K))/binary>>).

buckets(Bin) ->
    Rows = lists:foldl(
        fun({K, Entry}, A) -> A#{K => [Entry | maps:get(K, A, [])]} end,
        #{}, [{K, <<Hash:16, N:32>>} || <<K:17, Hash:15, N:32>> <= Bin]
    ),
    maps:from_list([
        begin
            length(Entries) =< 1024 orelse error('locator-bucket-full'),
            {bucket(K), iolist_to_binary(Entries)}
        end
    ||
        {K, Entries} <- maps:to_list(Rows)
    ]).

%% @doc A hash is never evidence of equality. Check candidate ordinals
%% against the original locator, failing closed on any unreadable column.
absent(Store, ID, Opts) ->
    Hash = code_id(ID),
    case hb_store:read(Store, bucket(Hash bsr 15), Opts) of
        {error, not_found} -> true;
        {ok, Bin} when is_binary(Bin), byte_size(Bin) rem 6 =:= 0 ->
            Candidates = [N || <<H:16, N:32>> <= Bin, H =:= Hash band 32767],
            length(Candidates) =< 8 andalso lists:all(
                fun(N) ->
                    case hb_store:read(Store, dev_search_index_block:rows(N), Opts) of
                        {ok, Rows} ->
                            {_, Found} = dev_search_index_block:row(Rows, N rem 64),
                            Found =/= ID;
                        _ -> false
                    end
                end,
                Candidates
            );
        _ -> false
    end.
