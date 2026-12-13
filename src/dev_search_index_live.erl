%%% @doc The writable tail. A posting is an ordered candidate. Its
%%% document's vector, written last, is the publication record. Losing
%%% the writer between the two writes leaves invisible candidates.
-module(dev_search_index_live).
-export([write/4, search/2, stores/1, index/5, publish/6]).

stores(Opts) ->
    case hb_opts:get(<<"search-index-store">>, [], Opts) of
        Store when is_map(Store) -> [Store];
        List -> List
    end.

%% @doc No counters or shared posting blocks on the concurrent write path.
write(_, [], Req, _) -> {ok, Req};
write(IDs, [Store], Req, NodeOpts) ->
    Opts = local(NodeOpts),
    Rules = maps:get(<<"search-index-admit">>, Opts, [#{<<"signed">> => true}]),
    All = case maps:is_key(<<"search-index-admit">>, Opts) of
        true -> IDs ++ hb_maps:get(<<"unsigned-ids">>, Req, [], Opts);
        false -> IDs
    end,
    case All of
        [] -> ok;
        _ ->
            Body = hb_private:reset(hb_maps:get(<<"body">>, Req, #{}, Opts)),
            Msg = hb_message:convert(Body, <<"structured@1.0">>, tabm, Opts),
            Proofs = case is_map(Msg) of
                true -> hb_maps:get(<<"commitments">>, Msg, #{}, Opts);
                false -> #{}
            end,
            lists:foreach(
                fun(ID) ->
                    Proof = hb_maps:get(ID, Proofs, #{}, Opts),
                    admit(Store, ID, Msg, Proof, Rules, Opts)
                end,
                All
            )
    end,
    {ok, Req}.

%% @doc hb_cache verifies the commitments before calling the hook. With
%% an admission rule, select only fields covered by this particular ID.
admit(_, _, _, _, [], _) -> ok;
admit(Store, ID, Msg, Proof, [Rule | Rest], Opts) ->
    Owner = maps:get(<<"committer">>, Proof, undefined),
    Signed = maps:get(<<"signed">>, Rule, false),
    Fields = maps:get(<<"fields">>, Rule, #{}),
    Match = maybe
        true ?= map_size(Proof) > 0,
        true ?= not Signed orelse (is_binary(Owner) andalso Owner =/= <<>>),
        true ?= dev_search_index_document:matches(maps:get(<<"proof">>, Rule, #{}), Proof),
        true ?= dev_search_index_document:matches(Fields, Msg),
        {ok, Selected} = case maps:is_key(<<"search-index-admit">>, Opts) of
            false -> {ok, Msg};
            true -> hb_message:with_only_committed(Msg, #{<<"ids">> => [ID]}, Opts)
        end,
        true ?= dev_search_index_document:matches(Fields, Selected),
        {ok, Selected}
    end,
    case Match of
        false -> admit(Store, ID, Msg, Proof, Rest, Opts);
        {ok, Document} -> apply_rule(Rule, Store, ID, Owner, Document, Opts)
    end.

apply_rule(#{<<"projection">> := Path}, Store, _, Owner, Msg, Opts) ->
    project(Path, Store, Owner, Msg, Opts);
apply_rule(#{<<"map">> := _} = Rule, Store, ID, Owner, Msg, Opts) ->
    dev_search_index_document:write(Rule, Store, ID, Owner, Msg, Opts);
apply_rule(_, Store, ID, Owner, Msg, Opts) ->
    index(Store, ID, Owner, Msg, Opts).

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

%% @doc Only the operator chooses the path. Resolve it as a pure function
%% of the fields covered by the admitted commitment, without cache writes.
project(Path, Store, Owner, Msg, Opts) ->
    Req = #{<<"path">> => Path, <<"body">> => maps:remove(<<"commitments">>, Msg)},
    maybe
        {ok, #{<<"locator">> := ID} = Doc} ?=
            hb_ao:resolve(Req, Opts#{<<"resolve-mode">> => raw}),
        true ?= is_binary(ID) andalso byte_size(ID) > 0 andalso byte_size(ID) =< 96,
        nomatch ?= binary:match(ID, [<<"/">>, <<0>>]),
        true ?= lists:all(
            fun(S) ->
                hb_store:scope([S], local) =:= [S] andalso
                    dev_search_index_column:absent(S, ID, Opts)
            end,
            maps:get(<<"search-index-segments">>, Opts, [])
        ),
        index(Store, ID, Owner, maps:remove(<<"locator">>, Doc), Opts)
    end.

index(Store, ID, Owner, Msg, Opts) ->
    {Terms, Details} = case maps:is_key(<<"search-index-fields">>, Opts) of
        false -> {dev_search_index_text:document(Msg, Opts), {-1, 0, <<>>}};
        true -> dev_search_index_text:project(Msg, Opts)
    end,
    T = dev_search_index_text:time(maps:get(<<"timestamp">>, Msg, 0)),
    ok = publish(Store, T, ID, dev_search_index_text:signer(Owner, Terms), Details, Opts).

%% @doc One time key per term, one impact key per word and one
%% independently readable vector. The word list never owns visibility.
publish(_, _, _, Terms, _, _) when map_size(Terms) =:= 0 -> ok;
publish(Store, T, ID, Terms, Details, Opts) ->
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

ranked(Key) -> dev_search_index_block:path(<<"s2/i/", (hb_util:encode(Key))/binary>>).
group(Key) -> dev_search_index_block:path(<<"s1/live/", (hb_util:encode(Key))/binary>>).
record_key(Row) -> dev_search_index_block:path(<<"s1/r/", Row/binary>>).

%% @doc A fixed-width decimal prefix orders the keys newest first.
row(T, ID) ->
    Prefix = hb_util:bin(999999999999999 - T),
    <<Prefix/binary, ID/binary>>.

%% @doc A single required group covers every possible result. Prefer
%% selective fields, then the highest-weight word. Group members share K.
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
%% that can enter the page need phrase, revision and withdrawal checks.
candidate(Ctx, Row, T, ID, P = #{sort := Sort, weights := Weights}, Top) ->
    case dev_search_index_query:read(Ctx, record_key(Row)) of
        missing -> Top;
        Bin ->
            {Vector, Details} = binary_to_term(Bin, [safe]),
            {D, A, Text, Root} = case Details of
                {Duration, Amount, Words} -> {Duration, Amount, Words, none};
                _ -> Details
            end,
            Score = dev_search_index_plan:score(P, [
                {K, Q * (1 + I)} || {K, Q} <- Weights, Q > 0, {ok, I} <- [maps:find(K, Vector)]
            ]),
            Hit = {dev_search_index_plan:order(Sort, Score, T, A), -T, ID},
            dev_search_index_plan:keep(Hit, P, Top, fun() ->
                dev_search_index_plan:matches(P, Vector) andalso
                    dev_search_index_select:duration(D, P) andalso
                    dev_search_index_select:phrase(Text, P) andalso
                    dev_search_index_versions:current(Ctx, Root, ID) andalso
                    dev_search_index_versions:visible(dev_search_index_versions:overlay(Ctx), ID)
            end)
    end.
