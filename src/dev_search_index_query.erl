%%% @doc A query owns one bounded read budget across all participating
%%% stores. Frozen document frequencies give every segment the same
%%% fixed-point inverse document weights, including the writable tail.
-module(dev_search_index_query).
-export([run/2, read/2, required/2, page/3, charge/2]).

%% @doc Reject malformed inputs before touching a store. Return no hits
%% when the query cannot prove a full page.
run(Req, Opts) ->
    try
        {Keys, Sort, Limit, Cursor} = parse(Req),
        case Keys of
            [] -> response([], Limit, <<>>);
            _ -> search(Keys, Sort, Limit, Cursor, Opts)
        end
    catch
        throw:'invalid-query' -> failure(400, <<"invalid-query">>);
        throw:'budget-exceeded' -> failure(422, <<"query-budget-exceeded">>);
        throw:'unavailable' -> failure(503, <<"index-unavailable">>)
    end.

failure(Status, Reason) ->
    {error, #{ <<"status">> => Status, <<"body">> => Reason }}.

%% @doc One exact predicate per field. No implicit interpretation of
%% offsets, expressions, or an unsupported sort. Parameters must be
%% scalars. Loading a linked parameter would escape the store budget.
parse(Req) ->
    Q = maps:get(<<"q">>, Req, <<>>),
    valid(is_binary(Q) andalso byte_size(Q) =< 2048),
    valid(unicode:characters_to_binary(Q) =:= Q),
    Words = dev_search_index_text:split(Q),
    valid(length(Words) =< 16),
    valid(not maps:is_key(<<"offset">>, Req) andalso not maps:is_key(<<"filter">>, Req)),
    Fields = [<<"channel">>, <<"tag">>, <<"type">>, <<"signer">>],
    Filters = [
        exact(K, V)
    ||
        K <- Fields,
        {ok, V} <- [maps:find(K, Req)]
    ],
    Terms =
        case {Q, Words} of
            {<<>>, []} -> Filters;
            {_, []} -> [];
            _ -> Filters ++ lists:usort([<<$w, W/binary>> || W <- Words])
        end,
    Default = case Words of [] -> <<"newest">>; _ -> <<"relevance">> end,
    Sort = maps:get(<<"sort">>, Req, Default),
    valid(Sort =:= <<"newest">> orelse Sort =:= <<"relevance">>),
    Limit = limit(maps:get(<<"limit">>, Req, 20)),
    Cursor = maps:get(<<"cursor">>, Req, <<>>),
    valid(is_binary(Cursor) andalso byte_size(Cursor) =< 192),
    valid(Cursor =:= <<>> orelse Terms =/= []),
    {Terms, Sort, Limit, Cursor}.

exact(K, V) ->
    valid(is_binary(V) andalso byte_size(V) > 0 andalso byte_size(V) =< 128),
    valid(unicode:characters_to_binary(V) =:= V),
    Key = dev_search_index_text:filter(K, V),
    valid(byte_size(Key) =< 129),
    Key.

limit(N) when is_integer(N), N >= 1, N =< 100 -> N;
limit(B) when is_binary(B), byte_size(B) =< 3 ->
    try limit(hb_util:int(B)) catch error:_ -> throw('invalid-query') end;
limit(_) -> throw('invalid-query').

valid(true) -> ok;
valid(false) -> throw('invalid-query').

%% @doc Every configured segment must be present and complete. Never
%% combine unrelated stores through the store manager's fallback path.
search(Keys, Sort, Limit, Cursor, Opts) ->
    Budget = atomics:new(3, []),
    Calls = hb_opts:get(<<"search-index-max-calls">>, 16384, Opts),
    atomics:put(Budget, 1, min(16384, hb_util:int(Calls))),
    atomics:put(Budget, 2, 96 * 1024 * 1024),
    atomics:put(Budget, 3, 16000000),
    Stores = hb_opts:get(<<"search-index-segments">>, [], Opts),
    length(Stores) =< 16 orelse throw('unavailable'),
    Frozen = [open({S, Budget, Opts}, Keys) || S <- Stores],
    Generations = [ID || {_, ID, _, _} <- Frozen],
    Digest = crypto:hash(sha256, term_to_binary({Keys, Sort, Generations})),
    Cut = cursor(Cursor, Digest),
    Weights = [{K, weight(K, Sort, Frozen)} || K <- Keys],
    StaticHits = [
        segment(F, Weights, Limit, Cut) || F <- Frozen
    ],
    LiveHits = [
        dev_search_index_live:search({S, Budget, Opts}, Weights, Limit, Cut)
    ||
        S <- dev_search_index_live:stores(Opts)
    ],
    Hits = lists:usort(lists:append(StaticHits ++ LiveHits)),
    response(lists:sublist(Hits, Limit), Limit, Digest).

open(Ctx, Keys) ->
    case required(Ctx, <<"s1/state">>) of
        <<1, Count:32, ID:16/binary>> ->
            Roots = maps:from_list([{K, root(Ctx, K)} || K <- Keys]),
            {Count, ID, Ctx, Roots};
        _ -> throw('unavailable')
    end.

root(Ctx, K) ->
    case read(Ctx, dev_search_index_block:term(K)) of
        missing -> {0, []};
        Bin -> dev_search_index_block:root(Bin)
    end.

%% @doc Positive, smoothed IDF with one constant reference population.
weight(<<$w, _/binary>> = K, <<"relevance">>, Frozen) ->
    N = lists:sum([Count || {Count, _, _, _} <- Frozen]),
    DF = lists:sum([element(1, maps:get(K, Roots)) || {_, _, _, Roots} <- Frozen]),
    max(1, round(256 * math:log((N + 1) / (DF + 0.5))));
weight(_, _, _) -> 0.

segment({Count, _, Ctx, Roots}, Weights, Limit, Cut) ->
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
response(Hits, Limit, Digest) ->
    IDs = [ID || {_, _, ID} <- Hits],
    Scores = [-Score || {Score, _, _} <- Hits],
    Page = #{ <<"ids">> => IDs, <<"scores">> => Scores },
    case length(Hits) =:= Limit of
        false -> {ok, Page};
        true ->
            {S, T, Last} = lists:last(Hits),
            Data = <<Digest/binary, (-S):32, (-T):48, Last/binary>>,
            {ok, Page#{ <<"cursor">> => hb_util:encode(Data) }}
    end.

cursor(<<>>, _) -> none;
cursor(B, Digest) ->
    case hb_util:safe_decode(B) of
        {ok, Data = <<Digest:32/binary, Score:32, Time:48, ID/binary>>}
                when byte_size(ID) >= 1, byte_size(ID) =< 96 ->
            valid(hb_util:encode(Data) =:= B),
            {-Score, -Time, ID};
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

page({Store, Budget, Opts}, Group, From) ->
    spend(Budget, 1, 1),
    Req = #{ <<"list">> => Group, <<"from">> => From, <<"limit">> => 128 },
    case hb_store:list(Store, Req, Opts) of
        {ok, Rows} -> spend(Budget, 2, length(Rows) * 58), Rows;
        {error, not_found} -> [];
        _ -> throw('unavailable')
    end.

charge(Budget, N) -> spend(Budget, 3, N).

spend(Budget, Counter, N) ->
    atomics:sub_get(Budget, Counter, N) >= 0 orelse throw('budget-exceeded').
