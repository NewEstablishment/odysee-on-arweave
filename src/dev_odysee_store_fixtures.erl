%%% @doc Shared LBRY test fixtures: a stream claim transaction, the stream
%%% descriptor and blob it names, and SDK proxy replies. Test-only; every
%%% function is compiled under TEST and used from other modules' EUnit
%%% blocks.
-module(dev_odysee_store_fixtures).

-ifdef(TEST).
-export([stream_fixture/0, proxy_result/1]).

%% @doc An unsigned stream claim transaction whose claim names the sample
%% descriptor, and that descriptor with its one data blob.
stream_fixture() ->
    Descriptor = {_, DescriptorHash, _, _} = sample_descriptor(),
    StreamProto =
        proto_field(1,
            proto_field(1,
                proto_field(6, binary:decode_hex(DescriptorHash)))),
    StreamTx =
        create_claim_tx(<<1:256>>, <<"video">>, <<0, StreamProto/binary>>),
    #{
        descriptor => Descriptor,
        stream_tx => StreamTx,
        stream_txid => lib_lbry_tx:txid(StreamTx)
    }.

proxy_result(Result) ->
    hb_json:encode(#{
        <<"jsonrpc">> => <<"2.0">>,
        <<"result">> => Result,
        <<"id">> => 1
    }).

create_claim_tx(PrevHash, Name, Claim) ->
    Script = <<
        16#b5,
        (script_push(Name))/binary,
        (script_push(Claim))/binary,
        16#6d, 16#75
    >>,
    <<1:32/little-signed,
        1,
        PrevHash/binary,
        0:32/little,
        0,
        16#ffffffff:32/little,
        1,
        0:64/little,
        (byte_size(Script)),
        Script/binary,
        0:32/little>>.

proto_field(Number, Value) ->
    FieldKey = (Number bsl 3) bor 2,
    <<(proto_varint(FieldKey))/binary,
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

sample_descriptor() ->
    sample_descriptor(<<"sample blob">>).

sample_descriptor(Plaintext) ->
    Key = <<0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15>>,
    IV = <<16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31>>,
    BlobBytes =
        crypto:crypto_one_time(
            aes_128_cbc,
            Key,
            IV,
            pkcs7_pad(Plaintext),
            true
        ),
    BlobHash = lib_lbry_stream_descriptor:blob_hash(BlobBytes),
    RawDescriptor =
        hb_json:encode(#{
            <<"stream_type">> => <<"lbryfile">>,
            <<"stream_name">> => hb_util:to_hex(<<"sample.mp4">>),
            <<"key">> => hb_util:to_hex(Key),
            <<"suggested_file_name">> => hb_util:to_hex(<<"sample.mp4">>),
            <<"stream_hash">> => lib_lbry_stream_descriptor:blob_hash(<<"stream">>),
            <<"blobs">> => [
                #{
                    <<"length">> => byte_size(BlobBytes),
                    <<"blob_num">> => 0,
                    <<"iv">> => hb_util:to_hex(IV),
                    <<"blob_hash">> => BlobHash
                },
                #{
                    <<"length">> => 0,
                    <<"blob_num">> => 1,
                    <<"iv">> => hb_util:to_hex(<<0:128>>)
                }
            ]
        }),
    DescriptorHash = lib_lbry_stream_descriptor:blob_hash(RawDescriptor),
    {RawDescriptor, DescriptorHash, BlobHash, BlobBytes}.

pkcs7_pad(Plaintext) ->
    PadLen = 16 - (byte_size(Plaintext) rem 16),
    <<Plaintext/binary, (binary:copy(<<PadLen>>, PadLen))/binary>>.
-endif.
