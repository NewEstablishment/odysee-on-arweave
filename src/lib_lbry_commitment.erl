%%% @doc The messages of LBRY units: transactions, stream descriptors and
%%% blobs. A unit's message carries its LBRY bytes, the facts that those bytes
%%% give, and one `lbry@1.0' commitment over every key. The commitment's key is
%%% the unit's ID: the display-order txid of a transaction, and the SHA-256 of
%%% the SHA-384 of a descriptor or blob. Every fact is derived from the bytes,
%%% so `lbry@1.0' verifies a message by deriving it again. The shape is given
%%% in `docs/lbry-units.md'.
-module(lib_lbry_commitment).
-export([message/2, transaction_message/1, descriptor_message/1, blob_message/1]).
-export([commitment_id/1]).
-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").
-endif.

%% @doc The ID of a unit from its native identifier bytes. A 32-byte
%% identifier is the ID; any other is hashed with SHA-256 first, as HTTP
%% signatures derive a commitment's ID from its `signature'.
commitment_id(NativeID) when byte_size(NativeID) == 32 ->
    hb_util:human_id(NativeID);
commitment_id(NativeID) when is_binary(NativeID) ->
    hb_util:human_id(crypto:hash(sha256, NativeID)).

%% @doc The message of a unit of the given type from its LBRY bytes.
message(<<"transaction">>, Raw) -> transaction_message(Raw);
message(<<"stream-descriptor">>, Raw) -> descriptor_message(Raw);
message(<<"blob">>, Data) -> {ok, blob_message(Data)};
message(_Type, _Raw) -> {error, 'unsupported-lbry-type'}.

%% @doc The message of a transaction: its bytes, and each claim output decoded
%% under `outputs/<nout>'.
transaction_message(Raw) when is_binary(Raw) ->
    maybe
        {ok, Tx} ?= lib_lbry_tx:parse(Raw),
        Outputs =
            maps:from_list(
                [
                    {hb_util:bin(Nout), claim_output(Output)}
                ||
                    Output = #{ <<"nout">> := Nout, <<"claim-envelope">> := _ } <-
                        maps:get(<<"outputs">>, Tx)
                ]
            ),
        Msg =
            case map_size(Outputs) of
                0 -> #{ <<"raw">> => Raw };
                _ -> #{ <<"raw">> => Raw, <<"outputs">> => Outputs }
            end,
        {ok,
            with_commitment(
                Msg,
                <<"transaction">>,
                binary:decode_hex(maps:get(<<"txid">>, Tx))
            )
        }
    end.

%% @doc The facts of a claim output that its script and claim bytes give.
claim_output(Output = #{ <<"claim-envelope">> := Envelope }) ->
    maps:merge(
        maps:with(
            [<<"claim-id">>, <<"claim-op">>, <<"claim-name">>, <<"claim">>],
            Output
        ),
        maps:merge(
            maps:with([<<"signing-channel-id">>, <<"claim-signature">>], Envelope),
            maps:merge(
                value(lib_lbry_claim_proto:decode_metadata(Envelope)),
                maps:merge(
                    found(
                        <<"sd-hash">>,
                        lib_lbry_claim_proto:stream_sd_hash(Envelope)
                    ),
                    maps:merge(
                        found(<<"public-key">>, public_key(Envelope)),
                        found(
                            <<"claim-type">>,
                            lib_lbry_claim_proto:claim_type(Envelope)
                        )
                    )
                )
            )
        )
    ).

value({ok, Value}) when map_size(Value) > 0 -> #{ <<"value">> => Value };
value(_) -> #{}.

found(Key, {ok, Value}) -> #{ Key => Value };
found(_Key, _) -> #{}.

%% A channel's public key, in compressed form and lowercase hex.
public_key(Envelope) ->
    maybe
        {ok, Key} ?= lib_lbry_claim_proto:channel_public_key(Envelope),
        {ok, Compressed} ?= lib_lbry_attestation:normalize_public_key(Key),
        {ok, hb_util:to_hex(Compressed)}
    end.

%% @doc The message of a stream descriptor: its bytes and its `sd-hash'. The
%% bytes must be a valid descriptor.
descriptor_message(Raw) when is_binary(Raw) ->
    maybe
        {ok, _Descriptor} ?= lib_lbry_stream_descriptor:parse(Raw),
        SDHash = crypto:hash(sha384, Raw),
        {ok,
            with_commitment(
                #{ <<"raw">> => Raw, <<"sd-hash">> => hb_util:to_hex(SDHash) },
                <<"stream-descriptor">>,
                SDHash
            )
        }
    end.

