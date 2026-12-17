%%% @doc Parse a bounded query into positive disjunctions, negative terms
%%% and bounds on the index order. No parameter may resolve a link or run a
%%% device.
-module(dev_search_index_plan).
-export([parse/1, keys/1, expand/3, matches/2, score/2, order/3, keep/4, simple/1]).

-define(MAX, 281474976710655).

%% @doc Validate the whole request before looking up a word. `where'
%% and `not' map any key to one value or a list of values. `any' is one
%% such object or a list of them, and each object needs one of its pairs.
%% Share one value limit.
parse(Req) ->
    Q = scalar(maps:get(<<"q">>, Req, <<>>), 2048),
    Words = dev_search_index_text:split(Q),
    valid(length(Words) =< 16),
    Default = case Words of [] -> <<"newest">>; _ -> <<"relevance">> end,
    Sort = maps:get(<<"sort">>, Req, Default),
    valid(lists:member(Sort, [<<"relevance">>, <<"newest">>, <<"oldest">>])),
    Mode = maps:get(<<"mode">>, Req, <<"all">>),
    valid(lists:member(Mode, [<<"all">>, <<"any">>, <<"phrase">>, <<"prefix">>])),
    valid(Mode =:= <<"all">> orelse Words =/= []),
    Where = object(maps:get(<<"where">>, Req, #{})),
    Not = object(maps:get(<<"not">>, Req, #{})),
    Any = objects(maps:get(<<"any">>, Req, [])),
    Signer = maps:with([<<"signer">>], Req),
    [valid(is_binary(V)) || V <- maps:values(Signer)],
    valid(not lists:any(fun(O) -> maps:is_key(<<"signer">>, O) end, [Where | Any])),
    Args = maps:merge(Where, Signer),
    Counts = [count(V) || O <- [Args, Not | Any], V <- maps:values(O)],
    valid(lists:sum(Counts) =< 2048),
    Positive = maps:fold(
        fun(K, V, P = #{groups := G}) -> P#{groups := [values(K, V) | G]} end,
        #{
            groups => [lists:usort(lists:append([values(K, V) || K := V <- O])) || O <- Any],
            exclude => [],
            sort => Sort,
            mode => Mode
        },
        Args
    ),
    Plan = maps:fold(
        fun(K, V, P = #{exclude := X}) -> P#{exclude := values(K, V) ++ X} end,
        Positive, Not
    ),
    Bounds = maps:map(fun(_, V) -> bound(V) end, maps:with([<<"since">>, <<"until">>], Req)),
    P = (maps:merge(Plan, Bounds))#{
        timed => map_size(Bounds) > 0,
        limit => limit(maps:get(<<"limit">>, Req, 20))
    },
    Terms = [<<$w, W/binary>> || W <- Words],
    Query = case {Q, Terms} of
        {<<>>, []} when map_size(Args) + map_size(Not) + map_size(Bounds) > 0,
                map_get(groups, P) =:= [] ->
            P#{groups := [[<<"*">>]]};
        {<<>>, []} -> P;
        {_, []} -> P#{groups := []};
        _ -> words(Mode, Terms, P)
    end,
    Cursor = scalar(maps:get(<<"cursor">>, Req, <<>>), 192),
    valid(Cursor =:= <<>> orelse maps:get(groups, Query) =/= [] orelse
        maps:is_key(prefix, Query)),
    {Query, Cursor}.

%% @doc A JSON text in a query string, or a map in a structured body.
object(M) when is_map(M) ->
    valid(map_size(M) =< 64),
    M;
object(B) -> object(decode(scalar(B, 128 * 1024))).

objects(L) when is_list(L) ->
    valid(length(L) =< 64),
    Objects = [object(X) || X <- L],
    valid(not lists:member(#{}, Objects)),
    Objects;
objects(M) when is_map(M) -> objects([M]);
objects(B) -> objects(decode(scalar(B, 128 * 1024))).

count(L) when is_list(L) -> length(L);
count(_) -> 1.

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

bound(V) when is_binary(V) ->
    case hb_util:safe_int(V) of
        {ok, N} -> bound(N);
        {error, invalid} -> throw('invalid-query')
    end;
bound(V) ->
    valid(is_integer(V) andalso V >= 0 andalso V =< ?MAX),
    V.

values(K, V) ->
    valid(scalar(K, 128) =/= <<>> andalso dev_search_index_text:public(K)),
    List = case is_list(V) of true -> V; false -> [V] end,
    valid(List =/= []),
    lists:usort([exact(K, Item) || Item <- List]).

exact(K, N) when is_integer(N), abs(N) < 1 bsl 64; is_float(N); is_boolean(N) ->
    exact(K, hb_util:bin(N));
exact(K, V) ->
    valid(scalar(V, 64) =/= <<>>),
    Term = dev_search_index_text:filter(K, V),
    valid(Term =/= none),
    Term.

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
        not maps:get(timed, P) andalso not maps:is_key(phrase, P).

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
order(<<"oldest">>, _, Time) -> Time;
order(_, Score, _) -> -Score.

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
