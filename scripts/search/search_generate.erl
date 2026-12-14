%%% @doc Deterministic scale corpus sampled after lexical analysis.
%%% Retain the joint distribution of frequencies, fields and co-occurrence
%%% within rows. Sample timestamps independently at empirical quantiles.
-module(search_generate).
-export([source/1, source/2]).

source(Count) -> source(Count, vectors).

source(Count, Mode) ->
    {ok, Data} = file:read_file(search_corpus:path("population")),
    % Load the fixed family atoms before decoding a profile in a fresh VM.
    {module, search_sample} = code:ensure_loaded(search_sample),
    {Fit, Times, Samples} = binary_to_term(Data, [safe]),
    Tab = ets:new(population, [set, {read_concurrency, true}]),
    N = length(Times),
    true = gcd(7919, N) =:= 1,
    insert(Tab, Times, Samples, templates(Mode), 0),
    Policy = search_legacy:options(),
    Growth = list_to_tuple([
        maps:map(
            fun(_, {V, Singles, Beta}) ->
                V * (math:pow(Cycle, Beta) - 1) / Singles
            end,
            Fit
        )
    || Cycle <- lists:seq(1, (Count + N - 1) div N)]),
    Row = fun(I) -> row(Tab, I, N, Count, Growth, Policy) end,
    {Count, fun(Offset, Size) ->
        Packed = [Row(I) || I <- lists:seq(Offset, Offset + Size - 1)],
        [search_sample:read(V) || V <- Packed]
    end}.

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
insert(Tab, [T | Ts], [{V, _} | Vs], [{_, _, _, Msg} | Rest], I) ->
    Rare = [K || <<Len:16, Flag:1, _:7, K:Len/binary>> <= V, Flag =:= 1],
    ets:insert(Tab, {I, T, {raw, Msg, Rare}}),
    insert(Tab, Ts, Vs, Rest, I + 1).

%% @doc The template order is permuted once per population. Two extra
%% mutually exclusive terms exercise a dense negative AND at every size.
row(Tab, I, N, Count, Growth, Policy) ->
    T = ets:lookup_element(Tab, I * N div Count, 2),
    Cycle = I div N,
    J = (I * 7919 + Cycle * 12347) rem N,
    B = ets:lookup_element(Tab, J, 3),
    Weights = element(Cycle + 1, Growth),
    ID = id(I),
    {Pairs, {Numbers, Text}, Aliases} = terms(B, Policy, Weights),
    Extra = case I rem 4 of
        0 -> [{<<"wleftquartile">>, 1} | Pairs];
        1 -> [{<<"wrightquartile">>, 1} | Pairs];
        _ -> Pairs
    end,
    Fields = [identity(K, V, ID) || {K, V} <- Extra],
    search_corpus:pack({T, ID, Fields, {Numbers, sequence(Text, Aliases)}}).

%% @doc Give a new document its own exact identity while retaining
%% the observed length and the original presence or absence of the field.
identity(<<$f, 8, "claim-id", _/binary>>, V, ID) ->
    <<Key:20/binary, _/binary>> = crypto:hash(sha256, ID),
    {<<$f, 8, "claim-id", (binary:encode_hex(Key, lowercase))/binary>>, V};
identity(K, V, _) -> {K, V}.

terms({raw, Msg, Rare}, Policy, Weights) ->
    {Fresh, Details} = dev_search_index_text:project(Msg, Policy),
    replace(Fresh, Details, Rare, Weights);
terms({B, Details}, _, Weights) ->
    Fresh = maps:from_list([{K, I} || <<Len:16, _:1, I:7, K:Len/binary>> <= B]),
    Rare = [K || <<Len:16, Flag:1, _:7, K:Len/binary>> <= B, Flag =:= 1],
    replace(Fresh, Details, Rare, Weights).

replace(Fresh, Details, Rare, Weights) ->
    Aliases = [{K, V} || K <- Rare, V <- [variant(K, Weights)], V =/= K],
    Renamed = lists:foldl(
        fun({K, V}, Acc) ->
            {I, Rest} = maps:take(K, Acc),
            Rest#{V => I}
        end,
        Fresh, Aliases
    ),
    Words = maps:from_list([{X, Y} || {<<$w, X/binary>>, <<$w, Y/binary>>} <- Aliases]),
    {maps:to_list(Renamed), Details, Words}.

%% @doc Change every occurrence, preserving the original field boundaries.
sequence(Text, Aliases) when map_size(Aliases) =:= 0 -> Text;
sequence(Text, Aliases) ->
    iolist_to_binary(lists:join(<<0>>, [
        maps:get(W, Aliases, W) || W <- binary:split(Text, <<0>>, [global])
    ])).

%% @doc Allocate successive aliases to the singleton tail. Stochastic
%% rounding is stable per term. The prefix still distinguishes fields.
variant(K, Growth) ->
    Rate = maps:get(search_sample:family(K), Growth),
    Case = trunc(Rate + erlang:phash2(K, 65536) / 65536),
    case Case of
        0 -> K;
        _ ->
            V = <<K/binary, "zq", (integer_to_binary(Case))/binary>>,
            Max = case K of
                <<$w, _/binary>> -> 65;
                <<$f, N, _/binary>> -> 2 + N + 128
            end,
            case byte_size(V) =< Max of true -> V; false -> K end
    end.

%% @doc Maintain ordinal tie order and the dominant 66-byte locator size.
id(I) ->
    Prefix = integer_to_binary(100000000 + I),
    Digest = crypto:hash(sha512, <<I:64>>),
    <<Suffix:57/binary, _/binary>> = hb_util:encode(Digest),
    <<Prefix/binary, Suffix/binary>>.
