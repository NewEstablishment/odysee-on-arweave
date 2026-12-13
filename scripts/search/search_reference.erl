%%% @doc Exhaustive, parallel scan of the input to inversion. The reference
%%% has no posting, query-plan, scoring or cursor code in common with the
%%% engine. Retain all sampled walks and up to forty rows per equal score
%%% signature for the first two pages of each high-frequency query.
-module(search_reference).
-export([run/0, check/0]).

run() ->
    Mode = os:getenv("CORPUS"),
    {N, Source} = case Mode of
        "real" -> search_sample:real(100000);
        "all" -> search_sample:real(all);
        _ -> search_generate:source(list_to_integer(Mode))
    end,
    Keys = maps:from_keys(lists:append([K || {_, K, _} <- predicates()]), true),
    Workers = erlang:system_info(schedulers_online),
    Part = (N + Workers - 1) div Workers,
    Parent = self(),
    Jobs = [
        spawn_monitor(fun() ->
            End = min(N, I + Part),
            Parent ! {self(), scan(End, Source, Keys, I, #{}, #{})}
        end)
    ||
        I <- lists:seq(0, N - 1, Part)
    ],
    {Counts, Groups} = lists:foldl(fun join/2, {#{}, #{}}, Jobs),
    io:format("checked ~s rows ~p frequencies ~p~n", [Mode, N, Counts]),
    Answers = maps:from_list([
        begin
            Results = lists:sort([
                {-weighted(Sig, Kind, Counts, N), T, ID}
            ||
                {{Case, Sig}, {_, Rows}} <- maps:to_list(Groups),
                Label =:= Case,
                {T, ID} <- Rows
            ]),
            case walk(Label) of
                true ->
                    io:format("walk ~p ~p~n", [Label, length(Results)]),
                    {Label, Results};
                false ->
                    report(Label, 1, lists:sublist(Results, 20)),
                    report(Label, 2, lists:sublist(Results, 21, 20)),
                    {Label, lists:sublist(Results, 40)}
            end
        end
    ||
        {Label, _, Kind} <- predicates()
    ]),
    ok = file:write_file(search_corpus:path("answers-" ++ Mode), term_to_binary(Answers)).

join({Pid, Ref}, {F, G}) ->
    receive
        {Pid, {Counts, Groups}} ->
            erlang:demonitor(Ref, [flush]),
            {maps:merge_with(fun(_, A, B) -> A + B end, F, Counts),
                maps:merge_with(fun(_, {I, X}, {J, Y}) -> {I + J, X ++ Y} end, G, Groups)};
        {'DOWN', Ref, process, Pid, Why} -> error(Why)
    end.

-define(A, <<"d1199bc91a39eb9d083168bf98c157a01654960d">>).
-define(B, <<"c3e6a1a2897efea731f179df1d2c7866e5a6dbaa">>).

predicates() ->
    [
        {common, [<<"wthe">>], rank},
        {pair, [<<"wthe">>, <<"wand">>], rank},
        {rare, [<<"wthe">>, <<"wphotosynthesis">>], rank},
        {original, [<<"wlegacy">>], rank},
        {original_pair, [<<"wlegacy">>, <<"wstream">>], rank},
        {original_rare, [<<"wlegacy">>, <<"wphotosynthesis">>], rank},
        {disjoint, [<<"wopinions">>, <<"wpor">>], rank},
        {dense, [<<"wleftquartile">>, <<"wrightquartile">>], rank},
        {channel, [<<"c9ea16359beea98e6b69a1e61893c46f04e8c5d9f">>], newest},
        {tag, [<<"gmusic">>], newest},
        {filtered, [<<"wmusic">>, <<"tstream">>], rank},
        {newest, [<<"wmusic">>], newest},
        {walk_all, [<<"wthe">>, <<"wphotosynthesis">>], rank},
        {walk_any, [<<"wquokka">>, <<"wphotosynthesis">>], any},
        {walk_prefix, [], prefix},
        {walk_phrase, [<<"wand">>, <<"wphotosynthesis">>], phrase},
        {walk_channels, [<<"c", ?A/binary>>, <<"c", ?B/binary>>, <<"gnsfw">>], channels},
        {walk_tag, [<<"gfuerza">>, <<"gmature">>], tag}
    ].

walk(Name) -> lists:prefix("walk_", atom_to_list(Name)).

scan(N, _, _, N, Counts, Acc) -> {Counts, Acc};
scan(N, Source, Keep, I, Counts, Acc) ->
    Size = min(1024, N - I),
    Rows = Source(I, Size),
    {Next, Groups} = lists:foldl(
        fun({Time, ID, Terms, {D, _, Text}}, {C, G}) ->
            Fields = maps:from_list([{K, V} || {K, V} <- Terms,
                is_map_key(K, Keep) orelse prefix(K)]),
            Updated = maps:fold(
                fun(K, _, A) -> A#{ K => 1 + maps:get(K, A, 0) } end,
                C, Fields
            ),
            {Updated, collect(predicates(), Fields, {Time, ID}, D, Text, G)}
        end,
        {Counts, Acc}, Rows
    ),
    scan(N, Source, Keep, I + Size, Next, Groups).

prefix(<<"wphotosynthesi", _/binary>>) -> true;
prefix(_) -> false.

collect([], _, _, _, _, A) -> A;
collect([{Name, Keys, Mode} | Rest], Fields, {T, _} = Row, D, Text, Acc) ->
    Sig = case Mode of
        prefix -> maps:filter(fun(K, _) -> prefix(K) end, Fields);
        _ -> maps:with(Keys, Fields)
    end,
    All = map_size(Sig) =:= length(Keys),
    Match = case Mode of
        prefix -> map_size(Sig) > 0;
        any -> map_size(Sig) > 0;
        phrase -> All andalso binary:match(Text, <<0,"and",0,"photosynthesis",0>>) =/= nomatch;
        channels -> map_size(Sig) > 0 andalso not is_map_key(<<"gnsfw">>, Sig) andalso T < 0;
        tag -> is_map_key(<<"gfuerza">>, Sig) andalso
            not is_map_key(<<"gmature">>, Sig) andalso D >= 0;
        _ -> All
    end,
    K = {Name, Sig},
    New = case Match of
        false -> Acc;
        true ->
            case maps:get(K, Acc, {0, []}) of
                {40, _} when Mode =:= newest -> Acc;
                {40, _} when Mode =:= rank, Name =/= walk_all -> Acc;
                {Count, L} -> Acc#{K => {Count + 1, [Row | L]}}
            end
    end,
    collect(Rest, Fields, Row, D, Text, New).

weighted(_, Mode, _, _) when Mode =:= newest; Mode =:= channels; Mode =:= tag -> 0;
weighted(Sig, _, Counts, N) ->
    lists:sum([
        (Impact + 1) * max(1, round(256 * math:log((2 * N + 2) / (2 * DF + 1))))
    ||
        {Key = <<$w, _/binary>>, Impact} <- maps:to_list(Sig),
        DF <- [maps:get(Key, Counts)]
    ]).

report(Label, Page, Hits) ->
    IDs = [ID || {_, _, ID} <- Hits],
    Scores = [-S || {S, _, _} <- Hits],
    Hash = hb_util:encode(crypto:hash(sha256, term_to_binary({IDs, Scores}))),
    io:format("reference|~p|~p|~p|~s~n", [Label, Page, length(IDs), Hash]).

%% @doc Walk through the last page. A short or repeated page, an error
%% reply or an incorrect score anywhere fails the comparison.
check() ->
    search_bench:start(),
    Name = os:getenv("RUN_NAME"),
    Tail = search_build:store(Name ++ "-tail"),
    Opts = (search_bench:stores(Name))#{<<"search-index-store">> => Tail},
    Stores = [Tail | maps:get(<<"search-index-segments">>, Opts)],
    ok = hb_store:start(Stores),
    {ok, Bin} = file:read_file(search_corpus:path("answers-" ++ os:getenv("CORPUS"))),
    Expected = binary_to_term(Bin, [safe]),
    Cases = [
        {walk_all, #{<<"q">> => <<"the photosynthesis">>}},
        {walk_any, #{<<"q">> => <<"quokka photosynthesis">>, <<"mode">> => <<"any">>}},
        {walk_prefix, #{<<"q">> => <<"photosynthesi">>, <<"mode">> => <<"prefix">>}},
        {walk_phrase, #{<<"q">> => <<"and photosynthesis">>, <<"mode">> => <<"phrase">>}},
        {walk_channels, where(#{<<"channel">> => [?A, ?B], <<"not-tag">> => <<"nsfw">>,
            <<"since">> => 1})},
        {walk_tag, where(#{<<"tag">> => <<"fuerza">>, <<"not-tag">> => <<"mature">>,
            <<"min-duration">> => 0})}
    ],
    lists:foreach(
        fun({Label, Req}) ->
            Want = [{ID, -S} || {S, _, ID} <- maps:get(Label, Expected)],
            Count = pages(Req#{<<"limit">> => 17}, Opts, Want, 1),
            io:format("walked|~s|~p|~p|~p~n", [Name, Label, Count, length(Want)])
        end,
        Cases
    ),
    ok = hb_store:stop(Stores).

where(Fields) -> #{<<"where">> => iolist_to_binary(json:encode(Fields))}.

pages(Req, Opts, Want, I) ->
    {ok, Page = #{<<"ids">> := IDs, <<"scores">> := Scores}} = search_bench:query(Req, Opts),
    {Hits, Rest} = lists:split(min(17, length(Want)), Want),
    Hits = lists:zip(IDs, Scores),
    case maps:find(<<"cursor">>, Page) of
        {ok, Cursor} ->
            17 = length(Hits),
            pages(Req#{<<"cursor">> => Cursor}, Opts, Rest, I + 1);
        error ->
            [] = Rest,
            I
    end.
