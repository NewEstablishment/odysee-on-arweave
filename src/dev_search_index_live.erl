%%% @doc The writable tail. A posting is an ordered candidate. Its
%%% document's vector, written last, is the publication record. Losing
%%% the writer between the two writes leaves invisible candidates.
-module(dev_search_index_live).
-export([write/4, search/4, stores/1]).

stores(Opts) ->
    case hb_opts:get(<<"search-index-store">>, [], Opts) of
        Store when is_map(Store) -> [Store];
        List -> List
    end.

%% @doc No counters or shared posting blocks on the concurrent write path.
write([], _, Req, _) -> {ok, Req};
write(_, [], Req, _) -> {ok, Req};
write(IDs, [Store], Req, Opts) ->
    Body = hb_private:reset(hb_maps:get(<<"body">>, Req, #{}, Opts)),
    Msg = hb_message:convert(Body, <<"structured@1.0">>, tabm, Opts),
    Terms = dev_search_index_text:document(Msg, hb_store:scope(Opts, local)),
    T = dev_search_index_text:time(maps:get(<<"timestamp">>, Msg, 0)),
    Commitments = hb_maps:get(<<"commitments">>, Body, #{}, Opts),
    lists:foreach(
        fun(ID) ->
            Signer = hb_util:deep_get([ID, <<"committer">>], Commitments, Opts),
            Vector = dev_search_index_text:signer(Signer, Terms),
            ok = publish(Store, row(T, ID), Vector, Opts)
        end,
        IDs
    ),
    {ok, Req}.

%% @doc One key per term and one small, independently readable vector.
publish(_, _, Terms, _) when map_size(Terms) =:= 0 -> ok;
publish(Store, Row, Terms, Opts) ->
    Postings = maps:from_list([
        {<<(group(Key))/binary, "/", Row/binary>>, <<>>}
    ||
        Key <- maps:keys(Terms)
    ]),
    Vector = << <<(byte_size(K)):16, K/binary, I>> || K := I <- Terms >>,
    maybe
        ok ?= hb_store:write(Store, Postings, Opts),
        ok ?= hb_store:write(Store, #{ record_key(Row) => Vector }, Opts)
    end.

group(Key) -> <<"s1/live/", (hb_util:encode(Key))/binary>>.
record_key(Row) -> <<"s1/r/", Row/binary>>.

%% @doc A fixed-width decimal prefix orders the keys newest first.
row(T, ID) ->
    Prefix = integer_to_binary(999999999999999 - T),
    <<Prefix/binary, ID/binary>>.

%% @doc Intersect ordered lists by seek. For a date sort, resume at
%% the cursor and stop as soon as the page is full.
search(Ctx, Terms, Limit, Cut) ->
    Newest = lists:all(fun({_, Q}) -> Q =:= 0 end, Terms),
    Start =
        case {Newest, Cut} of
            {true, {_, T, ID}} -> row(-T, ID);
            _ -> <<>>
        end,
    Streams = [{group(K), []} || {K, _} <- Terms],
    scan(Streams, Start, {Ctx, Terms, Limit, Cut, Newest}, gb_sets:empty()).

scan(Streams, Start, Query = {Ctx, Terms, Limit, Cut, Newest}, Top) ->
    case intersect(Streams, Start, Ctx, []) of
        done -> gb_sets:to_list(Top);
        {seek, Key, Next} -> scan(Next, Key, Query, Top);
        {hit, Row, Next} ->
            Result =
                case hit(Ctx, Row, Terms) of
                    miss -> Top;
                    Hit when Cut =/= none, Hit =< Cut -> Top;
                    Hit -> keep(Hit, Top, Limit)
                end,
            case Newest andalso gb_sets:size(Result) =:= Limit of
                true -> gb_sets:to_list(Result);
                false -> scan(Next, <<Row/binary, 0>>, Query, Result)
            end
    end.

keep(Hit, Hits, Limit) ->
    New = gb_sets:add(Hit, Hits),
    case gb_sets:size(New) > Limit of
        true -> element(2, gb_sets:take_largest(New));
        false -> New
    end.

%% @doc Retain each head until the other streams have caught up.
intersect([], Key, _, Acc) -> {hit, Key, Acc};
intersect([{Group, [K | More]} | Rest], Key, Ctx, Acc) when K < Key ->
    intersect([{Group, More} | Rest], Key, Ctx, Acc);
intersect([{_, [K | _]} | _] = Streams, Key, _, Acc) when K > Key ->
    {seek, K, Streams ++ Acc};
intersect([Stream = {_, [Key | _]} | Rest], Key, Ctx, Acc) ->
    intersect(Rest, Key, Ctx, [Stream | Acc]);
intersect([{Group, []} | Rest], Key, Ctx, Acc) ->
    case dev_search_index_query:page(Ctx, Group, Key) of
        [] -> done;
        Rows -> intersect([{Group, Rows} | Rest], Key, Ctx, Acc)
    end.

%% @doc Require the published vector to match every term, including
%% after replay of a message with newly available local children.
hit(Ctx, Row = <<Time:15/binary, ID/binary>>, Terms) ->
    case dev_search_index_query:read(Ctx, record_key(Row)) of
        missing -> miss;
        Bin ->
            Vector = maps:from_list([{K, I} || <<N:16, K:N/binary, I>> <= Bin]),
            case lists:all(fun({K, _}) -> is_map_key(K, Vector) end, Terms) of
                false -> miss;
                true ->
                    Score = lists:sum([
                        Q * (1 + maps:get(K, Vector)) || {K, Q} <- Terms
                    ]),
                    {-Score, hb_util:int(Time) - 999999999999999, ID}
            end
    end.