%% @doc The message of an encrypted blob: its bytes and its `blob-hash'.
blob_message(Data) when is_binary(Data) ->
    Hash = crypto:hash(sha384, Data),
    with_commitment(
        #{ <<"data">> => Data, <<"blob-hash">> => hb_util:to_hex(Hash) },
        <<"blob">>,
        Hash
    ).

%% Commit to every key of a unit's message.
with_commitment(Msg, Type, NativeID) ->
    Msg#{
        <<"commitments">> => #{
            commitment_id(NativeID) => #{
                <<"commitment-device">> => <<"lbry@1.0">>,
                <<"type">> => Type,
                <<"signature">> => hb_util:encode(NativeID),
                <<"committed">> => lists:sort(maps:keys(Msg))
            }
        }
    }.

%%% Tests

-ifdef(TEST).

commitment_id_is_human_id_safe_test() ->
    BlobID = commitment_id(crypto:hash(sha384, <<"blob">>)),
    TxID = commitment_id(crypto:hash(sha256, <<"tx">>)),
    lists:foreach(
        fun(ID) ->
            ?assertEqual(43, byte_size(ID)),
            ?assertEqual(32, byte_size(hb_util:native_id(ID)))
        end,
        [BlobID, TxID]
    ),
    ?assertEqual(hb_util:human_id(crypto:hash(sha256, <<"tx">>)), TxID),
    ?assertEqual(
        hb_util:human_id(crypto:hash(sha256, crypto:hash(sha384, <<"blob">>))),
        BlobID
    ).

transaction_message_uses_display_order_txid_key_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = transaction_message(Raw),
    [CommitmentID] = maps:keys(maps:get(<<"commitments">>, Msg)),
    DisplayTxIDBytes =
        binary:decode_hex(
            <<"51d3cd6a27420addb648347410233931b862ab52660c1dba58806b5b0f38a460">>
        ),
    ?assertEqual(hb_util:human_id(DisplayTxIDBytes), CommitmentID).

%% A signed stream's output carries its claim, value, `sd-hash' and the
%% signature the envelope names. The payment output is not listed.
transaction_message_decodes_claim_outputs_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = transaction_message(Raw),
    ?assertEqual(Raw, maps:get(<<"raw">>, Msg)),
    #{ <<"0">> := Output } = Outputs = maps:get(<<"outputs">>, Msg),
    ?assertEqual([<<"0">>], maps:keys(Outputs)),
    ?assertEqual(
        lists:sort([
            <<"claim">>, <<"claim-id">>, <<"claim-name">>, <<"claim-op">>,
            <<"claim-signature">>, <<"claim-type">>, <<"sd-hash">>,
            <<"signing-channel-id">>, <<"value">>
        ]),
        lists:sort(maps:keys(Output))
    ),
    ?assertEqual(
        <<"9cc7f0e3de8db3b2ffd6dc0b4f1a0f0ca48a6b49">>,
        maps:get(<<"claim-id">>, Output)
    ),
    ?assertEqual(<<"create">>, maps:get(<<"claim-op">>, Output)),
    ?assertEqual(
        <<"585d54c7b82fd92043ed583c5aea18a9547028aa">>,
        maps:get(<<"signing-channel-id">>, Output)
    ),
    ?assertEqual(64, byte_size(maps:get(<<"claim-signature">>, Output))),
    ?assertEqual(
        <<"3da16b833f169c21caeb62ca66111227413f30f63c9d2f52f2a787643e086c334ee6949e05875cfe94a816aba02e492e">>,
        maps:get(<<"sd-hash">>, Output)
    ),
    ?assertEqual(<<"stream">>, maps:get(<<"claim-type">>, Output)),
    ?assertEqual(
        <<"video">>,
        maps:get(<<"stream_type">>, maps:get(<<"value">>, Output))
    ),
    ?assertEqual(
        [<<"en">>],
        maps:get(<<"languages">>, maps:get(<<"value">>, Output))
    ),
    [Commitment] = maps:values(maps:get(<<"commitments">>, Msg)),
    ?assertEqual(
        #{
            <<"commitment-device">> => <<"lbry@1.0">>,
            <<"type">> => <<"transaction">>,
            <<"signature">> =>
                hb_util:encode(
                    binary:decode_hex(
                        <<"51d3cd6a27420addb648347410233931b862ab52660c1dba58806b5b0f38a460">>
                    )
                ),
            <<"committed">> => [<<"outputs">>, <<"raw">>]
        },
        Commitment
    ).

%% A channel's output carries its type and compressed public key; a channel
%% claim with no other field has no value.
transaction_message_gives_channel_public_key_test() ->
    {Compressed, Uncompressed} = sample_channel_keys(),
    {ok, Msg} = transaction_message(channel_claim_tx(Uncompressed)),
    #{ <<"0">> := Output } = maps:get(<<"outputs">>, Msg),
    ?assertEqual(hb_util:to_hex(Compressed), maps:get(<<"public-key">>, Output)),
    ?assertEqual(<<"@channel">>, maps:get(<<"claim-name">>, Output)),
    ?assertEqual(<<"channel">>, maps:get(<<"claim-type">>, Output)),
    ?assertNot(maps:is_key(<<"value">>, Output)),
    ?assertNot(maps:is_key(<<"sd-hash">>, Output)).

%% An update names the claim it updates.
transaction_message_gives_update_claim_id_test() ->
    {ok, Msg} = transaction_message(update_claim_tx()),
    #{ <<"0">> := Output } = maps:get(<<"outputs">>, Msg),
    ?assertEqual(<<"update">>, maps:get(<<"claim-op">>, Output)),
    ClaimHash = binary:part(crypto:hash(sha256, <<"prior claim">>), 0, 20),
    ?assertEqual(
        hb_util:to_hex(list_to_binary(lists:reverse(binary_to_list(ClaimHash)))),
        maps:get(<<"claim-id">>, Output)
    ).

