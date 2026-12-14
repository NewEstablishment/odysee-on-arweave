%%% @doc Offline inversion into a fresh store. Source(Offset, Count)
%%% supplies exactly Count rows of {-UnixSeconds, ID, Terms} in ascending
%%% tuple order, where Terms is dev_search_index_text:document/2. The
%%% input may also supply a list of distinct {Term, Impact} pairs.
%%% Scratch is a fresh directory for disposable merge runs.
-module(dev_search_index_build).
-export([build/5, build/6, details/1, maxima/2, word/1]).

-define(WINDOW, 16384).
-define(BUCKETS, 256).
-define(STATE, dev_search_index_block:path(<<"s1/state">>)).

%% @doc A single producer owns the store. Refuse a retry in a dirty store.
%% Readers accept only a complete generation after all data is flushed.
build(Store, Scratch, Count, Source, Workers) ->
    build(Store, Scratch, Count, Source, Workers, #{}).

%% @doc A configured source supplies a fourth column with numeric
%% attributes and a phrase sequence and uses a separate format marker.
build(Store, Scratch, Count, Source, Workers, Options)
        when Count > 0, Count =< 50000000, Workers >= 1, Workers =< 16 ->
    {error, not_found} = hb_store:read(Store, ?STATE, #{}),
    ok = file:make_dir(Scratch),
    ok = hb_store:write(Store, #{ ?STATE => <<"building">> }, #{}),
    ok = hb_store:flush(Store, #{}),
    N = (Count + ?WINDOW - 1) div ?WINDOW,
    Extended = dev_search_index_text:extended(Options),
    Width = length(dev_search_index_text:columns(Options)),
    Write = fun(I) -> invert(I, Count, Source, Extended, Width, Scratch) end,
    Spill = fun(Result, Acc) -> spill(Store, Scratch, Result, Acc) end,
    {_, Postings, Sizes} =
        parallel(lists:seq(0, N - 1), Workers, Write, Spill, {none, 0, #{}}),
    Merge = fun({B, Size}) -> merge(Store, Scratch, B, Size, Extended) end,
    Terms = parallel(lists:sort(maps:to_list(Sizes)), min(4, Workers),
        Merge, fun erlang:'+'/2, 0),
    ok = file:del_dir(Scratch),
    ok = hb_store:flush(Store, #{}),
    ID = crypto:strong_rand_bytes(16),
    Stats = case Extended of
        true -> dev_search_index_prefix:build(Store);
        false -> #{}
    end,
    Layout = dev_search_index_text:layout(Options),
    Meta = <<7, Count:32, ID/binary, Layout/binary>>,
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
invert(I, Total, Source, Extended, Width, Scratch) ->
    Offset = I * ?WINDOW,
    N = min(Total - Offset, ?WINDOW),
    Input = Source(Offset, N),
    {Rows, Extra} = case Extended of
        false -> {Input, #{}};
        true ->
            N = length(Input),
            Positions = dev_search_index_column:pack(Input, Offset),
            {[{T, ID, Terms} || {T, ID, Terms, _} <- Input], extra(Input, Offset, Width, Positions)}
    end,
    N = length(Rows),
    {Last, Words, TotalTerms} = documents(Rows, 0, none, #{}, 0),
    {Time, ID, _} = hd(Rows),
    Emit = fun(K, V, A) -> partition(I, K, V, A) end,
    Terms = maps:fold(Emit, #{}, Words),
    {Pairs, Groups} = case Extended of
        true ->
            IDs = dev_search_index_column:directory(Rows, Offset, Terms),
            Path = filename:join(hb_util:list(Scratch), "pairs-" ++ integer_to_list(I) ++ "-"),
            dev_search_index_pairs:index(Input, Words, Path, Emit, IDs);
        false -> {0, Terms}
    end,
    {{Time, ID}, Last, TotalTerms + Pairs, locators(Rows, Offset, Extra),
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

%% @doc Keep the numeric columns aligned with the 64-locator groups.
details(N) -> dev_search_index_block:path(<<"s2/n/", (hb_util:bin(N div 64))/binary>>).
word(W) -> dev_search_index_block:path(<<"s2/words/", (binary:encode_hex(W))/binary>>).

%% @doc One directory per sortable column and window. Each 20-byte
%% entry covers the same ordinals as a group of numeric details.
maxima(Window, I) ->
    W = hb_util:bin(Window),
    dev_search_index_block:path(<<"s2/m/", W/binary, "/", (hb_util:bin(I))/binary>>).

extra(Rows, Ord, Width, Acc) ->
    Dirs = [{I, []} || I <- lists:seq(1, Width)],
    groups(Rows, Ord, Width, Dirs, Acc).

groups([], Ord, _, Dirs, Acc) ->
    Window = (Ord - 1) div ?WINDOW,
    lists:foldl(fun({I, Runs}, A) ->
        A#{maxima(Window, I) => iolist_to_binary(lists:reverse(Runs))}
    end, Acc, Dirs);
groups(Rows, Ord, Width, Dirs, Acc) ->
    {Left, Values} = column(Rows, 64, Width, <<>>),
    Next = case Width of
        0 -> Acc;
        _ -> Acc#{details(Ord) => Values}
    end,
    Bounds = [{I, [bound(Values, (I - 1) * 6, (Width - I) * 6) | L]} || {I, L} <- Dirs],
    groups(Left, Ord + 64, Width, Bounds, Next).

%% @doc Missing and zero tie. Keep the maximum of the lower half as
%% well, so unrelated high values cannot force a filtered detail read.
bound(Values, Before, After) ->
    L = [max(0, V - 1) || <<_:Before/binary, V:48, _:After/binary>> <= Values],
    Sorted = lists:sort(L),
    Mid = lists:nth((length(L) + 1) div 2, Sorted),
    High = lists:foldr(fun(V, Bits) ->
        case V > Mid of true -> (Bits bsl 1) bor 1; false -> Bits bsl 1 end
    end, 0, L),
    <<(lists:last(Sorted)):48, Mid:48, High:64>>.

column([], _, _, Bin) -> {[], Bin};
column(Rows, 0, _, Bin) -> {Rows, Bin};
column([{_, _, _, {Values, _}} | Rest], N, Width, Bin) when length(Values) =:= Width ->
    Data = << <<(V + 1):48>> || V <- Values, is_integer(V), V >= -1, V < (1 bsl 48) - 1 >>,
    true = byte_size(Data) =:= Width * 6,
    column(Rest, N - 1, Width, <<Bin/binary, Data/binary>>).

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
merge(Store, Scratch, B, {Length, Size}, Extended) ->
    Path = bucket(Scratch, B),
    {ok, Packed} = file:read_file(Path),
    Size = byte_size(Packed),
    Data = iolist_to_binary(zstd:decompress(Packed)),
    Length = byte_size(Data),
    Count = case B >= ?BUCKETS of
        true ->
            flush(Store, dev_search_index_column:buckets(Data)),
            0;
        false -> postings(Store, Data, Extended)
    end,
    ok = file:delete(Path),
    Count.

postings(Store, Data, Extended) ->
    Index = runs(Data, #{}),
    Remaining = maps:fold(
        fun(K, Windows, Batch) ->
            Key = dev_search_index_block:term(Extended, K),
            write(Store, dev_search_index_block:entries(Key, lists:reverse(Windows)), Batch)
        end,
        #{},
        maps:iterator(Index, ordered)
    ),
    flush(Store, Remaining),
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
