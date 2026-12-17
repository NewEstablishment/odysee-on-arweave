%%% @doc The writable tail. A posting is an ordered candidate. Its
%%% document's vector, written last, is the publication record. Losing
%%% the writer between the two writes leaves invisible candidates. Each
%%% committed message the cache-write hook hands over is indexed once, at
%%% the time it is first indexed: under its signed IDs, or under its other
%%% commitment IDs if no commitment names a committer.
-module(dev_search_index_live).
-export([write/3, search/2, stores/1, publish/6]).

stores(Opts) ->
    case hb_opts:get(<<"search-index-store">>, [], Opts) of
        Store when is_map(Store) -> [Store];
        List -> List
    end.

%% @doc No counters or shared posting blocks on the concurrent write path.
write([], Req, _) -> {ok, Req};
write([Store], Req, NodeOpts) ->
    Opts = local(NodeOpts),
    Body = hb_private:reset(hb_maps:get(<<"body">>, Req, #{}, Opts)),
    Proofs = case is_map(Body) of
        true -> hb_maps:get(<<"commitments">>, Body, #{}, Opts);
        false -> #{}
    end,
    case [ID || ID <- ids(Req, Opts), is_map_key(ID, Proofs)] of
        [] -> ok;
        IDs ->
            Msg = hb_message:convert(Body, <<"structured@1.0">>, tabm, Opts),
            {Terms, Text} = dev_search_index_text:project(Msg, Opts),
            lists:foreach(
                fun(ID) ->
                    Proof = hb_maps:get(ID, Proofs, #{}, Opts),
                    Owner = hb_maps:get(<<"committer">>, Proof, undefined, Opts),
                    index(Store, ID, dev_search_index_text:signer(Owner, Terms), Text, Opts)
                end,
                IDs
            )
    end,
    {ok, Req}.

%% @doc A message is named by its own commitments. A part of a message that
%% the cache writes separately has none, and is not a document of its own.
ids(Req, Opts) ->
    case hb_maps:get(<<"signed-ids">>, Req, [], Opts) of
        [] -> hb_maps:get(<<"unsigned-ids">>, Req, [], Opts);
        Signed -> Signed
    end.

%% @doc Restrict both implicit and explicit store options before decoding
%% the hook body. A missing local reference cannot fall through to a peer.
local(Opts) ->
    Stores = hb_opts:get(store, [], Opts),
    List = case is_list(Stores) of true -> Stores; false -> [Stores] end,
    Opts#{
        <<"store">> => hb_store:scope(List, local),
        <<"match-index">> => false,
        <<"access-remote-cache-for-client">> => false
    }.

%% @doc A message written again keeps its first place in the order. The
%% place is recorded before the postings, so a later write completes an
%% index that was cut short at the same place.
index(Store, ID, Terms, Text, Opts) ->
    Seen = dev_search_index_block:path(<<"s1/i/", (hb_util:encode(ID))/binary>>),
    T = case hb_store:read(Store, Seen, Opts) of
        {ok, First} -> hb_util:int(First);
        _ ->
            Now = os:system_time(second),
            ok = hb_store:write(Store, #{ Seen => hb_util:bin(Now) }, Opts),
            Now
    end,
    case hb_store:read(Store, record_key(row(T, ID)), Opts) of
        {ok, _} -> ok;
        _ -> publish(Store, T, ID, Terms, Text, Opts)
    end.

%% @doc One time key per term, one impact key per word and one
%% independently readable vector. The word list never owns visibility.
publish(_, _, _, Terms, _, _) when map_size(Terms) =:= 0 -> ok;
publish(Store, T, ID, Terms, Text, Opts) ->
    Row = row(T, ID),
    Chronological = maps:from_list([
        {<<(group(Key))/binary, "/", Row/binary>>, <<>>}
    ||
        Key <- maps:keys(Terms)
    ]),
    Postings = maps:fold(
        fun
            (<<$w, _/binary>> = K, Impact, Acc) ->
                Key = <<(ranked(K))/binary, "/", ($3 - Impact), Row/binary>>,
                Acc#{Key => <<>>};
            (_, _, Acc) -> Acc
        end,
        Chronological, Terms
    ),
    Index = maps:merge(Postings, maps:from_list([
        {dev_search_index_build:word(W), <<>>} || <<$w, W/binary>> <- maps:keys(Terms)
    ])),
    Vector = term_to_binary({Terms, Text}, [deterministic]),
    maybe
        ok ?= hb_store:write(Store, Index, Opts),
        ok ?= hb_store:write(Store, #{ record_key(Row) => Vector }, Opts)
    end.

ranked(Key) -> dev_search_index_block:path(<<"s2/i/", (hb_util:encode(Key))/binary>>).
group(Key) -> dev_search_index_block:path(<<"s1/live/", (hb_util:encode(Key))/binary>>).
record_key(Row) -> dev_search_index_block:path(<<"s1/r/", Row/binary>>).

%% @doc A fixed-width decimal prefix orders the keys newest first.
row(T, ID) ->
    Prefix = hb_util:bin(999999999999999 - T),
    <<Prefix/binary, ID/binary>>.

%% @doc A single required group covers every possible result. Prefer
%% a required word over a list that may contain every row.
search(Ctx, P = #{groups := Groups, weights := Weights}) ->
    Weight = maps:from_list(Weights),
    {_, _, Driver} = lists:min([{priority(G), -maps:get(hd(G), Weight), G} || G <- Groups]),
    Start = case P of
        #{sort := <<"newest">>, cut := {_, T, ID}} -> row(-T, ID);
        _ -> <<>>
    end,
    Max = dev_search_index_plan:score(P, [{K, 4 * W} || {K, W} <- Weights]),
    Alternatives = maps:get(completions, P, #{}),
    Top = lists:foldl(
        fun(K, A) ->
            % A disjunction visits every matching word at its own impact.
            % A required singleton inside it can miss a better alternative.
            case maps:get(K, Weight) of
                0 -> scan(Ctx, group(K), Start, P, A);
                _ when length(Driver) =:= 1, map_size(Alternatives) > 1,
                        is_map_key(K, Alternatives) ->
                    scan(Ctx, group(K), Start, P, A);
                W -> scan(Ctx, ranked(K), <<>>, P#{impact => {Max, W}}, A)
            end
        end,
        gb_sets:empty(), Driver
    ),
    gb_sets:to_list(Top).

priority([<<$w, _/binary>>]) -> 1;
priority([<<$f, _/binary>>]) -> 2;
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
collect([Key | Rest], Ctx, P, Top) ->
    {Row, Best} = bound(Key, P),
    <<Time:15/binary, ID/binary>> = Row,
    T = 999999999999999 - hb_util:int(Time),
    case Best =/= none andalso gb_sets:size(Top) =:= maps:get(limit, P)
            andalso {Best, -T, ID} >= gb_sets:largest(Top) of
        true -> {stop, Top};
        false ->
            Next = case dev_search_index_select:time(T, P) of
                false -> Top;
                true -> candidate(Ctx, Row, T, ID, P, Top)
            end,
            collect(Rest, Ctx, P, Next)
    end.

%% @doc Unseen postings cannot improve this impact. Give every other
%% word its maximum. Within one impact the order is already the tie-break.
bound(<<Loss, Row/binary>>, #{impact := {Max, W}}) -> {Row, (Loss - $0) * W - Max};
bound(Row, #{sort := <<"newest">>}) -> {Row, 0};
bound(Row, _) -> {Row, none}.

%% @doc A posting without its vector is unpublished. Only candidates
%% that can enter the page need the phrase check.
candidate(Ctx, Row, T, ID, P = #{sort := Sort, weights := Weights}, Top) ->
    case dev_search_index_query:read(Ctx, record_key(Row)) of
        missing -> Top;
        Bin ->
            {Vector, Text} = binary_to_term(Bin, [safe]),
            Score = dev_search_index_plan:score(P, [
                {K, Q * (1 + I)} || {K, Q} <- Weights, Q > 0, {ok, I} <- [maps:find(K, Vector)]
            ]),
            Hit = {dev_search_index_plan:order(Sort, Score, T), -T, ID},
            dev_search_index_plan:keep(Hit, P, Top, fun() ->
                dev_search_index_plan:matches(P, Vector) andalso
                    dev_search_index_select:phrase(Text, P)
            end)
    end.
