%%% @doc Exhaustive scorer over the input to inversion. The reference
%%% neither reads posting lists nor uses the query parser or ranker.
%%% Group rows with identical query evidence, keeping their first forty
%%% locators. No member after these can appear on the first two pages.
-module(search_reference).
-export([run/0]).

run() ->
    Mode = os:getenv("CORPUS"),
    {N, Source} = case Mode of
        "real" -> search_sample:real(100000);
        "all" -> search_sample:real(all);
        _ -> search_generate:source(list_to_integer(Mode))
    end,
    Keys = lists:usort(lists:append([K || {_, K, _} <- predicates()])),
    Keep = maps:from_keys(Keys, true),
    {Counts, Groups} = scan(N, Source, Keep, 0, #{}, #{}),
    io:format("checked ~s rows ~p frequencies ~p~n", [Mode, N, Counts]),
    lists:foreach(
        fun({Label, Terms, Kind}) ->
            Results = lists:append([
                [
                    {-weighted(Sig, Kind, Counts, N), T, ID}
                ||
                    {T, ID} <- Rows
                ]
            ||
                {{Case, Sig}, {_, Rows}} <- maps:to_list(Groups),
                Label =:= Case
            ]),
            Hits = lists:sublist(lists:sort(Results), 40),
            report(Label, 1, lists:sublist(Hits, 20), Terms),
            report(Label, 2, lists:sublist(Hits, 21, 20), Terms)
        end,
        predicates()
    ).

predicates() ->
    [
        {common, [<<"wlegacy">>], rank},
        {pair, [<<"wlegacy">>, <<"wstream">>], rank},
        {rare, [<<"wlegacy">>, <<"wphotosynthesis">>], rank},
        {disjoint, [<<"wopinions">>, <<"wpor">>], rank},
        {dense, [<<"wleftquartile">>, <<"wrightquartile">>], rank},
        {channel, [<<"c9ea16359beea98e6b69a1e61893c46f04e8c5d9f">>], newest},
        {tag, [<<"gmusic">>], newest},
        {filtered, [<<"wmusic">>, <<"tstream">>], rank},
        {newest, [<<"wmusic">>], newest}
    ].

scan(N, _, _, N, Counts, Acc) -> {Counts, Acc};
scan(N, Source, Keep, I, Counts, Acc) ->
    Size = min(1024, N - I),
    Rows = Source(I, Size),
    {Next, Groups} = lists:foldl(
        fun({Time, ID, Terms}, {C, G}) ->
            Fields = maps:from_list([{K, V} || {K, V} <- Terms, is_map_key(K, Keep)]),
            Updated = maps:fold(
                fun(K, _, A) -> A#{ K => 1 + maps:get(K, A, 0) } end,
                C, Fields
            ),
            {Updated, collect(predicates(), Fields, {Time, ID}, G)}
        end,
        {Counts, Acc}, Rows
    ),
    case I rem 1048576 of 0 -> io:format("rows ~p~n", [I]); _ -> ok end,
    scan(N, Source, Keep, I + Size, Next, Groups).

collect([], _, _, A) -> A;
collect([{Name, Terms, _} | Rest], Fields, Row, Acc) ->
    Sig = maps:with(Terms, Fields),
    K = {Name, Sig},
    New = case map_size(Sig) =:= length(Terms) of
        false -> Acc;
        true ->
            case maps:get(K, Acc, {0, []}) of
                {40, _} -> Acc;
                {Count, L} -> Acc#{ K => {Count + 1, [Row | L]} }
            end
    end,
    collect(Rest, Fields, Row, New).

weighted(_, newest, _, _) -> 0;
weighted(Sig, rank, Counts, N) ->
    lists:sum([
        (Impact + 1) * max(1, round(256 * math:log((2 * N + 2) / (2 * DF + 1))))
    ||
        {Key = <<$w, _/binary>>, Impact} <- maps:to_list(Sig),
        DF <- [maps:get(Key, Counts)]
    ]).

report(Label, Page, Hits, _) ->
    IDs = [ID || {_, _, ID} <- Hits],
    Scores = [-S || {S, _, _} <- Hits],
    Hash = hb_util:encode(crypto:hash(sha256, term_to_binary({IDs, Scores}))),
    io:format("reference|~p|~p|~p|~s~n", [Label, Page, length(IDs), Hash]).
