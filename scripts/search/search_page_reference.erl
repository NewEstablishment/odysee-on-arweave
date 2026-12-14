%%% @doc Exhaustive controls for the full-size page requests. Count
%%% document frequencies and sort original rows without reading an index.
%%% The date walks retain every match, including ties at window edges.
-module(search_page_reference).
-export([run/0]).

-define(N, 44000000).
-define(CHANNEL, <<"f",7,"channel4ee9cc3161a008336aca63df9c70d36b557d7f54">>).
-define(EXCLUDED, <<"f",8,"claim-id424bf7caf5f63d7f09363fbfdffc579a4cbd5740">>).

run() ->
    {?N, Rows} = search_generate:source(?N),
    Workers = erlang:system_info(schedulers_online),
    Step = 64 * ((?N + 64 * Workers - 1) div (64 * Workers)),
    Parent = self(),
    Empty = {#{}, #{}, [], #{}},
    Jobs = [
        spawn_monitor(fun() ->
            Parent ! {self(), scan(Start, min(?N, Start + Step), Rows, Empty)}
        end)
    ||
        Start <- lists:seq(0, ?N - 1, Step)
    ],
    {DF, Groups, Phrases, Numeric} = lists:foldl(fun join/2, Empty, Jobs),
    Ranked = lists:sort([{-score(Sig, DF), T, ID} || {T, ID, Sig, true} <- Phrases]),
    Expected = #{
        <<"T2">> => related(video, 20, Groups, DF),
        <<"T3">> => related(shorts, 50, Groups, DF),
        <<"relevance">> => first(200, Ranked),
        <<"newest">> => dates(Phrases, 1),
        <<"oldest">> => dates(Phrases, -1)
    },
    io:format("~p phrase matches, ~p numeric groups for T4~n",
        [length(Phrases), map_size(Numeric)]),
    file:write_file(search_corpus:path("page-answers.json"), json:encode(Expected)).

join({Pid, Ref}, {DF, Groups, Hits, Numeric}) ->
    receive
        {Pid, {Counts, Local, Rows, Touched}} ->
            erlang:demonitor(Ref, [flush]),
            {maps:merge_with(fun(_, A, B) -> A + B end, DF, Counts),
                maps:merge_with(fun(_, A, B) -> A ++ B end, Groups, Local),
                Rows ++ Hits, maps:merge(Numeric, Touched)};
        {'DOWN', Ref, process, Pid, Why} -> error(Why)
    end.

scan(End, End, _, Acc) -> Acc;
scan(I, End, Rows, Acc) ->
    Len = min(1024, End - I),
    {_, Next} = lists:foldl(fun select/2, {I, Acc}, Rows(I, Len)),
    scan(I + Len, End, Rows, Next).

%% @doc Field values here are the generated input to inversion. T4
%% must check the duration and amount group even for a rejected row.
select({Time, ID, Terms, {[D, _], Text}}, {I, {DF, Groups, Phrases, Numeric}}) ->
    Video = [<<"wmusic">>, <<"wvideo">>, <<"wnew">>, <<"wmotion">>],
    Quote = [<<"win">>, <<"wgo">>],
    Keys = maps:from_keys(Video ++ Quote ++ [
        <<"f",4,"typestream">>, <<"f",4,"typerepost">>, ?EXCLUDED, <<"f",3,"fee0">>,
        <<"f",4,"nsfw0">>, <<"f",5,"mediavideo">>, <<"f",8,"languageen">>, ?CHANNEL
    ], true),
    F = maps:from_list([{K, V} || {K, V} <- Terms, is_map_key(K, Keys)]),
    Counts = maps:fold(
        fun(K, _, A) -> A#{K => maps:get(K, A, 0) + 1} end,
        DF, maps:with(Video ++ Quote, F)
    ),
    Safe = is_map_key(<<"f",4,"nsfw0">>, F),
    Playable = Safe andalso is_map_key(<<"f",5,"mediavideo">>, F),
    Related = Playable andalso is_map_key(<<"f",3,"fee0">>, F) andalso
        is_map_key(<<"f",8,"languageen">>, F) andalso not is_map_key(?EXCLUDED, F),
    Stream = is_map_key(<<"f",4,"typestream">>, F),
    Videos = Related andalso (Stream orelse is_map_key(<<"f",4,"typerepost">>, F)),
    Shorts = Related andalso Stream andalso D >= 0 andalso D =< 180,
    A = keep(Videos, video, maps:with(Video, F), {Time, ID}, Groups),
    B = keep(Shorts, shorts, maps:with([<<"wmusic">>, <<"wmotion">>], F), {Time, ID}, A),
    Touched = case Playable andalso Time =< -1763279736 andalso
            is_map_key(<<"wmusic">>, F) andalso is_map_key(?CHANNEL, F) of
        true -> Numeric#{(I div 64) => true};
        false -> Numeric
    end,
    Hits = case is_map_key(<<"win">>, F) andalso is_map_key(<<"wgo">>, F) andalso
            binary:match(Text, <<0,"in",0,"go",0>>) =/= nomatch of
        true -> [{Time, ID, maps:with(Quote, F), Safe} | Phrases];
        false -> Phrases
    end,
    {I + 1, {Counts, B, Hits, Touched}}.

%% @doc All occurrences of a signature have equal score. No row after
%% the first 50 in posting order can win either related-content page.
keep(true, Case, Sig, Row, Groups) when map_size(Sig) > 0 ->
    Key = {Case, Sig},
    Rows = maps:get(Key, Groups, []),
    case length(Rows) >= 50 of
        true -> Groups;
        false -> Groups#{Key => [Row | Rows]}
    end;
keep(_, _, _, _, Groups) -> Groups.

related(Case, Limit, Groups, DF) ->
    first(Limit, lists:sort([
        {-score(Sig, DF), T, ID}
    ||
        {{Name, Sig}, Rows} <- maps:to_list(Groups), Name =:= Case, {T, ID} <- Rows
    ])).

score(Sig, DF) ->
    lists:sum([
        (V + 1) * max(1, round(256 * math:log((2 * ?N + 2) / (2 * maps:get(K, DF) + 1))))
    ||
        {K, V} <- maps:to_list(Sig)
    ]).

first(N, Sorted) -> [[ID, -S] || {S, _, ID} <- lists:sublist(Sorted, N)].

dates(Phrases, Sign) ->
    Sorted = lists:sort([{Sign * T, ID} || {T, ID, _, _} <- Phrases]),
    [[ID, 0] || {_, ID} <- Sorted].
