%%% @doc Local, in-process measurements. The timed path is the packaged
%%% device through AO-Core. Counts are Erlang call counters on the actual
%%% LMDB implementation. Never include signing in write-path timings.
-module(search_bench).
-export([run/0, cases/0, start/0, query/2, stores/1, samples/1, prepare/0]).

start() ->
    {ok, _} = application:ensure_all_started(hackney),
    {ok, _} = application:ensure_all_started(prometheus),
    {ok, _} = application:ensure_all_started(hb),
    {ok, _} = hb_device_load:reference(<<"search-index@1.0">>, #{}).

%% @doc One case per non-walking predicate of search_reference.
cases() ->
    [
        {common, #{ <<"q">> => <<"the">> }},
        {pair, #{ <<"q">> => <<"the and">> }},
        {rare, #{ <<"q">> => <<"the photosynthesis">> }},
        {stream, #{ <<"q">> => <<"video">> }},
        {stream_pair, #{ <<"q">> => <<"video bitcoin">> }},
        {stream_rare, #{ <<"q">> => <<"video photosynthesis">> }},
        {disjoint, #{ <<"q">> => <<"opinions por">> }},
        {dense, #{ <<"q">> => <<"gaming minecraft">> }},
        {channel, where(#{ <<"signing-channel-id">> => <<"de0fcd76d525b1db36f24523e75c28b542e92fa2">> })},
        {tag, where(#{ <<"tags">> => <<"Gaming">> })},
        {filtered, (where(#{ <<"stream_type">> => <<"video">> }))#{ <<"q">> => <<"music">> }},
        {newest, #{ <<"q">> => <<"music">>, <<"sort">> => <<"newest">> }}
    ].

where(Fields) -> #{<<"where">> => iolist_to_binary(json:encode(Fields))}.

stores(Name) ->
    Image = (search_build:store(Name))#{<<"read-only">> => true},
    #{<<"search-index-segments">> => [Image]}.

open(Name) ->
    Tail = search_build:store(Name ++ "-tail"),
    Opts = (stores(Name))#{<<"search-index-store">> => Tail},
    ok = hb_store:start([Tail | maps:get(<<"search-index-segments">>, Opts)]),
    {Name, Opts}.

close({_, Opts}) ->
    ok = hb_store:stop([maps:get(<<"search-index-store">>, Opts) |
        maps:get(<<"search-index-segments">>, Opts)]).

query(Req, Opts) ->
    hb_ao:resolve(
        #{ <<"device">> => <<"search-index@1.0">> },
        Req#{ <<"path">> => <<"query">> },
        Opts
    ).

run() ->
    start(),
    Names = string:tokens(os:getenv("NAMES"), " "),
    Tests = case os:getenv("CASES") of
        false -> cases();
        File ->
            {ok, JSON} = file:read_file(search_corpus:path(File)),
            [{K, Req} || [K, Req] <- json:decode(JSON)]
    end,
    Open = [open(Name) || Name <- Names],
    MFAs = [{hb_store_lmdb, F, 3} || F <- [read, list]],
    lists:foreach(fun(M) -> erlang:trace_pattern(M, true, [call_count]) end, MFAs),
    io:format("load ~s", [os:cmd("uptime")]),
    Rounds = list_to_integer(os:getenv("ROUNDS", "100")),
    lists:foreach(
        fun(I) ->
            lists:foreach(
                fun({Label, Req}) ->
                    lists:foreach(
                        fun(Image) -> measure(I, Image, Label, Req, MFAs) end, Open
                    )
                end,
                Tests
            )
        end,
        lists:seq(0, Rounds)
    ),
    io:format("load ~s", [os:cmd("uptime")]),
    lists:foreach(fun close/1, Open).

%% @doc Round zero is warm-up. Every subsequent round visits all cases.
measure(I, {Name, Opts} = Image, Label, Req, MFAs) ->
    lists:foreach(fun(M) -> erlang:trace_pattern(M, restart, [call_count]) end, MFAs),
    {Us, Answer} = timer:tc(fun() -> query(Req, Opts) end),
    Calls = lists:sum([C || M <- MFAs, {call_count, C} <- [erlang:trace_info(M, call_count)]]),
    case Answer of
        {ok, Page = #{ <<"ids">> := IDs, <<"scores">> := Scores }} ->
            Hash = hb_util:encode(crypto:hash(sha256, term_to_binary({IDs, Scores}))),
            io:format("query|~s|~B|~s|~B|~B|~B|~s~n",
                [Name, I, Label, Us, Calls, length(IDs), Hash]),
            true = Calls > 0,
            case {I, maps:find(<<"cursor">>, Page)} of
                {0, {ok, Cursor}} ->
                    measure(-1, Image, Label, Req#{ <<"cursor">> => Cursor }, MFAs);
                _ -> ok
            end;
        {error, #{<<"status">> := Status} = Error} when is_binary(Label) ->
            false = maps:is_key(<<"ids">>, Error),
            io:format("refused|~s|~B|~s|~B|~B|~B~n", [Name, I, Label, Us, Calls, Status]);
        Other -> error({Name, Label, Other})
    end.

%% @doc Pair a no-hook write and a search write on the same signed input,
%% alternating their order. Keep each tail and source store isolated.
samples(Names) ->
    start(),
    Sign = #{ <<"priv-wallet">> => ar_wallet:new() },
    {ok, Raw} = file:read_file(search_corpus:path("write-sample")),
    Items = binary_to_term(Raw, [safe]),
    500 = length(Items),
    Messages = [hb_message:commit(M, Sign) || M <- Items],
    io:format("load ~s", [os:cmd("uptime")]),
    lists:foreach(
        fun({Round, Name}) ->
            [Image] = maps:get(<<"search-index-segments">>, stores(Name)),
            ok = hb_store:start(Image),
            Order = case Round rem 2 of 1 -> [off, on]; 0 -> [on, off] end,
            lists:foreach(fun(Mode) -> writes(Name, Round, Mode, Messages) end, Order),
            ok = hb_store:stop(Image)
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
    % Count the common witness in the tail alone, outside the timed interval.
    Key = <<"~search-index@1.0/s1/live/", (hb_util:encode(<<"wscaleproof">>))/binary>>,
    case Mode of
        on ->
            {ok, IDs} = hb_store:list(Tail, Key, Opts),
            true = length(IDs) =:= length(Signed);
        off -> {error, not_found} = hb_store:list(Tail, Key, Opts)
    end,
    io:format("write|~s|~p|~p|~p|~p~n", [Name, Round, Mode, length(Signed), Us]),
    ok = hb_store:stop([Cache, Tail]).

%% @doc Carry real messages into signed records. A shared witness lets
%% each trial verify every publication, independent of rank.
prepare() ->
    [File | _] = search_corpus:files(),
    Rows = lists:sublist(search_legacy:page(File), 500),
    Items = [M#{ <<"witness">> => <<"scaleproof">> } || {_, _, M} <- Rows],
    500 = length(Items),
    file:write_file(search_corpus:path("write-sample"), term_to_binary(Items), [exclusive]).
