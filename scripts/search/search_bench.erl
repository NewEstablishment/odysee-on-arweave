%%% @doc Local, in-process measurements. The timed path is the packaged
%%% device through AO-Core. Counts are Erlang call counters on the actual
%%% LMDB implementation. Never include signing in write-path timings.
-module(search_bench).
-export([run/0, cases/0, start/0, query/2, stores/1, samples/1]).

start() ->
    {ok, _} = application:ensure_all_started(hackney),
    {ok, _} = application:ensure_all_started(prometheus),
    {ok, _} = application:ensure_all_started(hb),
    {ok, _} = hb_device_load:reference(<<"search-index@1.0">>, #{}).

cases() ->
    [
        {common, #{ <<"q">> => <<"legacy">> }},
        {pair, #{ <<"q">> => <<"legacy stream">> }},
        {rare, #{ <<"q">> => <<"legacy photosynthesis">> }},
        {disjoint, #{ <<"q">> => <<"opinions por">> }},
        {dense, #{ <<"q">> => <<"leftquartile rightquartile">> }},
        {channel, #{ <<"channel">> => <<"9ea16359beea98e6b69a1e61893c46f04e8c5d9f">> }},
        {tag, #{ <<"tag">> => <<"music">> }},
        {filtered, #{ <<"q">> => <<"music">>, <<"type">> => <<"stream">> }},
        {newest, #{ <<"q">> => <<"music">>, <<"sort">> => <<"newest">> }}
    ].

stores(Name) ->
    #{ <<"search-index-segments">> => [search_build:store(Name)] }.

query(Req, Opts) ->
    hb_ao:resolve(
        #{ <<"device">> => <<"search-index@1.0">> },
        Req#{ <<"path">> => <<"query">> },
        Opts
    ).

run() ->
    start(),
    Names = string:tokens(os:getenv("NAMES"), " "),
    lists:foreach(fun(Name) -> ok = hb_store:start(search_build:store(Name)) end, Names),
    MFAs = [{hb_store_lmdb, F, 3} || F <- [read, list]],
    lists:foreach(fun(M) -> erlang:trace_pattern(M, true, [call_count]) end, MFAs),
    io:format("load ~s", [os:cmd("uptime")]),
    Rounds = list_to_integer(os:getenv("ROUNDS", "100")),
    lists:foreach(
        fun(I) ->
            lists:foreach(
                fun({Label, Req}) ->
                    lists:foreach(
                        fun(Name) -> measure(I, Name, Label, Req, MFAs) end, Names
                    )
                end,
                cases()
            )
        end,
        lists:seq(0, Rounds)
    ),
    io:format("load ~s", [os:cmd("uptime")]),
    lists:foreach(fun(Name) -> ok = hb_store:stop(search_build:store(Name)) end, Names).

%% @doc Round zero is warm-up. Every subsequent round visits all cases.
measure(I, Name, Label, Req, MFAs) ->
    Opts = stores(Name),
    lists:foreach(fun(M) -> erlang:trace_pattern(M, restart, [call_count]) end, MFAs),
    {Us, Answer} = timer:tc(fun() -> query(Req, Opts) end),
    Calls = lists:sum([C || M <- MFAs, {call_count, C} <- [erlang:trace_info(M, call_count)]]),
    case Answer of
        {ok, Page = #{ <<"ids">> := IDs, <<"scores">> := Scores }} ->
            Hash = hb_util:encode(crypto:hash(sha256, term_to_binary({IDs, Scores}))),
            io:format("query|~s|~B|~p|~B|~B|~B|~s~n",
                [Name, I, Label, Us, Calls, length(IDs), Hash]),
            true = Calls > 0,
            case {I, maps:find(<<"cursor">>, Page)} of
                {0, {ok, Cursor}} ->
                    measure(-1, Name, Label, Req#{ <<"cursor">> => Cursor }, MFAs);
                _ -> ok
            end;
        Other -> error({Name, Label, Other})
    end.

%% @doc Pair a no-hook write and a search write on the same signed input,
%% alternating their order. Keep each tail and source store isolated.
samples(Names) ->
    start(),
    Sign = #{ <<"priv-wallet">> => ar_wallet:new() },
    [Page | _] = search_corpus:files(),
    {ok, B} = file:read_file(Page),
    Docs = lists:sublist(maps:get(<<"results">>, json:decode(B)), 500),
    Messages = [hb_message:commit(search_corpus:message(D), Sign) || D <- Docs],
    io:format("load ~s", [os:cmd("uptime")]),
    lists:foreach(
        fun({Round, Name}) ->
            Order = case Round rem 2 of 1 -> [off, on]; 0 -> [on, off] end,
            lists:foreach(fun(Mode) -> writes(Name, Round, Mode, Messages) end, Order)
        end,
        lists:enumerate(Names)
    ),
    io:format("load ~s", [os:cmd("uptime")]).

writes(Name, Round, Mode, Signed) ->
    Prefix = Name ++ "-" ++ integer_to_list(Round) ++ "-" ++ atom_to_list(Mode),
    Cache = search_build:store(Prefix ++ "-cache"),
    Tail = search_build:store(Prefix ++ "-tail"),
    Hook = #{ <<"device">> => <<"search-index@1.0">>, <<"path">> => <<"index">> },
    Hooks = case Mode of on -> [Hook]; off -> [] end,
    Opts = (stores(Name))#{
        <<"store">> => [Cache],
        <<"match-index">> => false,
        <<"search-index-store">> => Tail,
        <<"on">> => #{ <<"cache-write">> => Hooks }
    },
    ok = hb_store:start([Cache, Tail]),
    {Us, ok} = timer:tc(
        fun() ->
            lists:foreach(fun(M) -> {ok, _} = hb_cache:write(M, Opts) end, Signed),
            hb_store:flush([Cache, Tail], Opts)
        end
    ),
    {ok, #{ <<"ids">> := IDs }} = query(#{ <<"q">> => <<"legacy">> }, Opts),
    20 = length(IDs),
    io:format("write|~s|~p|~p|~p|~p~n", [Name, Round, Mode, length(Signed), Us]),
    ok = hb_store:stop([Cache, Tail]).
