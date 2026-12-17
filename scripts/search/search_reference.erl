%%% @doc Exhaustive, parallel scan of the input to inversion. The reference
%%% has no posting, query-plan, scoring or cursor code in common with the
%%% engine. Retain all sampled walks and up to forty rows per equal score
%%% signature for the first two pages of each high-frequency query.
-module(search_reference).
-export([run/0, check/0, ties/0]).

run() ->
    Mode = os:getenv("CORPUS"),
    {N, Source} = search_full:source(),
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

-define(A, <<"5398cff749ced5cfdea824dfbff0387ded22261b">>).
-define(B, <<"92c1a82b79efe89f6123f3a6b5c069eabe857fc5">>).
-define(CHANNEL, <<"de0fcd76d525b1db36f24523e75c28b542e92fa2">>).
-define(NAMES, [<<"kenyesvhayek">>, <<"@nikooo777">>, <<"absent-name">>]).

term(K, V) -> dev_search_index_text:filter(K, V).

%% @doc Generic keys of the transaction messages: no field is configured.
predicates() ->
    [
        {common, [<<"wthe">>], rank},
        {pair, [<<"wthe">>, <<"wand">>], rank},
        {rare, [<<"wthe">>, <<"wphotosynthesis">>], rank},
        {stream, [<<"wvideo">>], rank},
        {stream_pair, [<<"wvideo">>, <<"wbitcoin">>], rank},
        {stream_rare, [<<"wvideo">>, <<"wphotosynthesis">>], rank},
        {disjoint, [<<"wopinions">>, <<"wpor">>], rank},
        {dense, [<<"wgaming">>, <<"wminecraft">>], rank},
        {channel, [term(<<"signing-channel-id">>, ?CHANNEL)], newest},
        {tag, [term(<<"tags">>, <<"Gaming">>)], newest},
        {filtered, [<<"wmusic">>, term(<<"stream_type">>, <<"video">>)], rank},
        {newest, [<<"wmusic">>], newest},
        {walk_all, [<<"wthe">>, <<"wphotosynthesis">>], rank},
        {walk_any, [<<"wquokka">>, <<"wphotosynthesis">>], any},
        {walk_prefix, [], prefix},
        {walk_phrase, [<<"wand">>, <<"wphotosynthesis">>], phrase},
        {walk_quote, [<<"wminecraft">>, <<"wsurvival">>], phrase},
        {walk_channels, [term(<<"signing-channel-id">>, ?A), term(<<"signing-channel-id">>, ?B),
            term(<<"tags">>, <<"nsfw">>)], channels},
        {walk_tag, [term(<<"tags">>, <<"cookiezi liveplay">>), term(<<"tags">>, <<"mature">>)], tag},
        {walk_names, [term(<<"claim-name">>, N) || N <- ?NAMES], any}
    ].

walk(Name) -> lists:prefix("walk_", atom_to_list(Name)).

scan(N, _, _, N, Counts, Acc) -> {Counts, Acc};
scan(N, Source, Keep, I, Counts, Acc) ->
    Size = min(1024, N - I),
    Rows = Source(I, Size),
    {Next, Groups} = lists:foldl(
        fun({Time, ID, Terms, Text}, {C, G}) ->
            Fields = maps:from_list([{K, V} || {K, V} <- Terms,
                is_map_key(K, Keep) orelse prefix(K)]),
            Updated = maps:fold(
                fun(K, _, A) -> A#{ K => 1 + maps:get(K, A, 0) } end,
                C, Fields
            ),
            {Updated, collect(predicates(), Fields, {Time, ID}, Text, G)}
        end,
        {Counts, Acc}, Rows
    ),
    scan(N, Source, Keep, I + Size, Next, Groups).

prefix(<<"wphotosynthesi", _/binary>>) -> true;
prefix(_) -> false.

collect([], _, _, _, A) -> A;
collect([{Name, Keys, Mode} | Rest], Fields, {T, _} = Row, Text, Acc) ->
    Sig = case Mode of
        prefix -> maps:filter(fun(K, _) -> prefix(K) end, Fields);
        _ -> maps:with(Keys, Fields)
    end,
    All = map_size(Sig) =:= length(Keys),
    Match = case Mode of
        prefix -> map_size(Sig) > 0;
        any -> map_size(Sig) > 0;
        phrase -> All andalso binary:match(Text,
            dev_search_index_text:sequence([W || <<$w, W/binary>> <- Keys])) =/= nomatch;
        channels -> lists:any(fun(K) -> is_map_key(K, Sig) end, lists:sublist(Keys, 2))
            andalso not is_map_key(lists:last(Keys), Sig) andalso T < 0;
        tag -> is_map_key(hd(Keys), Sig) andalso not is_map_key(lists:last(Keys), Sig);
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
    collect(Rest, Fields, Row, Text, New).

