%%% @doc Deterministic scale corpus sampled after lexical analysis.
%%% Retain the joint distribution of frequencies, fields and co-occurrence
%%% within rows. Sample timestamps independently at empirical quantiles.
-module(search_generate).
-export([source/1, source/2]).

source(Count) -> source(Count, vectors).

source(Count, Mode) ->
    {ok, Data} = file:read_file(search_corpus:path("population")),
    {Fit, Times, Samples} = binary_to_term(Data, [safe]),
    Tab = ets:new(population, [set, {read_concurrency, true}]),
    N = length(Times),
    true = gcd(7919, N) =:= 1,
    insert(Tab, Times, Samples, templates(Mode), 0),
    Growth = list_to_tuple([
        maps:map(
            fun(_, {V, Singles, Beta}) ->
                V * (math:pow(Cycle, Beta) - 1) / Singles
            end,
            Fit
        )
    || Cycle <- lists:seq(1, (Count + N - 1) div N)]),
    Row = fun(I) -> row(Tab, I, N, Count, Growth) end,
    {Count, fun(Offset, Size) ->
        window(Mode, Row, lists:seq(Offset, Offset + Size - 1))
    end}.

%% @doc A full window holds millions of pairs. Keep a single binary per
%% row during Unicode processing, then expand the pairs for inversion.
%% No generated row is reused across windows.
window(vectors, Row, Indices) -> [Row(I) || I <- Indices];
window(raw, Row, Indices) ->
    Packed = [search_corpus:pack(Row(I)) || I <- Indices],
    [search_sample:read(V) || V <- Packed].

gcd(A, 0) -> A;
gcd(A, B) -> gcd(B, A rem B).

%% @doc For a complete build, analyze the source text anew on every
%% occurrence. The profile only identifies which terms can be renamed.
templates(vectors) -> vectors;
templates(raw) ->
    Docs = lists:append([search_corpus:raw(F) || F <- search_corpus:files()]),
    lists:sort([{erlang:phash2(ID), T, ID, Msg} || {T, ID, Msg} <- Docs]).

insert(_, [], [], _, _) -> ok;
insert(Tab, [T | Ts], [V | Vs], vectors, I) ->
    ets:insert(Tab, {I, T, V}),
    insert(Tab, Ts, Vs, vectors, I + 1);
insert(Tab, [T | Ts], [V | Vs], [{_, _, _, Msg} | Rest], I) ->
    Rare = [K || <<Len:16, Flag:1, _:7, K:Len/binary>> <= V, Flag =:= 1],
    ets:insert(Tab, {I, T, {Msg, Rare}}),
    insert(Tab, Ts, Vs, Rest, I + 1).

%% @doc The template order is permuted once per population. Two extra
%% mutually exclusive terms exercise a dense negative AND at every size.
row(Tab, I, N, Count, Growth) ->
    T = ets:lookup_element(Tab, I * N div Count, 2),
    Cycle = I div N,
    J = (I * 7919 + Cycle * 12347) rem N,
    B = ets:lookup_element(Tab, J, 3),
    Weights = element(Cycle + 1, Growth),
    Pairs = terms(B, Weights),
    Extra = case I rem 4 of
        0 -> [{<<"wleftquartile">>, 1} | Pairs];
        1 -> [{<<"wrightquartile">>, 1} | Pairs];
        _ -> Pairs
    end,
    {T, id(I), Extra}.

terms({Msg, Rare}, Weights) ->
    Fresh = dev_search_index_text:document(Msg, #{}),
    Renamed = lists:foldl(
        fun(K, Acc) ->
            {I, Rest} = maps:take(K, Acc),
            Rest#{ variant(K, 1, Weights) => I }
        end,
        Fresh, Rare
    ),
    maps:to_list(Renamed);
terms(B, Weights) ->
    [
        {variant(K, Rare, Weights), Impact}
    ||
        <<Len:16, Rare:1, Impact:7, K:Len/binary>> <= B
    ].

%% @doc Allocate successive aliases to the singleton tail. Stochastic
%% rounding is stable per term. The prefix still distinguishes fields.
variant(K, 0, _) -> K;
variant(<<F, _/binary>> = K, 1, Growth) ->
    Rate = maps:get(F, Growth),
    Case = trunc(Rate + erlang:phash2(K, 65536) / 65536),
    case Case of
        0 -> K;
        _ -> <<K/binary, "zq", (integer_to_binary(Case))/binary>>
    end.

%% @doc Maintain ordinal tie order and the dominant 66-byte locator size.
id(I) ->
    Prefix = integer_to_binary(100000000 + I),
    Digest = crypto:hash(sha512, <<I:64>>),
    <<Suffix:57/binary, _/binary>> = hb_util:encode(Digest),
    <<Prefix/binary, Suffix/binary>>.
