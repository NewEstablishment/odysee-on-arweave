%%% @doc Count one view per subject, viewer and UTC day. A subject is any
%%% ID the caller names. Only the node supplies the date and peer.
-module(dev_views).
-implements(<<"views@1.0">>).
-export([device_info/1, view/3, view_count/3]).
-include_lib("eunit/include/eunit.hrl").

-define(ROOT, <<"~views@1.0">>).

device_info(_Base) ->
    #{ exports => [<<"view">>, <<"view-count">>] }.

%% @doc Record a view without reading any counter.
view(_Base, #{ <<"method">> := <<"POST">> } = Req, Opts) ->
    case subject(hb_maps:get(<<"id">>, Req, <<>>, Opts)) of
        {ok, ID} ->
            Day = hb_util:bin(erlang:system_time(second) div 86400),
            case record(ID, Day, viewer(Day, Req, Opts), store_opts(Opts)) of
                ok -> json(200, #{ <<"ok">> => true });
                Error -> error_reply(Error)
            end;
        Error -> error_reply(Error)
    end;
view(_Base, _Req, _Opts) ->
    json(405, #{ <<"error">> => <<"Use POST to record a view.">> }).

%% @doc Read up to 100 totals in request order.
view_count(_Base, Req, Opts) ->
    IDs = hb_maps:get(<<"ids">>, Req, [], Opts),
    case is_list(IDs) andalso IDs =/= [] andalso length(IDs) =< 100 of
        true ->
            case counts(IDs, store_opts(Opts), Opts, []) of
                {ok, Counts} -> json(200, #{ <<"counts">> => Counts });
                Error -> error_reply(Error)
            end;
        false -> error_reply({error, 'invalid-ids'})
    end.

%% @doc Keep the snapshot in the ordinary read stack.
counts([], _Live, _Opts, Acc) ->
    {ok, lists:reverse(Acc)};
counts([Raw | Rest], Live, Opts, Acc) ->
    maybe
        {ok, ID} ?= subject(Raw),
        {ok, Old} ?= baseline(ID, Opts),
        {ok, New} ?= total(root(ID), 2, Live),
        Count = #{
            <<"id">> => ID,
            <<"baseline">> => Old,
            <<"qualified">> => New,
            <<"total">> => Old + New
        },
        counts(Rest, Live, Opts, [Count | Acc])
    end.

%% @doc A subject is one case-sensitive path segment of up to 64 base64url
%% characters, so 43-character message IDs and hexadecimal IDs both fit.
subject(ID) when is_binary(ID) ->
    case re:run(ID, <<"^[A-Za-z0-9_-]{1,64}$">>, [dollar_endonly, {capture, none}]) of
        match -> {ok, ID};
        nomatch -> {error, 'invalid-ids'}
    end;
subject(_ID) ->
    {error, 'invalid-ids'}.

%% @doc Read a frozen decimal count for the subject, if there is one.
baseline(ID, Opts) ->
    case hb_store:read([?ROOT, <<"baseline">>, ID], Opts) of
        {ok, Value} when is_binary(Value) ->
            case string:to_integer(Value) of
                {N, <<>>} when N >= 0 -> {ok, N};
                _ -> {error, unavailable}
            end;
        {error, not_found} -> {ok, 0};
        _ -> {error, unavailable}
    end.

%% @doc Select the live store independently of the frozen baseline.
store_opts(Opts) ->
    Opts#{
        <<"store">> =>
            hb_opts:get(
                <<"view-store">>,
                hb_opts:get(<<"store">>, [], Opts),
                Opts
            )
    }.

%% @doc Domain-separate the daily salt from other uses of the node key.
viewer(Day, Req, Opts) ->
    #{ <<"priv-wallet">> := Wallet } = hb_http_server:with_node_committer(Opts),
    Salt =
        crypto:mac(
            hmac, sha256, term_to_binary(Wallet, [deterministic]),
            [?ROOT, <<"/view/">>, Day]
        ),
    Site = hb_opts:get(<<"view-site">>, <<"views@1.0">>, Opts),
    IP = hb_private:get(<<"ip">>, Req, <<"unknown">>, Opts),
    UA = hb_maps:get(<<"user-agent">>, Req, <<>>, Opts),
    crypto:hash(sha256, [Salt, $|, Site, $|, IP, $|, UA]).

root(ID) ->
    <<(?ROOT)/binary, "/view/", ID/binary>>.

%% @doc Publish from the leaf up. A new stamp invalidates any earlier
%% projection, including one still being computed at midnight. Even a
%% repeated viewer needs a fresh stamp to avoid reusing an old projection.
record(ID, Day, Hash = <<Partition, _/binary>>, Opts) ->
    Root = root(ID),
    Date = <<Root/binary, "/", Day/binary>>,
    Part = hb_util:bin(Partition),
    Marker = hb_path:to_binary([Date, Part, hb_util:human_id(Hash)]),
    Stamp = crypto:strong_rand_bytes(16),
    maybe
        ok ?= write(#{ Marker => <<>> }, Opts),
        ok ?= write(#{ <<Date/binary, "/stamp/", Part/binary>> => Stamp }, Opts),
        write(#{ <<Root/binary, "/stamp/", Day/binary>> => Stamp }, Opts)
    end.

%% @doc Count distinct viewer keys. Above the leaves, sum the partitions
%% of a day and the days of a subject. Only changed children need a recount.
total(Path, 0, Opts) ->
    case hb_store:list(Path, Opts) of
        {ok, Keys} -> {ok, length(Keys)};
        _ -> {error, unavailable}
    end;
total(Path, Level, Opts) ->
    case hb_store:read(<<Path/binary, "/stamp">>, Opts) of
        {error, not_found} -> {ok, 0};
        {composite, Stamps} ->
            maybe
                {ok, Counts} ?= published(Path, Opts),
                sum(Stamps, Counts, Path, Level, Opts, 0, #{})
            end;
        _ -> {error, unavailable}
    end.

%% @doc Read all sibling projections in one store call.
published(Path, Opts) ->
    case hb_store:read(<<Path/binary, "/count">>, Opts) of
        {composite, Rows} -> {ok, maps:from_list(Rows)};
        {error, not_found} -> {ok, #{}};
        _ -> {error, unavailable}
    end.

%% @doc Publish an absolute count labelled with the stamp read before
%% counting. Concurrent readers need no ordering or shared increment.
sum([], _Counts, _Path, _Level, _Opts, N, Writes) when map_size(Writes) == 0 ->
    {ok, N};
sum([], _Counts, _Path, _Level, Opts, N, Writes) ->
    maybe
        ok ?= write(Writes, Opts),
        {ok, N}
    end;
sum([{Key, Stamp} | Rest], Counts, Path, Level, Opts, N, Writes) ->
    case maps:get(Key, Counts, undefined) of
        <<Stamp:16/binary, Count:64>> ->
            sum(Rest, Counts, Path, Level, Opts, N + Count, Writes);
        _ ->
            maybe
                Child = <<Path/binary, "/", Key/binary>>,
                {ok, Count} ?= total(Child, Level - 1, Opts),
                Dest = <<Path/binary, "/count/", Key/binary>>,
                Updated = Writes#{ Dest => <<Stamp/binary, Count:64>> },
                sum(Rest, Counts, Path, Level, Opts, N + Count, Updated)
            end
    end.

write(Rows, Opts) ->
    case hb_store:write(Rows, Opts) of
        ok -> ok;
        _ -> {error, unavailable}
    end.

error_reply({error, 'invalid-ids'}) ->
    json(400, #{ <<"error">> => <<"Expected 1 to 100 valid IDs.">> });
error_reply({error, unavailable}) ->
    json(503, #{ <<"error">> => <<"View store unavailable.">> }).

json(Status, Body) ->
    {ok, #{
        <<"status">> => Status,
        <<"content-type">> => <<"application/json">>,
        <<"cache-control">> => <<"no-store">>,
        <<"body">> => hb_json:encode(Body)
    }}.

-ifdef(TEST).

-define(HEX, <<"0f462458e87ffccad6a93fa102eeaec1d51ab391">>).
-define(NATIVE, <<"buyMM5krk81CNpKSWExfsKfe-ZuFuNwmwApjVIQtR_M">>).

test_opts() ->
    #{
        <<"priv-wallet">> => ar_wallet:new(),
        <<"store">> => [hb_test_utils:test_store(hb_store_lmdb)],
        <<"view-store">> => [hb_test_utils:test_store(hb_store_lmdb)]
    }.

close(Opts) ->
    ok = hb_store:stop(store_opts(Opts)),
    ok = hb_store:stop(Opts).

request(Key, Fields, Opts) ->
    {ok, Handler} = hb_device:find_exported_function(#{}, ?MODULE, Key, 3, Opts),
    {ok, Res} = Handler(#{}, Fields#{ <<"method">> => <<"POST">> }, Opts),
    {maps:get(<<"status">>, Res), hb_json:decode(maps:get(<<"body">>, Res))}.

totals(IDs, Opts) ->
    {200, #{ <<"counts">> := Rows }} =
        request(<<"view-count">>, #{ <<"ids">> => IDs }, Opts),
    [ {ID, N} || #{ <<"id">> := ID, <<"total">> := N } <- Rows ].

snapshot_test() ->
    Opts = test_opts(),
    Key = <<"~views@1.0/baseline/", (?HEX)/binary>>,
    Native = <<"~views@1.0/baseline/", (?NATIVE)/binary>>,
    ok = hb_store:write(#{ Key => <<"42">>, Native => <<"7">> }, Opts),
    IDs = [?HEX, ?NATIVE],
    ?assertEqual([{?HEX, 42}, {?NATIVE, 7}], totals(IDs, Opts)),
    Upper = string:uppercase(?HEX),
    ?assertEqual([{Upper, 0}], totals([Upper], Opts)),
    lists:foreach(
        fun(ID) ->
            ?assertMatch(
                {200, #{ <<"ok">> := true }},
                request(<<"view">>, #{ <<"id">> => ID }, Opts)
            )
        end,
        IDs ++ IDs
    ),
    ?assertEqual([{?HEX, 43}, {?NATIVE, 8}], totals(IDs, Opts)),
    Disabled = Opts#{ <<"view-store">> => [] },
    ?assertEqual([{?HEX, 42}, {?NATIVE, 7}], totals(IDs, Disabled)),
    ?assertMatch(
        {503, _},
        request(<<"view">>, #{ <<"id">> => ?HEX }, Disabled)
    ),
    ok = hb_store:write(#{ Key => <<"bad">> }, Opts),
    ?assertMatch(
        {503, _},
        request(<<"view-count">>, #{ <<"ids">> => IDs }, Opts)
    ),
    close(Opts).

invalid_test() ->
    Opts = test_opts(),
    Bad = [<<>>, <<"a/b">>, <<"a.b">>, <<"a\n">>, binary:copy(<<"a">>, 65)],
    lists:foreach(
        fun(ID) ->
            ?assertMatch({400, _}, request(<<"view">>, #{ <<"id">> => ID }, Opts))
        end,
        Bad
    ),
    lists:foreach(
        fun(IDs) ->
            ?assertMatch(
                {400, _},
                request(<<"view-count">>, #{ <<"ids">> => IDs }, Opts)
            )
        end,
        [[], [?NATIVE, <<"a/b">>], lists:duplicate(101, ?HEX)]
    ).

peer_test() ->
    Opts = test_opts(),
    Req = #{ <<"user-agent">> => <<"browser">> },
    A = hb_private:set(Req, <<"ip">>, <<"192.0.2.1">>, Opts),
    B = hb_private:set(Req, <<"ip">>, <<"192.0.2.2">>, Opts),
    Forged = A#{
        <<"cf-connecting-ip">> => <<"192.0.2.2">>,
        <<"x-real-ip">> => <<"192.0.2.2">>,
        <<"x-forwarded-for">> => <<"192.0.2.2">>
    },
    Hash = viewer(<<"1">>, A, Opts),
    ?assertEqual(Hash, viewer(<<"1">>, Forged, Opts)),
    ?assertNotEqual(Hash, viewer(<<"1">>, B, Opts)),
    ?assertNotEqual(Hash, viewer(<<"2">>, A, Opts)),
    ?assertNotEqual(Hash, viewer(<<"1">>, A#{ <<"user-agent">> => <<"other">> }, Opts)).

%% @doc An old reader finishes after a late arrival and a newer reader.
rollover_test() ->
    Opts = test_opts(),
    Live = store_opts(Opts),
    A = <<1, 0:248>>,
    B = <<1, 1:248>>,
    ok = record(?NATIVE, <<"1">>, A, Live),
    {composite, Old} = hb_store:read([root(?NATIVE), <<"stamp">>], Live),
    ?assertEqual([{?NATIVE, 1}], totals([?NATIVE], Opts)),
    ok = record(?NATIVE, <<"2">>, A, Live),
    ok = record(?NATIVE, <<"1">>, B, Live),
    ok = record(?NATIVE, <<"1">>, A, Live),
    ?assertEqual([{?NATIVE, 3}], totals([?NATIVE], Opts)),
    [{<<"1">>, Stamp}] = Old,
    Key = <<(root(?NATIVE))/binary, "/count/1">>,
    ok = hb_store:write(#{ Key => <<Stamp/binary, 1:64>> }, Live),
    ?assertEqual([{?NATIVE, 3}], totals([?NATIVE], Opts)),
    close(Opts).

parallel_test() ->
    Opts = maps:remove(<<"view-store">>, test_opts()),
    parallel(
        fun(I) ->
            A = #{ <<"id">> => ?NATIVE, <<"user-agent">> => hb_util:bin(I) },
            {200, _} = request(<<"view">>, A, Opts),
            {200, _} = request(<<"view">>, #{ <<"id">> => ?HEX }, Opts),
            totals([?NATIVE, ?HEX], Opts)
        end
    ),
    ?assertEqual([{?NATIVE, 64}, {?HEX, 1}], totals([?NATIVE, ?HEX], Opts)),
    ok = hb_store:stop(Opts).

%% @doc Inject adjacent UTC days at the store boundary. Half the first
%% day's requests finish after the second day has begun.
midnight_test() ->
    Opts = test_opts(),
    Live = store_opts(Opts),
    Play =
        fun(Day, I) ->
            Req = #{ <<"user-agent">> => hb_util:bin(I) },
            ok = record(?NATIVE, Day, viewer(Day, Req, Opts), Live)
        end,
    lists:foreach(fun(I) -> Play(<<"1">>, I) end, lists:seq(1, 32)),
    ?assertEqual([{?NATIVE, 32}], totals([?NATIVE], Opts)),
    parallel(
        fun(I) ->
            Play(<<"2">>, I),
            Play(<<"1">>, I),
            Play(<<"2">>, I),
            [{?NATIVE, N}] = totals([?NATIVE], Opts),
            ?assert(N >= 33 andalso N =< 128)
        end
    ),
    ?assertEqual([{?NATIVE, 128}], totals([?NATIVE], Opts)),
    close(Opts).

parallel(Fun) ->
    Workers = [spawn_monitor(fun() -> Fun(I) end) || I <- lists:seq(1, 64)],
    lists:foreach(
        fun({Pid, Ref}) ->
            receive
                {'DOWN', Ref, process, Pid, Reason} -> ?assertEqual(normal, Reason)
            end
        end,
        Workers
    ).

-endif.
