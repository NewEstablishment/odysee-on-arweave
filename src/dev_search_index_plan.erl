%%% @doc Parse a bounded query into positive disjunctions, negative terms
%%% and numeric constraints. No parameter may resolve a link or run a device.
-module(dev_search_index_plan).
-export([parse/2, keys/1, expand/2, matches/2, score/2, order/4, keep/4, simple/1]).

-define(MAX, 281474976710655).

%% @doc Validate the whole request before looking up a word. Only the
%% four shorthand fields may be flat. All fields share one value limit.
parse(Req, Opts) ->
    Q = scalar(maps:get(<<"q">>, Req, <<>>), 2048),
    Words = dev_search_index_text:split(Q),
    valid(length(Words) =< 16),
    valid(not maps:is_key(<<"offset">>, Req) andalso not maps:is_key(<<"filter">>, Req)),
    Default = case Words of [] -> <<"newest">>; _ -> <<"relevance">> end,
    Sort = maps:get(<<"sort">>, Req, Default),
    Mode = maps:get(<<"mode">>, Req, <<"all">>),
    valid(lists:member(Sort, [<<"newest">>, <<"oldest">>, <<"relevance">>,
        <<"amount-asc">>, <<"amount-desc">>])),
    valid(lists:member(Mode, [<<"all">>, <<"any">>, <<"phrase">>, <<"prefix">>])),
    valid(Mode =:= <<"all">> orelse Words =/= []),
    Basic = [<<"channel">>, <<"tag">>, <<"type">>, <<"signer">>],
    Flat = maps:with(Basic, Req),
    [valid(is_binary(V)) || V <- maps:values(Flat)],
    Where = decode(scalar(maps:get(<<"where">>, Req, <<"{}">>), 128 * 1024)),
    valid(is_map(Where) andalso map_size(Where) =< 64),
    valid(map_size(maps:with(maps:keys(Flat), Where)) =:= 0),
    Fields = lists:usort(Basic ++ hb_opts:get(<<"search-index-filters">>, [], Opts)),
    Nested = [<<"since">>, <<"until">>, <<"min-duration">>, <<"max-duration">>,
        <<"all-tag">> | Fields -- Basic] ++ [<<"not-", K/binary>> || K <- Fields],
    valid(map_size(maps:with(Nested, Req)) =:= 0),
    Args = maps:merge(Where, Flat),
    valid(lists:sum([count(K, V) || {K, V} <- maps:to_list(Args)]) =< 2048),
    Plan = maps:fold(
        fun(K, V, P) -> predicate(K, V, P, Fields) end,
        #{groups => [], exclude => [], sort => Sort, mode => Mode},
        Args
    ),
    Extended = maps:is_key(<<"search-index-fields">>, Opts),
    valid(Extended orelse (
        Mode =/= <<"prefix">> andalso Mode =/= <<"phrase">> andalso
        Sort =/= <<"amount-asc">> andalso Sort =/= <<"amount-desc">> andalso
        not maps:is_key(<<"min-duration">>, Plan) andalso
        not maps:is_key(<<"max-duration">>, Plan)
    )),
    Timed = maps:is_key(<<"since">>, Plan) orelse maps:is_key(<<"until">>, Plan),
    P = Plan#{timed => Timed, limit => limit(maps:get(<<"limit">>, Req, 20))},

    Terms = [<<$w, W/binary>> || W <- Words],
    Query = case {Q, Terms} of
        {<<>>, []} when map_size(Args) > 0, map_get(groups, P) =:= [] ->
            valid(Extended),
            P#{groups := [[<<"*">>]]};
        {<<>>, []} -> P;
        {_, []} -> P#{groups := []};
        _ -> words(Mode, Terms, P)
    end,
    Cursor = scalar(maps:get(<<"cursor">>, Req, <<>>), 192),
    valid(Cursor =:= <<>> orelse maps:get(groups, Query) =/= [] orelse
        maps:is_key(prefix, Query)),
    {Query, Cursor}.

count(K, _) when K =:= <<"since">>; K =:= <<"until">>;
        K =:= <<"min-duration">>; K =:= <<"max-duration">> -> 0;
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

predicate(K, V, P, _) when K =:= <<"since">>; K =:= <<"until">>;
        K =:= <<"min-duration">>; K =:= <<"max-duration">> ->
    valid(is_integer(V) andalso V >= 0 andalso V =< ?MAX),
    P#{K => V};
predicate(<<"not-", K/binary>>, V, P = #{exclude := X}, Fields) ->
    P#{exclude := values(K, V, Fields) ++ X};
predicate(<<"all-tag">>, V, P = #{groups := G}, Fields) ->
    P#{groups := [[K] || K <- values(<<"tag">>, V, Fields)] ++ G};
predicate(K, V, P = #{groups := G}, Fields) ->
    P#{groups := [values(K, V, Fields) | G]}.

values(K, V, Fields) ->
    valid(lists:member(K, Fields)),
    List = case is_list(V) of true -> V; false -> [V] end,
    valid(List =/= []),
    lists:usort([exact(K, Item) || Item <- List]).

exact(K, N) when is_integer(N), N >= 0, N =< ?MAX ->
    exact(K, hb_util:bin(N));
exact(K, V) ->
    valid(scalar(V, 128) =/= <<>>),
    Key = dev_search_index_text:filter(K, V),
    valid(byte_size(Key) =< 129 orelse binary:first(Key) =:= $f),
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

%% @doc Dictionary order is byte order. The key encoding is internal to
%% the store. An overfull prefix is never silently truncated.
expand(P = #{prefix := Prefix, groups := G}, Stores) ->
    Terms = lists:usort(lists:append([dictionary(C, Prefix) || C <- Stores])),
    length(Terms) =< 128 orelse throw('budget-exceeded'),
    P#{groups := [Terms | G]};
expand(P, _) -> P.

dictionary(Ctx, Prefix) ->
    Start = binary:encode_hex(Prefix),
    Keys = dev_search_index_query:list(Ctx, dev_search_index_block:path(<<"s2/words">>), Start, 129),
    [<<$w, (binary:decode_hex(K))/binary>> || K <- Keys, string:prefix(K, Start) =/= nomatch].

simple(#{groups := G, exclude := X, sort := S} = P) ->
    (S =:= <<"relevance">> orelse S =:= <<"newest">>) andalso
        X =:= [] andalso lists:all(fun(L) -> length(L) =:= 1 end, G) andalso
        not maps:get(timed, P) andalso not maps:is_key(phrase, P) andalso
        not maps:is_key(<<"min-duration">>, P) andalso not maps:is_key(<<"max-duration">>, P).

matches(#{groups := Groups, exclude := Exclude}, Terms) ->
    Has = fun(K) -> is_map_key(K, Terms) end,
    lists:all(fun(G) -> lists:any(Has, G) end, Groups) andalso not lists:any(Has, Exclude).

score(Weights, Terms) ->
    lists:sum([Q * (1 + I) || {K, Q} <- Weights, Q > 0, {ok, I} <- [maps:find(K, Terms)]]).

%% @doc One ordering key for cursors, merging and bounded heaps.
order(<<"oldest">>, _, Time, _) -> Time;
order(<<"amount-desc">>, _, _, Amount) -> -Amount;
order(<<"amount-asc">>, _, _, Amount) -> Amount;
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
