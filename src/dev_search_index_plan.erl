%%% @doc Parse a bounded query into positive disjunctions, negative terms
%%% and numeric constraints. No parameter may resolve a link or run a device.
-module(dev_search_index_plan).
-export([parse/2, keys/1, expand/3, matches/2, score/2, order/4, keep/4, simple/1, ranges/2]).

-define(MAX, 281474976710655).

%% @doc Validate the whole request before looking up a word. Only the
%% configured shorthands and signer may be flat. Share one value limit.
parse(Req, Opts) ->
    Q = scalar(maps:get(<<"q">>, Req, <<>>), 2048),
    Words = dev_search_index_text:split(Q),
    valid(length(Words) =< 16),
    valid(not maps:is_key(<<"offset">>, Req) andalso not maps:is_key(<<"filter">>, Req)),
    Default = case Words of [] -> <<"newest">>; _ -> <<"relevance">> end,
    Numbers = dev_search_index_text:columns(Opts),
    Sort = sort(maps:get(<<"sort">>, Req, Default), Numbers),
    Mode = maps:get(<<"mode">>, Req, <<"all">>),
    valid(lists:member(Mode, [<<"all">>, <<"any">>, <<"phrase">>, <<"prefix">>])),
    valid(Mode =:= <<"all">> orelse Words =/= []),
    Basic = [<<"signer">> | maps:get(<<"search-index-flat">>, Opts, [])],
    Flat = maps:with(Basic, Req),
    [valid(is_binary(V)) || V <- maps:values(Flat)],
    Where = decode(scalar(maps:get(<<"where">>, Req, <<"{}">>), 128 * 1024)),
    valid(is_map(Where) andalso map_size(Where) =< 64),
    valid(map_size(maps:with(maps:keys(Flat), Where)) =:= 0),
    Fields = case dev_search_index_text:filters(Opts) of
        all -> Basic;
        Allowed -> lists:usort([<<"signer">> | Allowed])
    end,
    Nested = [<<"since">>, <<"until">> | Fields -- Basic] ++
        [<<Op/binary, K/binary>> || Op <- [<<"min-">>, <<"max-">>], K <- Numbers] ++
        [<<Op/binary, K/binary>> || Op <- [<<"all-">>, <<"not-">>, <<"is-">>], K <- Fields],
    valid(map_size(maps:with(Nested, Req)) =:= 0),
    Args = maps:merge(Where, Flat),
    valid(lists:sum([count(K, V) || {K, V} <- maps:to_list(Args)]) =< 2048),
    Plan = maps:fold(
        fun(K, V, P) -> predicate(K, V, P, Opts) end,
        #{groups => [], exclude => [], sort => Sort, mode => Mode,
            columns => Numbers, ranges => []},
        Args
    ),
    valid(maps:is_key(<<"search-index-fields">>, Opts) orelse
        (Mode =/= <<"prefix">> andalso Mode =/= <<"phrase">>)),
    Timed = maps:is_key(<<"since">>, Plan) orelse maps:is_key(<<"until">>, Plan),
    P = Plan#{timed => Timed, limit => limit(maps:get(<<"limit">>, Req, 20))},

    Terms = [<<$w, W/binary>> || W <- Words],
    Query = case {Q, Terms} of
        {<<>>, []} when map_size(Args) > 0, map_get(groups, P) =:= [] ->
            valid(dev_search_index_text:extended(Opts) orelse is_map_key(<<"search-index-date">>, Opts)),
            P#{groups := [[<<"*">>]]};
        {<<>>, []} -> P;
        {_, []} -> P#{groups := []};
        _ -> words(Mode, Terms, P)
    end,
    Cursor = scalar(maps:get(<<"cursor">>, Req, <<>>), 192),
    valid(Cursor =:= <<>> orelse maps:get(groups, Query) =/= [] orelse
        maps:is_key(prefix, Query)),
    {Query, Cursor}.

%% @doc Bind a numeric sort to a column ordinal once. No request can
%% choose a field outside the configured list.
sort(S, _) when S =:= <<"newest">>; S =:= <<"oldest">>; S =:= <<"relevance">> -> S;
sort(S, Fields) ->
    case [{I, Sign} || {I, K} <- lists:enumerate(Fields),
            {Suffix, Sign} <- [{<<"-asc">>, 1}, {<<"-desc">>, -1}],
            S =:= <<K/binary, Suffix/binary>>] of
        [Order] -> Order;
        [] -> throw('invalid-query')
    end.

count(<<"since">>, _) -> 0;
count(<<"until">>, _) -> 0;
count(<<"min-", _/binary>>, _) -> 0;
count(<<"max-", _/binary>>, _) -> 0;
count(_, L) when is_list(L) -> length(L);
count(_, _) -> 1.