weighted(_, Mode, _, _) when Mode =:= newest; Mode =:= channels; Mode =:= tag -> 0;
weighted(Sig, prefix, Counts, N) ->
    DF = lists:max([D || {K, D} <- maps:to_list(Counts), prefix(K)]),
    (1 + lists:max(maps:values(Sig))) * max(1, round(256 * math:log((N + 1) / (DF + 0.5))));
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
        {walk_quote, #{<<"q">> => <<"Minecraft survival">>, <<"mode">> => <<"phrase">>}},
        {walk_channels, (where(#{<<"signing-channel-id">> => [?A, ?B]}, #{<<"tags">> => <<"nsfw">>}))#{
            <<"since">> => 1}},
        {walk_tag, where(#{<<"tags">> => <<"cookiezi liveplay">>}, #{<<"tags">> => <<"mature">>})},
        {walk_names, where(#{<<"claim-name">> => ?NAMES}, #{})}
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

where(Fields, Not) ->
    #{<<"where">> => iolist_to_binary(json:encode(Fields)),
        <<"not">> => iolist_to_binary(json:encode(Not))}.

pages(Req, Opts, Want, I) ->
    {ok, Page = #{<<"ids">> := IDs, <<"scores">> := Scores}} = search_bench:query(Req, Opts),
    Limit = maps:get(<<"limit">>, Req),
    {Hits, Rest} = lists:split(min(Limit, length(Want)), Want),
    Hits = lists:zip(IDs, Scores),
    case maps:find(<<"cursor">>, Page) of
        {ok, Cursor} ->
            Limit = length(Hits),
            pages(Req#{<<"cursor">> => Cursor}, Opts, Rest, I + 1);
        error ->
            [] = Rest,
            I
    end.

%% @doc Adversarial calendar independent of the release-time distribution.
%% Each frozen segment spans two windows. Select only the marked rows and
%% sort the original tuples, with a fixed IDF from the two frozen images.
ties() ->
    search_bench:start(),
    rand:seed(exsss, {44, 27, 3}),
    [A, B, Live] = [search_build:store("ties-" ++ X) || X <- ["a", "b", "live"]],
    ok = hb_store:start([A, B, Live]),
    Frozen = lists:append([tie_image(S) || S <- [A, B]]),
    Tail = [tie_row() || _ <- lists:seq(1, 100)],
    Opts = #{<<"search-index-segments">> => [A, B], <<"search-index-store">> => Live},
    lists:foreach(
        fun({T, ID, Impact}) ->
            ok = dev_search_index_live:publish(Live, -T, ID,
                #{<<"wleaf">> => Impact}, <<0, "leaf", 0>>, Opts)
        end,
        Tail
    ),
    Weight = round(256 * math:log(33001 / (length(Frozen) + 0.5))),
    lists:foreach(
        fun({Sort, Order}) ->
            Expected = lists:sort([
                {Order(T, Score), T, ID, Score}
            ||
                {T, ID, I} <- Frozen ++ Tail,
                Score <- [case Sort of <<"relevance">> -> (I + 1) * Weight; _ -> 0 end]
            ]),
            Want = [{ID, Score} || {_, _, ID, Score} <- Expected],
            lists:foreach(
                fun(N) ->
                    Q = #{<<"q">> => <<"leaf">>, <<"sort">> => Sort, <<"limit">> => N},
                    Count = pages(Q, Opts, Want, 1),
                    io:format("ties|~s|~p|~p|~p~n", [Sort, N, Count, length(Want)])
                end,
                [1, 2, 7, 24, 100]
            )
        end,
        [
            {<<"relevance">>, fun(_, S) -> -S end},
            {<<"oldest">>, fun(T, _) -> -T end},
            {<<"newest">>, fun(T, _) -> T end}
        ]
    ),
    ok = hb_store:stop([A, B, Live]).

tie_row() ->
    {-rand:uniform(5), hb_util:encode(rand:bytes(12)), rand:uniform(4) - 1}.

tie_image(Store) ->
    Rows = lists:sort([tie_row() || _ <- lists:seq(1, 16500)]),
    Selected = [R || {N, R} <- lists:enumerate(Rows), N rem 165 =:= 0],
    IDs = maps:from_keys([ID || {_, ID, _} <- Selected], true),
    Source = fun(Offset, Count) ->
        [
            case is_map_key(ID, IDs) of
                true -> {T, ID, #{<<"wleaf">> => I}, <<0, "leaf", 0>>};
                false -> {T, ID, #{<<"wstone">> => I}, <<0, "stone", 0>>}
            end
        ||
            {T, ID, I} <- lists:sublist(Rows, Offset + 1, Count)
        ]
    end,
    Dir = hb_util:list(maps:get(<<"name">>, Store)) ++ "-runs",
    dev_search_index_build:build(Store, Dir, length(Rows), Source, 2),
    Selected.