%% A transaction without claims is its bytes alone.
transaction_message_without_claims_test() ->
    Raw = <<1:32/little-signed, 0, 0, 0:32/little>>,
    {ok, Msg} = transaction_message(Raw),
    ?assertEqual([<<"commitments">>, <<"raw">>], lists:sort(maps:keys(Msg))).

transaction_message_rejects_truncated_bytes_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    ?assertMatch({error, _}, transaction_message(binary:part(Raw, 0, 100))).

descriptor_message_test() ->
    Raw = hb_json:encode(sample_descriptor_json()),
    {ok, Msg} = descriptor_message(Raw),
    SDHash = crypto:hash(sha384, Raw),
    ?assertEqual(Raw, maps:get(<<"raw">>, Msg)),
    ?assertEqual(hb_util:to_hex(SDHash), maps:get(<<"sd-hash">>, Msg)),
    ?assertEqual(
        [hb_util:human_id(crypto:hash(sha256, SDHash))],
        maps:keys(maps:get(<<"commitments">>, Msg))
    ),
    ?assertMatch({error, _}, descriptor_message(<<"not a descriptor">>)).

blob_message_test() ->
    Data = <<"encrypted blob bytes">>,
    Msg = blob_message(Data),
    Hash = crypto:hash(sha384, Data),
    ?assertEqual(Data, maps:get(<<"data">>, Msg)),
    ?assertEqual(hb_util:to_hex(Hash), maps:get(<<"blob-hash">>, Msg)),
    ?assertEqual(
        [hb_util:human_id(crypto:hash(sha256, Hash))],
        maps:keys(maps:get(<<"commitments">>, Msg))
    ).

sample_channel_keys() ->
    {Uncompressed, _} = crypto:generate_key(ecdh, secp256k1, <<1:256>>),
    {ar_wallet:compress_ecdsa_pubkey(Uncompressed), Uncompressed}.

sample_descriptor_json() ->
    Key = <<0:128>>,
    IV = <<1:128>>,
    Cipher = crypto:crypto_one_time(aes_128_cbc, Key, IV, <<2:128>>, true),
    #{
        <<"stream_type">> => <<"lbryfile">>,
        <<"stream_name">> => hb_util:to_hex(<<"sample.mp4">>),
        <<"key">> => hb_util:to_hex(Key),
        <<"suggested_file_name">> => hb_util:to_hex(<<"sample.mp4">>),
        <<"stream_hash">> => lib_lbry_stream_descriptor:blob_hash(<<"stream">>),
        <<"blobs">> => [
            #{
                <<"length">> => byte_size(Cipher),
                <<"blob_num">> => 0,
                <<"iv">> => hb_util:to_hex(IV),
                <<"blob_hash">> => lib_lbry_stream_descriptor:blob_hash(Cipher)
            },
            #{
                <<"length">> => 0,
                <<"blob_num">> => 1,
                <<"iv">> => hb_util:to_hex(<<0:128>>)
            }
        ]
    }.

channel_claim_tx(StoredKey) ->
    Claim = <<0, (proto_field(2, proto_field(1, StoredKey)))/binary>>,
    create_claim_tx(<<"@channel">>, Claim).

update_claim_tx() ->
    SDHash = crypto:hash(sha384, <<"updated stream">>),
    Claim = <<0, (proto_field(1, proto_field(1, proto_field(6, SDHash))))/binary>>,
    ClaimHash = binary:part(crypto:hash(sha256, <<"prior claim">>), 0, 20),
    Script = <<
        16#b7,
        (script_push(<<"sample">>))/binary,
        (script_push(ClaimHash))/binary,
        (script_push(Claim))/binary,
        16#6d, 16#6d
    >>,
    tx_with_script(Script).

create_claim_tx(Name, Claim) ->
    Script = <<
        16#b5,
        (script_push(Name))/binary,
        (script_push(Claim))/binary,
        16#6d, 16#75
    >>,
    tx_with_script(Script).

tx_with_script(Script) ->
    <<1:32/little-signed,
        1,
        0:256,
        0:32/little,
        0,
        16#ffffffff:32/little,
        1,
        0:64/little,
        (byte_size(Script)),
        Script/binary,
        0:32/little>>.

proto_field(Number, Value) ->
    Key = (Number bsl 3) bor 2,
    <<(proto_varint(Key))/binary,
        (proto_varint(byte_size(Value)))/binary,
        Value/binary>>.

proto_varint(Value) when Value < 16#80 ->
    <<Value>>;
proto_varint(Value) ->
    <<((Value band 16#7f) bor 16#80), (proto_varint(Value bsr 7))/binary>>.

script_push(Value) when byte_size(Value) < 16#4c ->
    <<(byte_size(Value)), Value/binary>>;
script_push(Value) when byte_size(Value) =< 16#ff ->
    <<16#4c, (byte_size(Value)), Value/binary>>.

-endif.
