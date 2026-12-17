%%% @doc A store of the messages that other nodes serve by their IDs. A node
%%% lists it among its stores through `hb_store_device', with the peers to
%%% ask:
%%% ```
%%%     #{
%%%         <<"store-module">> => hb_store_device,
%%%         <<"device">> => <<"peer-store@1.0">>,
%%%         <<"access">> => [<<"read">>],
%%%         <<"peers">> => [<<"https://peer.example">>],
%%%         <<"timeout">> => 10000
%%%     }
%%% '''
%%% `read' of an ID asks each peer in turn for `GET /<ID>' with `hb_http', and
%%% gives the first reply that has the ID: the keys that its commitments cover,
%%% and all of its commitments, whichever device made them. A reply has the
%%% ID if `hb_store_remote_node:has_id/3' finds that it does, which verifies
%%% its commitments, so a peer that answers with another message does not hide
%%% the answer of the next. `hb_store_device' checks the value again, unless
%%% the store is `trusted'.
%%%
%%% The store reads only IDs: it has no `list', `match' or `write', and a read
%%% of any other key is not found. A request to a peer, to connect and to
%%% answer, takes at most `timeout' milliseconds (10000 unless set). A store
%%% with no `peers' reads nothing.
-module(dev_peer_store).
-implements(<<"peer-store@1.0">>).
-export([read/3]).
-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").
-endif.

-define(DEFAULT_TIMEOUT, 10000).

%% @doc Read the message that has an ID from the first peer that serves it.
read(Store, #{ <<"read">> := ID }, Opts) ->
    case hb_util:is_human_id(ID) of
        true ->
            first(
                hb_maps:get(<<"peers">>, Store, [], Opts),
                ID,
                peer_opts(Store, Opts)
            );
        false -> {error, not_found}
    end;
read(_Store, _Req, _Opts) ->
    {error, not_found}.

%% The reply of the first peer that has the ID. A reply that `hb_http' cannot
%% decode, as when a header does not parse, is one that does not have it.
first([], _ID, _Opts) ->
    {error, not_found};
first([Peer | Peers], ID, Opts) ->
    try reply(Peer, ID, Opts) of
        {ok, Msg} -> {ok, Msg};
        _ -> first(Peers, ID, Opts)
    catch
        _:_ -> first(Peers, ID, Opts)
    end.

%% A peer's reply to `GET /<ID>', with the keys that its commitments cover, if
%% it has the ID.
reply(Peer, ID, Opts) ->
    maybe
        {ok, Reply} ?= hb_http:get(Peer, <<"/", ID/binary>>, Opts),
        {ok, Msg} ?= hb_message:with_only_committed(Reply, Opts),
        true ?=
            hb_store_remote_node:has_id(Msg, ID, Opts)
                orelse {error, not_found},
        {ok, Msg}
    end.

%% The node's options, with a request to a peer bounded by the store's
%% `timeout'.
peer_opts(Store, Opts) ->
    Timeout =
        hb_util:int(hb_maps:get(<<"timeout">>, Store, ?DEFAULT_TIMEOUT, Opts)),
    Opts#{
        <<"http-client-connect-timeout">> => Timeout,
        <<"http-client-send-timeout">> => Timeout
    }.

%%% Tests

-ifdef(TEST).

%% A node with a store of its own that holds the given messages.
peer(Msgs) ->
    Store = hb_test_utils:test_store(),
    lists:foreach(
        fun(Msg) -> {ok, _} = hb_cache:write(Msg, #{ <<"store">> => Store }) end,
        Msgs
    ),
    {
        hb_http_server:start_node(#{
            <<"store">> => [Store],
            <<"priv-wallet">> => ar_wallet:new(),
            <<"port">> => 0
        }),
        Store
    }.

%% The options of a node with a local store of its own that reads the peers
%% through `hb_store_device', untrusted.
opts(Peers) ->
    opts(Peers, #{}).
opts(Peers, StoreOpts) ->
    #{
        <<"store">> => [
            hb_test_utils:test_store(),
            StoreOpts#{
                <<"store-module">> => hb_store_device,
                <<"device">> => <<"peer-store@1.0">>,
                <<"access">> => [<<"read">>],
                <<"peers">> => Peers
            }
        ]
    }.

%% A message signed by a wallet, and a message whose only commitment has no
%% committer and is made by a device other than `httpsig@1.0', so that its ID
%% is not the ID of its keys: a `lbry@1.0' blob. Each with a key to compare.
messages() ->
    Signed =
        hb_message:commit(
            #{ <<"kind">> => <<"signed">> },
            #{ <<"priv-wallet">> => ar_wallet:new() }
        ),
    Unsigned =
        hb_message:convert(
            crypto:strong_rand_bytes(64),
            <<"structured@1.0">>,
            #{ <<"device">> => <<"lbry@1.0">>, <<"type">> => <<"blob">> },
            #{}
        ),
    ?assertNotEqual(id(Unsigned), hb_message:id(Unsigned, none, #{})),
    [{Signed, <<"kind">>}, {Unsigned, <<"blob-hash">>}].

id(Msg) ->
    [ID] = maps:keys(maps:get(<<"commitments">>, Msg)),
    ID.

%% A message read by its ID through the peer keeps the commitment with that
%% ID, signed or not, and verifies.
read_keeps_commitments_test() ->
    Msgs = messages(),
    {Node, _} = peer([Msg || {Msg, _} <- Msgs]),
    Opts = opts([Node]),
    lists:foreach(
        fun({Expected, Key}) ->
            ID = id(Expected),
            {ok, Read} = hb_cache:read(ID, Opts),
            Msg = hb_cache:ensure_all_loaded(Read, Opts),
            ?assertEqual(maps:get(Key, Expected), hb_maps:get(Key, Msg, Opts)),
            ?assert(maps:is_key(ID, maps:get(<<"commitments">>, Msg))),
            ?assert(hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, Opts))
        end,
        Msgs
    ).

%% A peer that serves a changed message for an ID, or another message, is not
%% believed, and what it serves is not kept in the local store. The next peer
%% is asked.
wrong_replies_are_not_found_test() ->
    Msgs = [{Signed, _}, {Unsigned, _}] = messages(),
    {Good, _} = peer([Signed, Unsigned]),
    {Bad, BadStore} = peer([Signed, Unsigned]),
    % The bad peer serves the signed message with another value under a key,
    SignedPath = hb_message:id(Signed, none, #{}),
    ok =
        hb_store:write(
            BadStore,
            #{ <<SignedPath/binary, "/kind">> => <<"changed">> },
            #{}
        ),
    % and the signed message for the ID of the unsigned one.
    ok = hb_cache:link(id(Signed), id(Unsigned), #{ <<"store">> => BadStore }),
    lists:foreach(
        fun({Msg, Key}) ->
            ID = id(Msg),
            Opts = #{ <<"store">> := [Local | _] } = opts([Bad]),
            ?assertEqual({error, not_found}, hb_cache:read(ID, Opts)),
            ?assertEqual(
                {error, not_found},
                hb_cache:read(ID, #{ <<"store">> => [Local] })
            ),
            BothOpts = opts([Bad, Good]),
            {ok, Read} = hb_cache:read(ID, BothOpts),
            ?assertEqual(maps:get(Key, Msg), hb_maps:get(Key, Read, BothOpts))
        end,
        Msgs
    ).

%% Only IDs are read, and only from the peers given.
only_ids_from_peers_test() ->
    [{Msg, _} | _] = messages(),
    {Node, _} = peer([Msg]),
    ?assertEqual({error, not_found}, hb_cache:read(id(Msg), opts([]))),
    ?assertEqual(
        {error, not_found},
        hb_cache:read(hb_util:human_id(crypto:strong_rand_bytes(32)), opts([Node]))
    ),
    ?assertEqual(
        {error, not_found},
        read(#{ <<"peers">> => [Node] }, #{ <<"read">> => <<"kind">> }, #{})
    ).

%% A peer that does not answer is given up on after the store's `timeout'.
timeout_test() ->
    {ok, Listen} = gen_tcp:listen(0, [binary, {active, false}]),
    {ok, Port} = inet:port(Listen),
    Silent = <<"http://127.0.0.1:", (integer_to_binary(Port))/binary>>,
    [{Msg, _} | _] = messages(),
    Start = erlang:monotonic_time(millisecond),
    ?assertEqual(
        {error, not_found},
        hb_cache:read(id(Msg), opts([Silent], #{ <<"timeout">> => 500 }))
    ),
    ?assert(erlang:monotonic_time(millisecond) - Start < 3000),
    gen_tcp:close(Listen).

%% A peer whose reply cannot be read is passed over: here its
%% `signature-input' has a string that does not end.
unreadable_reply_test() ->
    [{Msg, Key} | _] = messages(),
    {Good, _} = peer([Msg]),
    {ok, Listen} = gen_tcp:listen(0, [binary, {active, false}]),
    {ok, Port} = inet:port(Listen),
    Reply =
        <<
            "HTTP/1.1 200 OK\r\n",
            "signature: comm-x=:AA==:\r\n",
            "signature-input: comm-x=(\"kind\");alg=\"httpsig@1.0\r\n",
            "kind: signed\r\n",
            "content-length: 0\r\n",
            "connection: close\r\n\r\n"
        >>,
    Server = spawn(fun() -> serve(Listen, Reply) end),
    ok = gen_tcp:controlling_process(Listen, Server),
    Bad = <<"http://127.0.0.1:", (integer_to_binary(Port))/binary>>,
    ?assertEqual({error, not_found}, hb_cache:read(id(Msg), opts([Bad]))),
    Opts = opts([Bad, Good]),
    {ok, Read} = hb_cache:read(id(Msg), Opts),
    ?assertEqual(maps:get(Key, Msg), hb_maps:get(Key, Read, Opts)),
    exit(Server, kill).

%% Answer every request on a socket with the same bytes.
serve(Listen, Reply) ->
    {ok, Socket} = gen_tcp:accept(Listen),
    {ok, _Request} = gen_tcp:recv(Socket, 0),
    ok = gen_tcp:send(Socket, Reply),
    gen_tcp:close(Socket),
    serve(Listen, Reply).

-endif.
