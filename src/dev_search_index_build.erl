%%% @doc Offline inversion into a fresh store. Source(Offset, Count)
%%% supplies exactly Count rows of {-UnixSeconds, ID, Terms, Text} in
%%% ascending order of {-UnixSeconds, ID}, where {Terms, Text} is
%%% dev_search_index_text:project/2. Terms may also be a list of distinct
%%% {Term, Impact} pairs. The time is the image's own order. Scratch is a
%%% fresh directory for disposable merge runs.
-module(dev_search_index_build).
-export([build/5, word/1]).

-define(WINDOW, 16384).
-define(BUCKETS, 256).
-define(STATE, dev_search_index_block:path(<<"s1/state">>)).

%% @doc A single producer owns the store. Refuse a retry in a dirty store.
%% Readers accept only a complete generation after all data is flushed.
build(Store, Scratch, Count, Source, Workers)
        when Count > 0, Count =< 50000000, Workers >= 1, Workers =< 16 ->
    {error, not_found} = hb_store:read(Store, ?STATE, #{}),
    ok = file:make_dir(Scratch),
    ok = hb_store:write(Store, #{ ?STATE => <<"building">> }, #{}),
    ok = hb_store:flush(Store, #{}),
    N = (Count + ?WINDOW - 1) div ?WINDOW,
    Write = fun(I) -> invert(I, Count, Source, Scratch) end,
    Spill = fun(Result, Acc) -> spill(Store, Scratch, Result, Acc) end,
    {_, Postings, Sizes} =
        parallel(lists:seq(0, N - 1), Workers, Write, Spill, {none, 0, #{}}),
    Merge = fun({B, Size}) -> merge(Store, Scratch, B, Size) end,
    Terms = parallel(lists:sort(maps:to_list(Sizes)), min(4, Workers),
        Merge, fun erlang:'+'/2, 0),
    ok = file:del_dir(Scratch),
    ok = hb_store:flush(Store, #{}),
    ID = crypto:strong_rand_bytes(16),
    Stats = dev_search_index_prefix:build(Store),
    Meta = <<8, Count:32, ID/binary>>,
    ok = hb_store:write(Store, #{ ?STATE => Meta }, #{}),
    ok = hb_store:flush(Store, #{}),
    Stats#{documents => Count, terms => Terms, postings => Postings}.

%% @doc Keep at most Workers results in flight and consume in input order.
parallel(Items, Workers, Work, Accept, Acc) ->
    {Start, Rest} = lists:split(min(length(Items), Workers), Items),
    Jobs = [job(Work, I) || I <- Start],
    collect(Jobs, Rest, Work, Accept, Acc).

job(Work, I) ->
    Parent = self(),
    spawn_monitor(fun() -> Parent ! {self(), Work(I)} end).

collect([], [], _, _, Acc) -> Acc;
collect([{Pid, Ref} | Jobs], Items, Work, Accept, Acc) ->
    receive
        {Pid, Value} ->
            erlang:demonitor(Ref, [flush]),
            Next = Accept(Value, Acc),
            case Items of
                [] -> collect(Jobs, [], Work, Accept, Next);
                [I | Rest] ->
                    collect(Jobs ++ [job(Work, I)], Rest, Work, Accept, Next)
            end;
        {'DOWN', Ref, process, Pid, Why} -> error({'build-failed', Why})
    end.

%% @doc One worker holds a window, including its dictionary. The map
%% stores small integers in reverse order until it is packed.
invert(I, Total, Source, Scratch) ->
    Offset = I * ?WINDOW,
    N = min(Total - Offset, ?WINDOW),
    Input = Source(Offset, N),
    N = length(Input),
    Phrases = dev_search_index_column:pack(Input, Offset),
    Rows = [{T, ID, Terms} || {T, ID, Terms, _} <- Input],
    {Last, Words, TotalTerms} = documents(Rows, 0, none, #{}, 0),
    {Time, ID, _} = hd(Rows),
    Emit = fun(K, V, A) -> partition(I, K, V, A) end,
    Terms = maps:fold(Emit, #{}, Words),
    Path = filename:join(hb_util:list(Scratch), "pairs-" ++ integer_to_list(I) ++ "-"),
    {Pairs, Groups} = dev_search_index_pairs:index(Input, Words, Path, Emit, Terms),
    {{Time, ID}, Last, TotalTerms + Pairs, locators(Rows, Offset, Phrases),
        maps:map(fun(_, Data) ->
            Raw = iolist_to_binary(Data),
            {byte_size(Raw), iolist_to_binary(zstd:compress(Raw))}
        end, Groups)}.

documents([], _, Last, Acc, Count) -> {Last, Acc, Count};
documents([{Time, ID, Terms} | Rest], N, Prev, Acc, Count)
        when is_integer(Time), Time =< 0, Time > -(1 bsl 48),
             is_binary(ID), byte_size(ID) > 0, byte_size(ID) =< 96 ->
    Key = {Time, ID},
    true = Prev =:= none orelse Prev < Key,
    Pairs = case is_map(Terms) of true -> maps:to_list(Terms); false -> Terms end,
    Length = length(Pairs),
    true = Length =< 2129,
    Next = insert(Pairs, N bsl 2, Acc),
    documents(Rest, N + 1, Key, Next, Count + Length).

insert([], _, Acc) -> Acc;
insert([{K, Score} | Rest], Ord, Acc)
        when is_binary(K), byte_size(K) =< 300, is_integer(Score),
             Score >= 0, Score =< 3 ->
    E = Ord bor Score,
    case Acc of
        #{ K := L } -> insert(Rest, Ord, Acc#{ K := [E | L] });
        _ -> insert(Rest, Ord, Acc#{ K => [E] })
    end.

word(W) -> dev_search_index_block:path(<<"s2/words/", (binary:encode_hex(W))/binary>>).

%% @doc Pack IDs apart from postings. Only final winners need these reads.
locators([], _, Acc) -> Acc;
locators(Rows, Offset, Acc) ->
    {Next, Rest} = group(Rows, 64, <<>>),
    Key = dev_search_index_block:rows(Offset),
    locators(Rest, Offset + 64, Acc#{ Key => Next }).

group([], _, Data) -> {Data, []};
group(Rows, 0, Data) -> {Data, Rows};
group([{T, ID, _} | Rows], N, Data) ->
    group(Rows, N - 1, <<Data/binary, (-T):48, (byte_size(ID)), ID/binary>>).

%% @doc The hash selects a temporary partition only. Persist the whole
%% term so collisions never conflate two lists.
partition(I, K, Positions, Acc) ->
    B = erlang:phash2(K, ?BUCKETS),
    Bin = dev_search_index_block:window(I, lists:reverse(Positions)),
    Record = <<(byte_size(K)):16, K/binary, Bin/binary>>,
    Acc#{ B => [Record | maps:get(B, Acc, [])] }.

bucket(Scratch, I) -> filename:join(Scratch, integer_to_list(I)).

spill(Store, Scratch, {First, Last, N, IDs, Groups}, {Prev, Count, Sizes}) ->
    true = Prev =:= none orelse Prev < First,
    ok = hb_store:write(Store, IDs, #{}),
    Next = maps:fold(
        fun(B, {Length, Data}, Acc) ->
            {Raw, Packed} = maps:get(B, Acc, {0, 0}),
            Raw + Length =< 256 * 1024 * 1024 orelse error('partition-too-large'),
            ok = file:write_file(bucket(Scratch, B), Data, [append, raw, binary]),
            Acc#{ B => {Raw + Length, Packed + byte_size(Data)} }
        end,
        Sizes, Groups
    ),
    {Last, Count + N, Next}.

%% @doc Require every run written during inversion. Group nearby keys in
%% each batch and flush promptly to limit LMDB copy-on-write growth.
merge(Store, Scratch, B, {Length, Size}) ->
    Path = bucket(Scratch, B),
    {ok, Packed} = file:read_file(Path),
    Size = byte_size(Packed),
    Data = iolist_to_binary(zstd:decompress(Packed)),
    Length = byte_size(Data),
    Count = postings(Store, Data),
    ok = file:delete(Path),
    Count.

postings(Store, Data) ->
    Index = runs(Data, #{}),
    {Remaining, Shared} = maps:fold(
        fun(K, Windows, {Batch, Buckets}) ->
            Key = dev_search_index_block:term(K),
            case dev_search_index_block:entries(Key, lists:reverse(Windows)) of
                [{Key, Root}] when binary_part(K, 0, 1) =:= <<$f>>, byte_size(Root) =< 64 ->
                    {Bucket, Digest} = dev_search_index_block:shared(K),
                    Entry = <<Digest/binary, (byte_size(Root)), Root/binary>>,
                    {Batch, Buckets#{Bucket => [Entry | maps:get(Bucket, Buckets, [])]}};
                Entries -> {write(Store, Entries, Batch), Buckets}
            end
        end,
        {#{}, #{}},
        maps:iterator(Index, ordered)
    ),
    Packed = [{B, iolist_to_binary(E)} || {B, E} <- lists:sort(maps:to_list(Shared))],
    flush(Store, write(Store, Packed, Remaining)),
    map_size(Index).

runs(<<>>, Acc) -> Acc;
runs(<<Len:16, K:Len/binary, Run/binary>>, Acc) ->
    <<_:32, Size:16, _:Size/binary, Rest/binary>> = Run,
    Block = binary:part(Run, 0, Size + 6),
    runs(Rest, Acc#{ K => [Block | maps:get(K, Acc, [])] }).

write(_, [], Batch) -> Batch;
write(Store, [{Key, Value} | Rest], Batch) when map_size(Batch) < 8192 ->
    write(Store, Rest, Batch#{ Key => Value });
write(Store, Rest, Batch) ->
    flush(Store, Batch),
    ok = hb_store:flush(Store, #{}),
    write(Store, Rest, #{}).

flush(_, Batch) when map_size(Batch) =:= 0 -> ok;
flush(Store, Batch) -> ok = hb_store:write(Store, Batch, #{}).