words(<<"prefix">>, Terms, P) ->
    {Before, [<<$w, Last/binary>>]} = lists:split(length(Terms) - 1, Terms),
    words(<<"all">>, Before, P#{prefix => Last});
words(<<"any">>, Terms, P = #{groups := G}) ->
    P#{groups := [lists:usort(Terms) | G]};
words(<<"phrase">>, Terms, P) ->
    Sequence = dev_search_index_text:sequence([W || <<$w,W/binary>> <- Terms]),
    words(<<"all">>, Terms, P#{phrase => Sequence});
words(_, Terms, P = #{groups := G}) ->
    P#{groups := [[K] || K <- lists:usort(Terms)] ++ G}.

predicate(K, V, P, _) when K =:= <<"since">>; K =:= <<"until">> ->
    P#{K => bound(V)};
predicate(<<"min-", K/binary>>, V, P, _) -> range(K, bound(V), ?MAX, P);
predicate(<<"max-", K/binary>>, V, P, _) -> range(K, 0, bound(V), P);
predicate(<<"not-", K/binary>>, V, P = #{exclude := X}, Opts) ->
    P#{exclude := values(K, V, Opts) ++ X};
predicate(<<"all-", K/binary>>, V, P = #{groups := G}, Opts) ->
    P#{groups := [[Key] || Key <- values(K, V, Opts)] ++ G};
predicate(<<"is-", K/binary>>, V, P = #{groups := G}, Opts) ->
    P#{groups := [values(K, V, Opts) | G]};
predicate(K, V, P = #{groups := G}, Opts) ->
    P#{groups := [values(K, V, Opts) | G]}.

bound(V) ->
    valid(is_integer(V) andalso V >= 0 andalso V =< ?MAX),
    V.

range(K, Low, High, P = #{columns := Fields, ranges := Ranges}) ->
    case lists:keyfind(K, 2, lists:enumerate(Fields)) of
        {I, K} -> P#{ranges := [{I, Low, High} | Ranges]};
        false -> throw('invalid-query')
    end.

ranges(_, #{ranges := []}) -> true;
ranges(Values, #{ranges := Ranges}) ->
    lists:all(fun({I, Low, High}) ->
        Value = lists:nth(I, Values),
        Low =< Value andalso Value =< High
    end, Ranges).

values(K, V, Opts) ->
    valid(scalar(K, 128) =/= <<>> andalso dev_search_index_text:public(K)),
    Fields = dev_search_index_text:filters(Opts),
    valid(K =:= <<"signer">> orelse Fields =:= all orelse lists:member(K, Fields)),
    List = case is_list(V) of true -> V; false -> [V] end,
    valid(List =/= []),
    lists:usort([exact(K, Item, Opts) || Item <- List]).

exact(K, N, Opts) when is_integer(N), abs(N) < 1 bsl 64; is_float(N); is_boolean(N) ->
    exact(K, hb_util:bin(N), Opts);
exact(K, V, Opts) ->
    valid(scalar(V, 128) =/= <<>>),
    Key = dev_search_index_text:filter(K, V, Opts),
    valid(Key =/= invalid),
    Key.

decode(Bin) ->
    try json:decode(Bin) catch error:_ -> throw('invalid-query') end.

scalar(B, Max) ->
    valid(is_binary(B) andalso byte_size(B) =< Max andalso unicode:characters_to_binary(B) =:= B),
    B.

limit(N) when is_integer(N), N >= 1, N =< 100 -> N;
limit(B) when is_binary(B), byte_size(B) =< 3 ->
    case hb_util:safe_int(B) of
        {ok, N} -> limit(N);
        {error, invalid} -> throw('invalid-query')
    end;
limit(_) -> throw('invalid-query').

valid(true) -> ok;
valid(false) -> throw('invalid-query').

keys(#{groups := G, exclude := X}) -> lists:usort(lists:append([X | G])).

%% @doc The cursor is bound to this plan before dictionary expansion.
expand(P = #{prefix := Stem, groups := G}, Static, Live) ->
    Terms = dev_search_index_prefix:expand(Stem, Static, Live),
    P#{groups := [Terms | G], completions => maps:from_keys(Terms, true)};
expand(P, _, _) -> P.

simple(#{groups := G, exclude := X, sort := S} = P) ->
    (S =:= <<"relevance">> orelse S =:= <<"newest">>) andalso
        X =:= [] andalso lists:all(fun(L) -> length(L) =:= 1 end, G) andalso
        not maps:get(timed, P) andalso not maps:is_key(phrase, P) andalso
        maps:get(ranges, P) =:= [].

matches(#{groups := Groups, exclude := Exclude}, Terms) ->
    Has = fun(K) -> is_map_key(K, Terms) end,
    lists:all(fun(G) -> lists:any(Has, G) end, Groups) andalso not lists:any(Has, Exclude).

%% @doc A prefix occupies one scoring position. Use the same reduction
%% for a candidate and for the upper bound on all unseen candidates.
score(#{completions := Terms}, Scores) ->
    {Alternatives, Required} = lists:partition(fun({K, _}) -> is_map_key(K, Terms) end, Scores),
    lists:max([0 | [S || {_, S} <- Alternatives]]) + lists:sum([S || {_, S} <- Required]);
score(_, Scores) -> lists:sum([S || {_, S} <- Scores]).

%% @doc One ordering key for cursors, merging and bounded heaps.
order(<<"oldest">>, _, Time, _) -> Time;
order({I, Sign}, _, _, Values) -> Sign * max(0, lists:nth(I, Values));
order(_, Score, _, _) -> -Score.

keep(Hit, #{cut := Cut}, Top, _) when Cut =/= none, Hit =< Cut -> Top;
keep(Hit, #{limit := Limit}, Top, Eligible) ->
    Full = gb_sets:size(Top) >= Limit,
    case (not Full orelse Hit < gb_sets:largest(Top)) andalso Eligible() of
        false -> Top;
        true ->
            New = gb_sets:add(Hit, Top),
            case gb_sets:size(New) > Limit of
                true -> element(2, gb_sets:take_largest(New));
                false -> New
            end
    end.
