%%% @doc A read-only store sourcing encrypted LBRY blobs by SHA-384 blob
%%% hash from a blob cache node. The returned bytes are re-hashed locally
%%% and only surface as a message carrying a native `lbry@1.0' commitment
%%% with `blob' evidence when they match the requested hash.
-module(dev_odysee_store_blob).
-export([read/3]).

-define(DEFAULT_NODE, <<"http://blobcache-eu.odycdn.com:5569">>).

%% @doc Read a blob by SHA-384 hash and return it as a HyperBEAM message
%% carrying the encrypted bytes under `data' and a native `lbry@1.0'
%% `blob'-evidence commitment. The hash of the returned bytes is verified
%% before the message is constructed; mismatching bytes never leave the
%% store.
read(StoreOpts, #{ <<"read">> := Key }, NodeOpts) ->
    case normalize_hash_key(Key) of
        {ok, Hash} ->
            case fixture(StoreOpts, Hash, NodeOpts) of
                not_found ->
                    case hb_store_remote_node:read_local_cache(StoreOpts, Hash, NodeOpts) of
                        {ok, Msg} ->
                            %% This could be skipped if we fully trust the store
                            %% will not serve invalid data.
                            case verify_cached_blob(StoreOpts, Hash, Msg, NodeOpts) of
                                {ok, VerifiedMsg} -> {ok, VerifiedMsg};
                                _ -> read_live(StoreOpts, Hash, NodeOpts)
                            end;
                        _ ->
                            read_live(StoreOpts, Hash, NodeOpts)
                    end;
                Result -> Result
            end;
        error ->
            {error, not_found}
    end.

read_live(StoreOpts, NormalizedHash, NodeOpts) ->
    case request(StoreOpts, NormalizedHash, NodeOpts) of
      {ok, 200, _Headers, Body} ->
          case lib_lbry_stream_descriptor:verify_blob_hash(NormalizedHash, Body) of
              ok ->
                  Msg = lib_lbry_commitment:blob_message(NormalizedHash, Body),
                  lib_odysee_util:cache_linked(
                      StoreOpts,
                      Msg,
                      [NormalizedHash]
                  ),
                  {ok, Msg};
              Error ->
                  Error
          end;
      {ok, 403, _Headers, _Body} ->
          {error, protected};
      {ok, 404, _Headers, _Body} ->
          {error, not_found};
      {ok, Status, _Headers, _Body} when Status >= 500 ->
          {failure, {http_status, Status}};
      {ok, Status, _Headers, _Body} ->
          {error, {http_status, Status}};
      {error, Reason} ->
          {failure, Reason}
    end.

verify_cached_blob(StoreOpts, Hash, Msg, NodeOpts) ->
    try
        CacheOpts = lib_odysee_util:local_cache_opts(StoreOpts, NodeOpts),
        Loaded = hb_cache:ensure_all_loaded(Msg, CacheOpts),
        case blob_bytes(Loaded, CacheOpts) of
            Bytes when is_binary(Bytes) ->
                case lib_lbry_stream_descriptor:verify_blob_hash(Hash, Bytes) of
                    ok -> {ok, lib_lbry_commitment:blob_message(Hash, Bytes)};
                    _ -> not_found
                end;
            _ ->
                not_found
        end
    catch
        _:_ -> not_found
    end.

fixture(StoreOpts, Hash, Opts) ->
    Fixtures = hb_maps:get(<<"fixtures">>, StoreOpts, #{}, Opts),
    Keys = [Hash, <<"lbry/blob/", Hash/binary>>, <<"odysee/blob/", Hash/binary>>],
    case first_fixture(Keys, Fixtures, Opts) of
        not_found ->
            not_found;
        Msg0 ->
            Msg =
                case is_map(Msg0) of
                    true -> Msg0;
                    false -> hb_cache:ensure_all_loaded(Msg0, Opts)
                end,
            case blob_bytes(Msg, Opts) of
                Bytes when is_binary(Bytes) ->
                    case lib_lbry_stream_descriptor:verify_blob_hash(Hash, Bytes) of
                        ok -> {ok, lib_lbry_commitment:blob_message(Hash, Bytes)};
                        Error -> Error
                    end;
                _ ->
                    {error, missing_blob_data}
            end
    end.

first_fixture([], _Fixtures, _Opts) ->
    not_found;
first_fixture([Key | Rest], Fixtures, Opts) ->
    case hb_maps:get(Key, Fixtures, not_found, Opts) of
        not_found -> first_fixture(Rest, Fixtures, Opts);
        Msg -> Msg
    end.

blob_bytes(Msg, Opts) when is_map(Msg) ->
    case hb_maps:get(<<"data">>, Msg, not_found, Opts) of
        Bytes when is_binary(Bytes) -> Bytes;
        _ -> hb_maps:get(<<"body">>, Msg, not_found, Opts)
    end;
blob_bytes(Bytes, _Opts) when is_binary(Bytes) ->
    Bytes;
blob_bytes(_Msg, _Opts) ->
    not_found.

request(StoreOpts, Hash, NodeOpts) ->
    Node = hb_maps:get(<<"node">>, StoreOpts, ?DEFAULT_NODE, NodeOpts),
    Path = blob_path(Hash, StoreOpts, NodeOpts),
    HTTPOpts =
        case hb_maps:get(<<"http-client">>, StoreOpts, not_found, NodeOpts) of
            not_found -> NodeOpts;
            Client -> NodeOpts#{ <<"http-client">> => Client }
        end,
    hb_http_client:request(
        #{
            peer => Node,
            path => Path,
            method => <<"GET">>,
            headers => #{},
            body => <<>>
        },
        HTTPOpts
    ).

blob_path(Hash, StoreOpts, Opts) ->
    case hb_maps:get(<<"edge-token">>, StoreOpts, not_found, Opts) of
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

normalize_hash_key(<<"/", Rest/binary>>) ->
    normalize_hash_key(Rest);
normalize_hash_key(<<"lbry/blob/", Hash/binary>>) ->
    normalize_hash_key(Hash);
normalize_hash_key(<<"odysee/blob/", Hash/binary>>) ->
    normalize_hash_key(Hash);
normalize_hash_key(Hash) when is_binary(Hash) ->
    case lib_odysee_util:valid_hex(Hash, 48) of
        true -> {ok, hb_util:to_lower(Hash)};
        false -> error
    end;
normalize_hash_key(_) ->
    error.

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

read_returns_committed_blob_message_test() ->
    application:ensure_all_started(inets),
    Body = <<"encrypted bytes">>,
    Hash = lib_lbry_stream_descriptor:blob_hash(Body),
    {ok, Server, Handle} = hb_mock_server:start([{"/blob", blob, {200, Body}}]),
    try
        Store = #{ <<"node">> => Server },
        {ok, Msg} =
            read(Store, #{ <<"read">> => Hash }, #{ <<"http-client">> => httpc }),
        ?assertEqual(Body, maps:get(<<"data">>, Msg)),
        ?assertEqual(Hash, maps:get(<<"blob-hash">>, Msg)),
        [Commitment] = maps:values(maps:get(<<"commitments">>, Msg)),
        ?assertEqual(<<"lbry@1.0">>, maps:get(<<"commitment-device">>, Commitment)),
        ?assertEqual(<<"blob">>, maps:get(<<"evidence">>, Commitment)),
        ?assert(verify_lbry_message(Msg))
    after
        hb_mock_server:stop(Handle)
    end.

device_read_returns_blob_message_test() ->
    application:ensure_all_started(inets),
    Body = <<"encrypted bytes">>,
    Hash = lib_lbry_stream_descriptor:blob_hash(Body),
    {ok, Server, Handle} = hb_mock_server:start([{"/blob", blob, {200, Body}}]),
    try
        Store = (dev_odysee_store_fixtures:store(<<"blob">>))#{
            <<"node">> => Server,
            <<"http-client">> => httpc
        },
        {ok, Msg} = hb_ao:resolve(
            Store,
            #{ <<"path">> => <<"read">>, <<"read">> => Hash },
            #{ <<"hashpath">> => ignore }
        ),
        ?assertEqual(Body, maps:get(<<"data">>, Msg)),
        ?assert(verify_lbry_message(Msg))
    after
        hb_mock_server:stop(Handle)
    end.

read_serves_cached_blob_without_server_test_() ->
    {timeout, 60, fun read_serves_cached_blob_without_server/0}.

read_serves_cached_blob_without_server() ->
    application:ensure_all_started(inets),
    Body = <<"encrypted bytes">>,
    Hash = lib_lbry_stream_descriptor:blob_hash(Body),
    Cache = #{
        <<"store-module">> => hb_store_volatile,
        <<"name">> => <<"lbry-blob-cache-test">>
    },
    ok = hb_store:start(Cache),
    {ok, Server, Handle} = hb_mock_server:start([{"/blob", blob, {200, Body}}]),
    Store = (dev_odysee_store_fixtures:store(<<"blob">>))#{
        <<"node">> => Server,
        <<"http-client">> => httpc,
        <<"local-store">> => Cache
    },
    NodeOpts = #{ <<"http-client">> => httpc, <<"store">> => [Cache] },
    try
        {ok, First} = read(Store, #{ <<"read">> => Hash }, NodeOpts),
        {ok, Cached0} = hb_cache:read(Hash, #{ <<"store">> => [Cache] }),
        Cached = hb_cache:ensure_all_loaded(Cached0, #{ <<"store">> => [Cache] }),
        ?assertEqual(Body, maps:get(<<"data">>, Cached)),
        hb_mock_server:stop(Handle),
        {ok, Second} = read(Store, #{ <<"read">> => Hash }, NodeOpts),
        ?assertEqual(maps:get(<<"data">>, First), maps:get(<<"data">>, Second)),
        ?assert(verify_lbry_message(Second))
    after
        hb_store:stop(Cache)
    end.

read_refetches_on_corrupted_blob_cache_entry_test_() ->
    {timeout, 60, fun read_refetches_on_corrupted_blob_cache_entry/0}.

read_refetches_on_corrupted_blob_cache_entry() ->
    application:ensure_all_started(inets),
    Body = <<"encrypted bytes">>,
    Hash = lib_lbry_stream_descriptor:blob_hash(Body),
    Cache = #{
        <<"store-module">> => hb_store_volatile,
        <<"name">> => <<"lbry-blob-corrupt-cache-test">>
    },
    ok = hb_store:start(Cache),
    {ok, Server, Handle} = hb_mock_server:start([{"/blob", blob, {200, Body}}]),
    Store = (dev_odysee_store_fixtures:store(<<"blob">>))#{
        <<"node">> => Server,
        <<"http-client">> => httpc,
        <<"local-store">> => Cache
    },
    NodeOpts = #{ <<"http-client">> => httpc, <<"store">> => [Cache] },
    try
        ok = hb_store:write([Cache], #{ Hash => <<"garbage">> }, NodeOpts),
        {ok, Msg} = read(Store, #{ <<"read">> => Hash }, NodeOpts),
        ?assertEqual(Body, maps:get(<<"data">>, Msg)),
        {ok, Cached0} = hb_cache:read(Hash, #{ <<"store">> => [Cache] }),
        Cached = hb_cache:ensure_all_loaded(Cached0, #{ <<"store">> => [Cache] }),
        ?assertEqual(Body, maps:get(<<"data">>, Cached))
    after
        hb_mock_server:stop(Handle),
        hb_store:stop(Cache)
    end.

read_rejects_hash_mismatch_test() ->
    application:ensure_all_started(inets),
    Body = <<"encrypted bytes">>,
    Hash = lib_lbry_stream_descriptor:blob_hash(<<"expected bytes">>),
    {ok, Server, Handle} = hb_mock_server:start([{"/blob", blob, {200, Body}}]),
    try
        Store = #{ <<"node">> => Server },
        ?assertMatch(
            {error, {hash_mismatch, Hash, _}},
            read(Store, #{ <<"read">> => Hash }, #{ <<"http-client">> => httpc })
        )
    after
        hb_mock_server:stop(Handle)
    end.

edge_token_is_query_encoded_test() ->
    Body = <<"encrypted bytes">>,
    Hash = lib_lbry_stream_descriptor:blob_hash(Body),
    {ok, Server, Handle} = hb_mock_server:start([
        {"/blob", blob, {200, Body}}
    ]),
    try
        Store = (dev_odysee_store_fixtures:store(<<"blob">>))#{
            <<"node">> => Server,
            <<"edge-token">> => <<"a+b&c">>
        },
        {ok, #{ <<"data">> := Body }} =
            read(Store, #{ <<"read">> => Hash }, #{ <<"http-client">> => httpc }),
        [Req] = hb_mock_server:get_requests(Handle, blob),
        ?assertEqual(<<"hash=", Hash/binary, "&edge_token=a%2Bb%26c">>, maps:get(<<"qs">>, Req))
    after
        hb_mock_server:stop(Handle)
    end.

read_rejects_non_hash_test() ->
    ?assertEqual(
        {error, not_found},
        read(#{}, #{ <<"read">> => <<"not-a-hash">> }, #{})
    ).

verify_lbry_message(Msg) ->
    lists:all(
        fun(Commitment) ->
            hb_ao:raw(<<"lbry@1.0">>, <<"verify">>, Msg, Commitment, #{})
                =:= {ok, true}
        end,
        maps:values(maps:get(<<"commitments">>, Msg))
    ).

-endif.
