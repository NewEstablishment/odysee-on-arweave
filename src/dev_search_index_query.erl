%%% @doc A query owns one bounded read budget across all participating
%%% stores. Frozen document frequencies give every segment the same
%%% fixed-point inverse document weights, including the writable tail.
-module(dev_search_index_query).
-export([run/2, read/2, required/2, page/3, list/4, charge/2]).

%% @doc Reject malformed inputs before touching a store. Return no hits
%% when the query cannot prove the order of its next page.
run(Req, Opts) ->
    try
        {Plan, Cursor} = dev_search_index_plan:parse(Req),
        case Plan of
            #{groups := [], prefix := _} -> search(Plan, Cursor, Opts);
            #{groups := []} -> response([], Plan, <<>>);
            _ -> search(Plan, Cursor, Opts)
        end
    catch
        throw:'invalid-query' -> failure(400, <<"invalid-query">>);
        throw:'budget-exceeded' -> failure(422, <<"query-budget-exceeded">>);
        throw:'unavailable' -> failure(503, <<"index-unavailable">>)
    end.

failure(Status, Reason) ->
    {error, #{ <<"status">> => Status, <<"body">> => Reason }}.

%% @doc Every configured segment must be present and complete. Never
%% combine unrelated stores through the store manager's fallback path.
search(Plan, Cursor, Opts) ->
    Budget = atomics:new(3, []),
    Calls = hb_opts:get(<<"search-index-max-calls">>, 16384, Opts),
    atomics:put(Budget, 1, min(16384, hb_util:int(Calls))),
    atomics:put(Budget, 2, 96 * 1024 * 1024),
    atomics:put(Budget, 3, 16000000),
    Stores = hb_opts:get(<<"search-index-segments">>, [], Opts),
    length(Stores) =< 16 orelse throw('unavailable'),
    Static = [{S, Budget, Opts} || S <- Stores],
    Live = [{S, Budget, Opts} || S <- dev_search_index_live:stores(Opts)],
    Query = dev_search_index_plan:expand(Plan, Static, Live),
    Keys = dev_search_index_plan:keys(Query),
    Frozen = [open(C, Keys) || C <- Static],
    Generations = [ID || {_, ID, _, _} <- Frozen],
    Scope = {maps:remove(limit, Plan), Generations},
    Digest = crypto:hash(sha256, term_to_binary(Scope, [deterministic])),
    Sort = maps:get(sort, Query),
    Weights = blend(Query, [{K, weight(K, Sort, Frozen)} || K <- Keys]),
    P = Query#{cut => cursor(Cursor, Digest), weights => Weights},
    {Limit, Groups} = case P of
        #{phrase := _, sort := Date} when Date =:= <<"newest">>; Date =:= <<"oldest">> ->
            dated(Frozen, P, live(Live, P));
        _ ->
            StaticHits = [segment(F, P) || F <- Frozen],
            {maps:get(limit, P), StaticHits ++ live(Live, P)}
    end,
    Hits = lists:usort(lists:append(Groups)),
    response(lists:sublist(Hits, Limit), P#{limit := Limit}, Digest).

live(Stores, P) ->
    case lists:member([], maps:get(groups, P)) of
        true -> [];
        false -> [dev_search_index_live:search(C, P) || C <- Stores]
    end.

%% @doc Only the final segment can stop early. Its first N hits and
%% the full pages from every other store prove the merged first N.
dated([], P, Acc) -> {maps:get(limit, P), Acc};
dated([F | Rest], P, Acc) ->
    case segment(F, P) of
        {short, Hits} when Rest =:= [] -> {length(Hits), [Hits | Acc]};
        {short, _} -> throw('budget-exceeded');
        Hits -> dated(Rest, P, [Hits | Acc])
    end.

open(Ctx, Keys) ->
    case required(Ctx, dev_search_index_block:path(<<"s1/state">>)) of
        <<8, Count:32, ID:16/binary>> ->
            Roots = maps:from_list([{K, root(Ctx, K)} || K <- Keys]),
            {Count, ID, Ctx, Roots};
        _ -> throw('unavailable')
    end.

root(Ctx, K) ->
    case read(Ctx, dev_search_index_block:term(K)) of
        missing -> shared(Ctx, K);
        Bin -> dev_search_index_block:root(Bin)
    end.

%% @doc An exact value of a few documents has its root in a shared bucket.
shared(Ctx, <<$f, _/binary>> = K) ->
    {Bucket, Digest} = dev_search_index_block:shared(K),
    case read(Ctx, Bucket) of
        missing -> {0, []};
        Bin -> dev_search_index_block:find(Bin, Digest)
    end;
shared(_, _) -> {0, []}.

%% @doc A rare spelling must not outweigh every common completion.
%% The greatest document frequency gives the least inverse weight.
blend(#{completions := Terms}, Weights) when map_size(Terms) > 0 ->
    W = lists:min([V || {K, V} <- Weights, is_map_key(K, Terms)]),
    [{K, case is_map_key(K, Terms) of true -> W; false -> V end} || {K, V} <- Weights];
blend(_, Weights) -> Weights.

%% @doc Positive, smoothed IDF with one constant reference population.
weight(<<$w, _/binary>> = K, <<"relevance">>, Frozen) ->
    N = lists:sum([Count || {Count, _, _, _} <- Frozen]),
    DF = lists:sum([element(1, maps:get(K, Roots)) || {_, _, _, Roots} <- Frozen]),
    max(1, round(256 * math:log((N + 1) / (DF + 0.5))));
weight(_, _, _) -> 0.

segment({Count, _, Ctx, Roots}, P = #{weights := Weights, limit := Limit, cut := Cut}) ->
    case dev_search_index_plan:simple(P) of
        true -> conjunction(Count, Ctx, Roots, Weights, Limit, Cut);
        false ->
            Read = fun(K) -> root(Ctx, K) end,
            {Plan, Open} = dev_search_index_pairs:open(P, Roots, Read),
            dev_search_index_select:search(Ctx, Count, Open, Plan)
    end.

conjunction(Count, Ctx, Roots, Weights, Limit, Cut) ->
    Streams = [
        {Weight, dev_search_index_block:term(K), Pages}
    ||
        {K, Weight} <- Weights,
        {_, Pages} <- [maps:get(K, Roots)],
        Pages =/= []
    ],
    case length(Streams) =:= length(Weights) of
        true -> dev_search_index_rank:search(Ctx, Count, Streams, Limit, Cut);
        false -> []
    end.

%% @doc Only public immutable locators leave the index. A cursor is a
%% position in a query, never evidence of identity or an access token.
response(Hits, #{limit := Limit, sort := Sort}, Digest) ->
    IDs = [ID || {_, _, ID} <- Hits],
    Scores = case Sort of
        <<"relevance">> -> [-Score || {Score, _, _} <- Hits];
        _ -> lists:duplicate(length(Hits), 0)
    end,
    Page = #{ <<"ids">> => IDs, <<"scores">> => Scores },
    case length(Hits) =:= Limit of
        false -> {ok, Page};
        true ->
            {S, T, Last} = lists:last(Hits),
            Data = <<Digest/binary, S:64/signed, (-T):48, Last/binary>>,
            {ok, Page#{ <<"cursor">> => hb_util:encode(Data) }}
    end.

cursor(<<>>, _) -> none;
cursor(B, Digest) ->
    case hb_util:safe_decode(B) of
        {ok, Data = <<Digest:32/binary, Score:64/signed, Time:48, ID/binary>>}
                when byte_size(ID) >= 1, byte_size(ID) =< 96 ->
            hb_util:encode(Data) =:= B orelse throw('invalid-query'),
            {Score, -Time, ID};
        _ -> throw('invalid-query')
    end.

%% @doc Count every attempted read, including misses. The byte bound
%% applies to data returned by the store. The result limit is separate.
read({Store, Budget, Opts}, Path) ->
    spend(Budget, 1, 1),
    case hb_store:read(Store, Path, Opts) of
        {ok, Value} when is_binary(Value) ->
            spend(Budget, 2, byte_size(Value)),
            Value;
        {error, not_found} -> missing;
        _ -> throw('unavailable')
    end.

required(Ctx, Path) ->
    case read(Ctx, Path) of
        missing -> throw('unavailable');
        Value -> Value
    end.

page(Ctx, Group, From) -> list(Ctx, Group, From, 128).

list({Store, Budget, Opts}, Group, From, Max) ->
    spend(Budget, 1, 1),
    Req = #{ <<"list">> => Group, <<"from">> => From, <<"limit">> => Max },
    case hb_store:list(Store, Req, Opts) of
        {ok, Rows} ->
            spend(Budget, 2, lists:sum([byte_size(Row) || Row <- Rows])),
            Rows;
        {error, not_found} -> [];
        _ -> throw('unavailable')
    end.

charge(Budget, N) -> spend(Budget, 3, N).

spend(Budget, Counter, N) ->
    atomics:sub_get(Budget, Counter, N) >= 0 orelse throw('budget-exceeded').
