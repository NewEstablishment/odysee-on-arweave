%%% @doc The writable tail. A posting is an ordered candidate. Its
%%% document's vector, written last, is the publication record. Losing
%%% the writer between the two writes leaves invisible candidates.
-module(dev_search_index_live).
-export([write/4, search/2, stores/1, publish/6]).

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
            ok = publish(Store, T, ID, Vector, {-1, 0, <<>>}, Opts)
        end,
        IDs
    ),
    {ok, Req}.

%% @doc One key per term and one small, independently readable vector.
publish(_, _, _, Terms, _, _) when map_size(Terms) =:= 0 -> ok;
publish(Store, T, ID, Terms, Details, Opts) ->
    Row = row(T, ID),
    Postings = maps:from_list([
        {<<(group(Key))/binary, "/", Row/binary>>, <<>>}
    ||
        Key <- maps:keys(Terms)
    ]),
    Index = case maps:is_key(<<"search-index-fields">>, Opts) of
        true ->
            maps:merge(Postings, maps:from_list([
                {dev_search_index_build:word(W), <<>>} || <<$w, W/binary>> <- maps:keys(Terms)
            ]));
        false -> Postings
    end,
    Vector = term_to_binary({Terms, Details}),
    maybe
        ok ?= hb_store:write(Store, Index, Opts),
        ok ?= hb_store:write(Store, #{ record_key(Row) => Vector }, Opts)
    end.

group(Key) -> <<"s1/live/", (hb_util:encode(Key))/binary>>.
record_key(Row) -> <<"s1/r/", Row/binary>>.

%% @doc A fixed-width decimal prefix orders the keys newest first.
row(T, ID) ->
    Prefix = integer_to_binary(999999999999999 - T),
    <<Prefix/binary, ID/binary>>.

%% @doc Search one required group in its entirety. Each union member is
%% in time order and shares the same top K. Other conditions are checked
%% on the publication record before a candidate can displace a result.
search(Ctx, P = #{groups := Groups}) ->
    {_, Driver} = lists:min([{priority(G), G} || G <- Groups]),
    Start = case P of
        #{sort := <<"newest">>, cut := {_, T, ID}} -> row(-T, ID);
        _ -> <<>>
    end,
    Top = lists:foldl(
        fun(K, A) -> scan(Ctx, group(K), Start, P, A) end,
        gb_sets:empty(), Driver
    ),
    gb_sets:to_list(Top).

priority([]) -> 0;
priority([<<Kind, _/binary>> | _]) when Kind =:= $c; Kind =:= $s; Kind =:= $g -> 1;
priority([<<$w, _/binary>> | _]) -> 2;
priority(_) -> 3.

scan(Ctx, Group, Start, P, Top) ->
    Rows = dev_search_index_query:page(Ctx, Group, Start),
    dev_search_index_query:charge(element(2, Ctx), length(Rows)),
    case collect(Rows, Ctx, P, Top) of
        {more, Next} when length(Rows) =:= 128 ->
            scan(Ctx, Group, <<(lists:last(Rows))/binary, 0>>, P, Next);
        {_, Next} -> Next
    end.

collect([], _, _, Top) -> {more, Top};
collect([Row = <<Time:15/binary, ID/binary>> | Rest], Ctx, P, Top) ->
    T = 999999999999999 - hb_util:int(Time),
    case done(T, ID, P, Top) of
        true -> {stop, Top};
        false ->
            Next = case dev_search_index_select:time(T, P) of
                false -> Top;
                true -> candidate(Ctx, Row, T, ID, P, Top)
            end,
            collect(Rest, Ctx, P, Next)
    end.

done(T, ID, #{sort := <<"newest">>, limit := K}, Top) ->
    gb_sets:size(Top) =:= K andalso {0, -T, ID} >= gb_sets:largest(Top);
done(_, _, _, _) -> false.

candidate(Ctx, Row, T, ID, P = #{sort := Sort, weights := Weights}, Top) ->
    case dev_search_index_query:read(Ctx, record_key(Row)) of
        missing -> Top;
        Bin ->
            {Vector, {D, A, Text}} = binary_to_term(Bin, [safe]),
            Score = dev_search_index_plan:score(Weights, Vector),
            Hit = {dev_search_index_plan:order(Sort, Score, T, A), -T, ID},
            dev_search_index_plan:keep(Hit, P, Top, fun() ->
                dev_search_index_plan:matches(P, Vector) andalso
                    dev_search_index_select:duration(D, P) andalso
                    dev_search_index_select:phrase(Text, P)
            end)
    end.
