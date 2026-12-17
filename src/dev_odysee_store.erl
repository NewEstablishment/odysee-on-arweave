%%% @doc The legacy Odysee store: LBRY transactions, stream descriptors and
%%% blobs, read by their IDs through `hb_store_device'. A node lists it after
%%% its own stores:
%%% ```
%%%     #{
%%%         <<"store-module">> => hb_store_device,
%%%         <<"device">> => <<"odysee-store@1.0">>,
%%%         <<"access">> => [<<"read">>],
%%%         <<"index-store">> => #{ <<"store-module">> => hb_store_lmdb, ... }
%%%     }
%%% '''
%%% `read' of an ID gives the unit that has it, if the store knows one:
%%% <ul>
%%%   <li>the stream descriptor whose ID it is, once a transaction read here
%%%       named it as a stream's `sd-hash';</li>
%%%   <li>the blob whose ID it is, once a descriptor read here listed it;</li>
%%%   <li>else the transaction whose display-order txid it is, if the LBRY SDK
%%%       has one.</li>
%%% </ul>
%%% The store records the SHA-384 of each descriptor and blob that it learns
%%% of in its `index-store', under `~odysee-store@1.0/descriptors/<ID>' and
%%% `~odysee-store@1.0/blobs/<ID>'. An ID is the SHA-256 of the SHA-384 that it
%%% records, so a record cannot name another unit. Units are built by
%%% `lib_lbry_commitment' from the bytes the sources give, with the one
%%% `lbry@1.0' commitment whose key is their ID (see `docs/lbry-units.md').
%%%
%%% The sources are options of the store message: `lbry-proxy-node' (the SDK,
%%% for transactions) with `lbry-proxy-timeout' and `lbry-proxy-retries',
%%% `blob-node' and `edge-token' (for descriptors and blobs), and
%%% `http-client'.
-module(dev_odysee_store).
-implements(<<"odysee-store@1.0">>).
-device_libraries([
    lib_odysee_client, lib_lbry_attestation, lib_lbry_claim_proto,
    lib_lbry_commitment, lib_lbry_stream_descriptor, lib_lbry_tx
]).
-export([read/3]).
-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").
-endif.

-define(DEFAULT_BLOB_NODE, <<"http://blobcache-eu.odycdn.com:5569">>).

%% @doc Read the unit that has an ID.
read(Store, #{ <<"read">> := ID }, Opts) ->
    case hb_util:is_human_id(ID) of
        true -> read_id(Store, ID, Opts);
        false -> {error, not_found}
    end;
read(_Store, _Req, _Opts) ->
    {error, not_found}.

read_id(Store, ID, Opts) ->
    case recorded(Store, <<"descriptors">>, ID, Opts) of
        {ok, SDHash} -> descriptor(Store, SDHash, Opts);
        _ ->
            case recorded(Store, <<"blobs">>, ID, Opts) of
                {ok, Hash} -> blob(Store, Hash, Opts);
                _ -> transaction(Store, ID, Opts)
            end
    end.

%% The transaction whose display-order txid is the ID, with the descriptor of
%% each of its streams recorded.
transaction(Store, ID, Opts) ->
    TxID = hb_util:to_hex(hb_util:native_id(ID)),
    case lib_odysee_client:transaction_show(TxID, client_opts(Store, Opts)) of
        {ok, #{ <<"hex">> := Hex }} ->
            maybe
                {ok, Msg} ?=
                    lib_lbry_commitment:transaction_message(binary:decode_hex(Hex)),
                true ?=
                    maps:is_key(ID, maps:get(<<"commitments">>, Msg))
                        orelse {error, not_found},
                record(
                    Store,
                    <<"descriptors">>,
                    [
                        SDHash
                    ||
                        #{ <<"sd-hash">> := SDHash } <-
                            maps:values(maps:get(<<"outputs">>, Msg, #{}))
                    ],
                    Opts
                ),
                {ok, Msg}
            end;
        {ok, _NoTransaction} ->
            {error, not_found};
        Error ->
            Error
    end.

%% The stream descriptor with a `sd_hash', with each of its blobs recorded.
descriptor(Store, SDHash, Opts) ->
    maybe
        {ok, Raw} ?= blob_bytes(Store, SDHash, Opts),
        {ok, #{ <<"blobs">> := Blobs }} ?= lib_lbry_stream_descriptor:parse(Raw),
        {ok, Msg} ?= lib_lbry_commitment:descriptor_message(Raw),
        record(
            Store,
            <<"blobs">>,
            [Hash || #{ <<"blob-hash">> := Hash } <- Blobs],
            Opts
        ),
        {ok, Msg}
    end.

%% The blob with a hash.
blob(Store, Hash, Opts) ->
    maybe
        {ok, Data} ?= blob_bytes(Store, Hash, Opts),
        {ok, lib_lbry_commitment:blob_message(Data)}
    end.

%% The SHA-384 that the index records for an ID.
recorded(Store, Kind, ID, Opts) ->
    hb_store:read(index(Store, Opts), index_key(Kind, ID), Opts).

%% Record the ID of each SHA-384.
record(Store, Kind, Hashes, Opts) ->
    hb_store:write(
        index(Store, Opts),
        maps:from_list(
            [
                {
                    index_key(
                        Kind,
                        lib_lbry_commitment:commitment_id(binary:decode_hex(Hash))
                    ),
                    Hash
                }
            ||
                Hash <- Hashes
            ]
        ),
        Opts
    ).

index(Store, Opts) ->
    hb_maps:get(<<"index-store">>, Store, [], Opts).

index_key(Kind, ID) ->
    <<"~odysee-store@1.0/", Kind/binary, "/", ID/binary>>.

%% The bytes of the LBRY blob with a hash, from the blob node. Bytes with
%% another hash are not the blob.
blob_bytes(Store, Hash, Opts) ->
    Request =
        #{
            peer => hb_maps:get(<<"blob-node">>, Store, ?DEFAULT_BLOB_NODE, Opts),
            path => blob_path(Store, Hash, Opts),
            method => <<"GET">>,
            headers => #{},
            body => <<>>
        },
    case hb_http_client:request(Request, client_opts(Store, Opts)) of
        {ok, 200, _Headers, Body} ->
            maybe
                ok ?= lib_lbry_stream_descriptor:verify_blob_hash(Hash, Body),
                {ok, Body}
            end;
        {ok, 404, _Headers, _Body} ->
            {error, not_found};
        {ok, Status, _Headers, _Body} when Status >= 500 ->
            {failure, {http_status, Status}};
        {ok, Status, _Headers, _Body} ->
            {error, {http_status, Status}};
        {error, Reason} ->
            {failure, Reason}
    end.

blob_path(Store, Hash, Opts) ->
    case hb_maps:get(<<"edge-token">>, Store, not_found, Opts) of
        not_found ->
            <<"/blob?hash=", Hash/binary>>;
        Token ->
            Query =
                unicode:characters_to_binary(
                    uri_string:compose_query([
                        {<<"hash">>, Hash},
                        {<<"edge_token">>, hb_util:bin(Token)}
                    ])
                ),
            <<"/blob?", Query/binary>>
    end.

%% The node's options, with the store's choice of SDK, its timeout and retries,
%% and HTTP client.
client_opts(Store, Opts) ->
    maps:merge(
        Opts,
        hb_maps:with(
            [
                <<"lbry-proxy-node">>, <<"lbry-proxy-timeout">>,
                <<"lbry-proxy-retries">>, <<"http-client">>
            ],
            Store,
            Opts
        )
    ).

%%% Tests

-ifdef(TEST).

%% An SDK that knows the given transactions, and a blob node that has the
%% given blobs, keyed by their SHA-384 in hex.
sources(Txs, Blobs) ->
    {ok, Server, Handle} =
        hb_mock_server:start([
            {"/api/v1/proxy", proxy, fun(Req) ->
                Params = maps:get(<<"params">>, hb_json:decode(maps:get(<<"body">>, Req))),
                Result =
                    case maps:find(maps:get(<<"txid">>, Params), Txs) of
                        {ok, Raw} -> #{ <<"hex">> => hb_util:to_hex(Raw) };
                        error ->
                            #{
                                <<"code">> => 404,
                                <<"message">> => <<"transaction not found">>,
                                <<"success">> => false
                            }
                    end,
                {200, dev_odysee_store_fixtures:proxy_result(Result)}
            end},
            {"/blob", blob, fun(Req) ->
                <<"hash=", Hash/binary>> = maps:get(<<"qs">>, Req),
                case maps:find(Hash, Blobs) of
                    {ok, Bytes} -> {200, Bytes};
                    error -> {404, <<"not found">>}
                end
            end}
        ]),
    Store =
        #{
            <<"store-module">> => hb_store_device,
            <<"device">> => <<"odysee-store@1.0">>,
            <<"access">> => [<<"read">>],
            <<"index-store">> => hb_test_utils:test_store(),
            <<"lbry-proxy-node">> => Server,
            <<"blob-node">> => Server,
            <<"http-client">> => httpc
        },
    {Store, Handle}.

%% A stream's transaction, its descriptor and its one data blob.
stream() ->
    Fixture = dev_odysee_store_fixtures:stream_fixture(),
    {Descriptor, SDHash, BlobHash, Blob} = maps:get(descriptor, Fixture),
    Tx = maps:get(stream_tx, Fixture),
    {
        #{ maps:get(stream_txid, Fixture) => Tx },
        #{ SDHash => Descriptor, BlobHash => Blob },
        [
            lib_lbry_commitment:transaction_message(Tx),
            lib_lbry_commitment:descriptor_message(Descriptor),
            {ok, lib_lbry_commitment:blob_message(Blob)}
        ]
    }.

id(Msg) ->
    [ID] = maps:keys(maps:get(<<"commitments">>, Msg)),
    ID.

%% Through `hb_store_device', untrusted, a node reads a transaction by its ID,
%% then its stream's descriptor, then the descriptor's blob, each verifying.
units_by_id_test() ->
    {Txs, Blobs, Units} = stream(),
    {Store, Handle} = sources(Txs, Blobs),
    try
        Opts = #{ <<"store">> => [Store] },
        lists:foreach(
            fun({ok, Expected}) ->
                {ok, Msg} = hb_cache:read(id(Expected), Opts),
                Loaded = hb_cache:ensure_all_loaded(Msg, Opts),
                ?assertEqual(Expected, Loaded),
                ?assert(hb_message:verify(Loaded, #{ <<"ids">> => <<"all">> }, Opts))
            end,
            Units
        )
    after
        hb_mock_server:stop(Handle)
    end.

%% A descriptor or blob ID that no unit read here named is not found, and
%% neither is an ID that the SDK has no transaction for.
unknown_ids_are_not_found_test() ->
    {Txs, Blobs, [_Tx, {ok, Descriptor}, {ok, Blob}]} = stream(),
    {Store, Handle} = sources(Txs, Blobs),
    try
        Opts = #{ <<"store">> => [Store] },
        lists:foreach(
            fun(ID) -> ?assertEqual({error, not_found}, hb_cache:read(ID, Opts)) end,
            [id(Descriptor), id(Blob), hb_util:human_id(<<1:256>>)]
        ),
        ?assertEqual(
            {error, not_found},
            read(Store, #{ <<"read">> => <<"odysee/claim-id/x">> }, Opts)
        )
    after
        hb_mock_server:stop(Handle)
    end.

%% Bytes from a blob node that do not have the hash asked for are not served.
tampered_blob_is_not_served_test() ->
    {Txs, Blobs, [{ok, Tx}, {ok, Descriptor}, {ok, Blob}]} = stream(),
    BlobHash = maps:get(<<"blob-hash">>, Blob),
    {Store, Handle} =
        sources(Txs, Blobs#{ BlobHash => <<"tampered blob bytes">> }),
    try
        Opts = #{ <<"store">> => [Store] },
        {ok, _} = hb_cache:read(id(Tx), Opts),
        {ok, _} = hb_cache:read(id(Descriptor), Opts),
        ?assertMatch({error, _}, hb_cache:read(id(Blob), Opts))
    after
        hb_mock_server:stop(Handle)
    end.

%% The SDK is given up on after the store's own `lbry-proxy-timeout'.
proxy_timeout_test() ->
    {ok, Server, Handle} =
        hb_mock_server:start([
            {"/api/v1/proxy", proxy, fun(_Req) ->
                timer:sleep(250),
                {200, <<"{}">>}
            end}
        ]),
    try
        Store =
            #{
                <<"store-module">> => hb_store_device,
                <<"device">> => <<"odysee-store@1.0">>,
                <<"access">> => [<<"read">>],
                <<"index-store">> => hb_test_utils:test_store(),
                <<"lbry-proxy-node">> => Server,
                <<"lbry-proxy-timeout">> => 50,
                <<"http-client">> => httpc
            },
        Started = erlang:monotonic_time(millisecond),
        ?assertEqual(
            {failure, timeout},
            read(Store, #{ <<"read">> => hb_util:human_id(<<1:256>>) }, #{})
        ),
        ?assert(erlang:monotonic_time(millisecond) - Started < 200)
    after
        hb_mock_server:stop(Handle)
    end.

%% A node serves the units by their IDs over HTTP, and they verify on the
%% client.
units_over_http_test() ->
    {Txs, Blobs, Units} = stream(),
    {Store, Handle} = sources(Txs, Blobs),
    try
        Node =
            hb_http_server:start_node(#{
                <<"store">> => [hb_test_utils:test_store(), Store],
                <<"priv-wallet">> => ar_wallet:new()
            }),
        ClientOpts = #{ <<"store">> => [hb_test_utils:test_store()] },
        lists:foreach(
            fun({ok, Expected}) ->
                ID = id(Expected),
                {ok, Reply} = hb_http:get(Node, <<"/", ID/binary>>, ClientOpts),
                Loaded = hb_cache:ensure_all_loaded(Reply, ClientOpts),
                ?assert(maps:is_key(ID, maps:get(<<"commitments">>, Loaded))),
                ?assert(
                    hb_message:verify(Loaded, #{ <<"ids">> => <<"all">> }, ClientOpts)
                )
            end,
            Units
        )
    after
        hb_mock_server:stop(Handle)
    end.

-endif.
