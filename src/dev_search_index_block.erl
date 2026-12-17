%%% @doc Frozen index format. Each term has a root, optionally pointing
%%% to leaves. A leaf packs consecutive nonempty posting windows. The root
%%% describes the first window and maximum impact of each leaf in two
%%% bytes. Document ordinals increase from the newest to the oldest. Most
%%% exact values occur in a few documents: their small roots share a
%%% bucket of the build partition, keyed by a digest of the term.
-module(dev_search_index_block).
-export([path/1, term/1, leaf/2, rows/1, window/2, entries/2, root/1, row/2]).
-export([shared/1, find/2]).

-define(ROOT, "~search-index@1.0/").

%% @doc Share a store with other devices without claiming their keys.
path(Key) -> <<?ROOT, Key/binary>>.

%% @doc A missing exact key must never be the parent of another key.
term(<<$w, W/binary>>) -> dev_search_index_build:word(W);
term(<<$f, N, Name:N/binary, V/binary>> = Key)
        when byte_size(V) >= 24, byte_size(V) rem 2 =:= 0 ->
    % Pack high-cardinality lowercase hex strings only on an exact round trip.
    try binary:decode_hex(V) of
        Bytes ->
            case binary:encode_hex(Bytes, lowercase) of
                V -> path(<<"s3/h/", (hb_util:encode(<<N, Name/binary, Bytes/binary>>))/binary>>);
                _ -> plain(Key)
            end
    catch error:badarg -> plain(Key) end;
term(Key) -> plain(Key).

plain(Key) -> path(<<"s1/t/", (hb_util:encode(Key))/binary>>).

%% @doc The bucket of an exact term's small root, and the digest that
%% marks it there. The partition is the build's, so that no two merge
%% workers write one bucket.
shared(<<$f, _/binary>> = Key) ->
    <<Bucket:12, _:4, Digest:12/binary, _/binary>> = crypto:hash(sha256, Key),
    Partition = hb_util:bin(erlang:phash2(Key, 256)),
    {path(<<"s3/u/", Partition/binary, "/", (hb_util:bin(Bucket))/binary>>), Digest}.

%% @doc A digest names at most one root of a bucket.
find(<<Digest:12/binary, Size, Root:Size/binary, _/binary>>, Digest) -> root(Root);
find(<<_:12/binary, Size, _:Size/binary, Rest/binary>>, Digest) -> find(Rest, Digest);
find(<<>>, _) -> {0, []}.
leaf(<<?ROOT, Key/binary>>, First) ->
    path(<<"s1/p/", (hb_util:bin(First))/binary, "/", Key/binary>>).
rows(N) -> path(<<"s1/d/", (hb_util:bin(N div 64))/binary>>).

%% @doc Store 64 variable-length locators together. The date has six
%% bytes and the length of the locator one. A group fits in 6,592 bytes.
row(<<Time:48, Size, ID:Size/binary, _/binary>>, 0) -> {-Time, ID};
row(<<_:48, Size, _:Size/binary, Rest/binary>>, N) -> row(Rest, N - 1).

%% @doc A sparse entry is a 14-bit local ordinal and two impact bits.
%% At 2,048 entries switch to bitmaps for fast intersection. A dense
%% window takes 6,144 bytes, outside the range of sparse lengths.
window(Index, Entries) ->
    N = length(Entries),
    Max = maximum(Entries, 0),
    Data =
        case N >= 2048 of
            true -> dense(Entries, 0, 0, 0, 0, <<>>);
            false -> << <<E:16>> || E <- Entries >>
        end,
    <<N:16, Index:14, Max:2, (byte_size(Data)):16, Data/binary>>.

maximum([], M) -> M;
maximum(_, 3) -> 3;
maximum([E | Rest], M) -> maximum(Rest, max(M, E band 3)).

%% @doc Interleave membership, low and high bits in lanes of 64 documents.
dense([E | Rest], Base, Mask, Low, High, Bin) when E < Base + 256 ->
    Bit = 1 bsl ((E - Base) bsr 2),
    dense(
        Rest, Base, Mask bor Bit, Low bor ((E band 1) * Bit),
        High bor (((E bsr 1) band 1) * Bit), Bin
    );
dense([], 65536, _, _, _, Bin) -> Bin;
dense(Entries, Base, Mask, Low, High, Bin) ->
    dense(
        Entries, Base + 256, 0, 0, 0,
        <<Bin/binary, Mask:64, Low:64, High:64>>
    ).

%% @doc Merge sorted runs. The count prefix on a window is temporary.
%% The final root holds the document frequency for the whole segment.
entries(Key, Runs) ->
    {DF, Pages} = pages(Runs, 0, [], <<>>, 0),
    case Pages of
        [{Max, Page}] -> [{Key, <<0, DF:32, Max, Page/binary>>}];
        _ ->
            Dir = << <<First:14, Max:2>> || {Max, <<First:14, _/bitstring>>} <- Pages >>,
            Leaves = [
                {leaf(Key, First), Page}
            ||
                {_, Page = <<First:14, _/bitstring>>} <- Pages
            ],
            [{Key, <<1, DF:32, Dir/binary>>} | Leaves]
    end.

%% @doc Avoid LMDB overflow pages on a 16 KiB page store.
pages([], DF, Pages, Acc, Max) ->
    {DF, lists:reverse([{Max, Acc} | Pages])};
pages([<<N:16, Window/binary>> | Rest], DF, Pages, Acc, Max)
        when byte_size(Window) + byte_size(Acc) =< 6400 ->
    <<_:14, Impact:2, _/binary>> = Window,
    pages(Rest, DF + N, Pages, <<Acc/binary, Window/binary>>, max(Max, Impact));
pages(Runs, DF, Pages, Acc, Max) ->
    pages(Runs, DF, [{Max, Acc} | Pages], <<>>, 0).

%% @doc Each entry is {first window, upper bound, inline data or pointer}.
root(<<0, DF:32, M, Data/binary>>) ->
    <<W:14, _/bitstring>> = Data,
    {DF, [{W, M, Data}]};
root(<<1, DF:32, Dir/binary>>) when byte_size(Dir) rem 2 =:= 0 ->
    {DF, [{W, M, external} || <<W:14, M:2>> <= Dir]}.
