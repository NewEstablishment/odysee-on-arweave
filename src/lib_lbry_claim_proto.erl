-module(lib_lbry_claim_proto).
-export([stream_sd_hash/1, channel_public_key/1, decode_metadata/1, v1_signature/1]).

%% @doc Decode a stream claim protobuf message into a native, Odysee-shaped
%% `value' map (title/description/thumbnail/tags/source/video/...), matching the
%% shape produced for HyperBEAM-native uploads. This lets the client parse
%% legacy and native content through one identical codepath. Returns
%% `{ok, Value}' for a stream claim. V1 decoding errors pass through to
%% the caller. V2 claims without a stream body return `not_found'.
decode_metadata(#{ <<"encoding">> := <<"v1-protobuf">>, <<"message">> := Claim }) ->
    maybe
        {ok, {Metadata, Source, Hash}} ?= v1_stream(Claim),
        {ok, v1_value(Metadata, Source, Hash)}
    end;
decode_metadata(#{ <<"message">> := Message }) ->
    decode_metadata(Message);
decode_metadata(Message) when is_binary(Message) ->
    case length_field(Message, 1) of
        {ok, Stream} ->
            {ok, stream_value(Message, Stream)};
        _ ->
            not_found
    end;
decode_metadata(_) ->
    not_found.

%% V1 starts with version and claim type. The source type must be LBRY.
v1_stream(<<8, 1, 16, 1, Rest/binary>>) ->
    maybe
        {ok, Stream} ?= length_field(Rest, 3),
        ok ?= v1_field(Stream, 1),
        {ok, Metadata} ?= length_field(Stream, 2),
        {ok, Source} ?= length_field(Stream, 3),
        ok ?= v1_field(Source, 1),
        ok ?= v1_field(Source, 2),
        {ok, Hash} ?= length_field(Source, 3),
        ok ?= valid_hash(Hash),
        {ok, {Metadata, Source, hb_util:to_hex(Hash)}}
    end;
v1_stream(_) ->
    {error, not_a_stream_claim}.

%% The stream, source and certificate versions and the LBRY source type
%% are all encoded as the varint 1.
v1_field(Message, Number) ->
    case find_field(Message, Number) of
        {ok, 0, 1} -> ok;
        {ok, 0, _} -> {error, {invalid_v1_field, Number}};
        {ok, WireType, _} -> {error, {invalid_wire_type, Number, WireType}};
        Error -> Error
    end.

v1_value(Metadata, Source, Hash) ->
    MediaType = string_field(Source, 4),
    Thumbnail =
        case string_field(Metadata, 9) of
            <<_, _/binary>> = Url -> #{ <<"url">> => Url };
            _ -> not_found
        end,
    Tags =
        case varint_field(Metadata, 7) of
            1 -> [<<"mature">>];
            _ -> []
        end,
    put_if_present(#{
        <<"title">> => string_field(Metadata, 3),
        <<"description">> => string_field(Metadata, 4),
        <<"author">> => string_field(Metadata, 5),
        <<"license">> => string_field(Metadata, 6),
        <<"license_url">> => string_field(Metadata, 11),
        <<"thumbnail">> => Thumbnail,
        <<"languages">> => v1_languages(varint_field(Metadata, 2)),
        <<"tags">> => Tags,
        <<"stream_type">> => stream_type(MediaType),
        <<"source">> => put_if_present(#{
            <<"sd_hash">> => Hash,
            <<"media_type">> => MediaType
        })
    }).

%% Matching v1 metadata field 2 against claim_search languages gives
%% English first, then the other ISO 639-1 codes in alphabetical order.
v1_languages(N) when N >= 1, N =< 184 ->
    Codes = <<
        "en aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br "
        "bs ca ce ch co cr cs cu cv cy da de dv dz ee el eo es et eu fa ff "
        "fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ia id "
        "ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku "
        "kv kw ky la lb lg li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my "
        "na nb nd ne ng nl nn no nr nv ny oc oj om or os pa pi pl ps pt qu "
        "rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st su sv "
        "sw ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo "
        "wa wo xh yi yo za zh zu"
    >>,
    [binary:part(Codes, (N - 1) * 3, 2)];
v1_languages(_) ->
    [].

stream_value(Claim, Stream) ->
    Source = optional_field(Stream, 1),
    Video = optional_field(Stream, 11),
    Audio = optional_field(Stream, 12),
    MediaType = string_field(Source, 4),
    put_if_present(
        maps:merge(
            base_stream_value(Claim, Stream, Source, MediaType),
            media_dimensions_value(Video, Audio)
        )
    ).

base_stream_value(Claim, Stream, Source, MediaType) ->
    #{
        <<"title">> => string_field(Claim, 8),
        <<"description">> => string_field(Claim, 9),
        <<"thumbnail">> => thumbnail_value(optional_field(Claim, 10)),
        <<"tags">> => string_fields(Claim, 11),
        <<"languages">> => [],
        <<"license">> => string_field(Stream, 3),
        <<"release_time">> => varint_field(Stream, 5),
        <<"stream_type">> => stream_type(MediaType),
        <<"source">> => source_value(Source, MediaType)
    }.

source_value(not_found, _MediaType) ->
    not_found;
source_value(Source, MediaType) ->
    put_if_present(#{
        <<"hash">> => hex_field(Source, 1),
        <<"name">> => string_field(Source, 2),
        <<"size">> => varint_field(Source, 3),
        <<"media_type">> => MediaType,
        <<"url">> => string_field(Source, 5),
        <<"sd_hash">> => hex_field(Source, 6)
    }).

media_dimensions_value(not_found, not_found) ->
    #{};
media_dimensions_value(Video, Audio) ->
    put_if_present(#{
        <<"video">> => video_value(Video),
        <<"audio">> => audio_value(Audio)
    }).

video_value(not_found) ->
    not_found;
video_value(Video) ->
    put_if_present(#{
        <<"width">> => varint_field(Video, 1),
        <<"height">> => varint_field(Video, 2),
        <<"duration">> => varint_field(Video, 3)
    }).

audio_value(not_found) ->
    not_found;
audio_value(Audio) ->
    put_if_present(#{ <<"duration">> => varint_field(Audio, 2) }).

thumbnail_value(not_found) ->
    not_found;
thumbnail_value(Thumbnail) ->
    case value_or(string_field(Thumbnail, 5), string_field(Thumbnail, 1)) of
        not_found -> not_found;
        Url -> #{ <<"url">> => Url }
    end.

stream_type(not_found) -> not_found;
stream_type(MediaType) when is_binary(MediaType) ->
    case binary:split(MediaType, <<"/">>) of
        [<<"video">> | _] -> <<"video">>;
        [<<"audio">> | _] -> <<"audio">>;
        [<<"image">> | _] -> <<"image">>;
        [<<"text">> | _] -> <<"document">>;
        _ -> <<"document">>
    end.

%% Drop keys whose values are absent, so the emitted map only carries fields
%% that were actually present in the protobuf (mirroring the client decoder).
put_if_present(Map) ->
    maps:filter(
        fun(_Key, Value) -> Value =/= not_found andalso Value =/= [] end,
        Map
    ).

value_or(not_found, Default) -> Default;
value_or(Value, _Default) -> Value.

optional_field(not_found, _FieldNum) ->
    not_found;
optional_field(Message, FieldNum) ->
    case length_field(Message, FieldNum) of
        {ok, Value} -> Value;
        _ -> not_found
    end.

string_field(not_found, _FieldNum) ->
    not_found;
string_field(Message, FieldNum) ->
    optional_field(Message, FieldNum).

string_fields(not_found, _FieldNum) ->
    [];
string_fields(Message, FieldNum) ->
    all_length_fields(Message, FieldNum, []).

hex_field(Message, FieldNum) ->
    case optional_field(Message, FieldNum) of
        not_found -> not_found;
        Bytes -> hb_util:to_hex(Bytes)
    end.

varint_field(not_found, _FieldNum) ->
    not_found;
varint_field(Message, FieldNum) ->
    case find_field(Message, FieldNum) of
        {ok, 0, Value} -> Value;
        _ -> not_found
    end.

all_length_fields(<<>>, _FieldNum, Acc) ->
    lists:reverse(Acc);
all_length_fields(Message, FieldNum, Acc) ->
    case read_field(Message) of
        {ok, Number, 2, Value, Tail} when Number =:= FieldNum ->
            all_length_fields(Tail, FieldNum, [Value | Acc]);
        {ok, _Number, _WireType, _Value, Tail} ->
            all_length_fields(Tail, FieldNum, Acc);
        _ ->
            lists:reverse(Acc)
    end.

read_field(Message) ->
    maybe
        {ok, Key, Rest} ?= read_varint(Message),
        Number = Key bsr 3,
        WireType = Key band 7,
        {ok, Value, Tail} ?= read_value(WireType, Rest),
        {ok, Number, WireType, Value, Tail}
    end.

stream_sd_hash(#{ <<"encoding">> := <<"v1-protobuf">>, <<"message">> := Claim }) ->
    maybe
        {ok, {_, _, Hash}} ?= v1_stream(Claim),
        {ok, Hash}
    end;
stream_sd_hash(#{ <<"message">> := Message }) ->
    stream_sd_hash(Message);
stream_sd_hash(Message) when is_binary(Message) ->
    maybe
        {ok, Stream} ?= length_field(Message, 1),
        {ok, Source} ?= length_field(Stream, 1),
        {ok, SDHash} ?= length_field(Source, 6),
        ok ?= valid_hash(SDHash),
        {ok, hb_util:to_hex(SDHash)}
    end.

%% @doc Extract the raw channel public key bytes from a channel claim
%% protobuf (`Claim.channel.public_key'). The bytes are returned untouched:
%% legacy channels store DER/SPKI-wrapped keys, which the caller must
%% normalize before use.
channel_public_key(#{
    <<"encoding">> := <<"v1-protobuf">>,
    <<"message">> := <<8, 1, 16, 2, Rest/binary>>
}) ->
    maybe
        {ok, Cert} ?= length_field(Rest, 4),
        ok ?= v1_field(Cert, 1),
        ok ?= v1_key_type(Cert),
        length_field(Cert, 4)
    end;
channel_public_key(#{ <<"encoding">> := <<"v1-protobuf">> }) ->
    {error, not_a_channel_claim};
channel_public_key(#{ <<"message">> := Message }) ->
    channel_public_key(Message);
channel_public_key(Message) when is_binary(Message) ->
    maybe
        {ok, Channel} ?= length_field(Message, 2),
        {ok, PublicKey} ?= length_field(Channel, 1),
        {ok, PublicKey}
    end.

%% Only an absent publisherSignature makes a v1 stream unsigned.
%% The signed bytes end immediately before the final field 5.
v1_signature(<<8, 1, 16, 1, Rest/binary>> = Claim) ->
    case length_field(Rest, 5) of
        {error, {missing_field, 5}} -> {ok, unsigned};
        {ok, _} -> v1_signed_stream(Claim, Rest);
        Error -> Error
    end;
v1_signature(_) ->
    {ok, unsigned}.

%% A single stream followed by a single publisherSignature. Preserve the
%% original length and field encoding of the stream in the signed bytes.
v1_signed_stream(Claim, Rest) ->
    maybe
        {ok, {_, Tail}} ?= next_field(Rest, 3, 2),
        {ok, {Publisher, End}} ?= next_field(Tail, 5, 2),
        true ?= End == <<>> orelse {error, invalid_claim_signature},
        {ok, {Version, P1}} ?= next_field(Publisher, 1, 0),
        true ?= Version == 1 orelse {error, invalid_claim_signature},
        {ok, {Type, P2}} ?= next_field(P1, 2, 0),
        ok ?= v1_signature_type(Type),
        {ok, {Sig, P3}} ?= next_field(P2, 3, 2),
        true ?= byte_size(Sig) == 64 orelse {error, invalid_claim_signature},
        {ok, {ID, P4}} ?= next_field(P3, 4, 2),
        true ?=
            byte_size(ID) == 20 andalso P4 == <<>>
                orelse {error, invalid_claim_signature},
        Message = binary:part(Claim, 0, byte_size(Claim) - byte_size(Tail)),
        {ok, {Message, Sig, ID}}
    end.

next_field(Message, Number, WireType) ->
    case read_field(Message) of
        {ok, Number, WireType, Value, Tail} -> {ok, {Value, Tail}};
        {ok, _, _, _, _} -> {error, invalid_claim_signature};
        Error -> Error
    end.

%% Publishers with either value sign with SHA-256 and secp256k1. The
%% certificate declares the curve independently.
v1_signature_type(1) -> ok;
v1_signature_type(3) -> ok;
v1_signature_type(2) -> {error, unsupported_signature_type_2};
v1_signature_type(_) -> {error, unsupported_signature_type}.

%% Only key type 3 is secp256k1. The key bytes still have to normalize.
v1_key_type(Message) ->
    case find_field(Message, 2) of
        {ok, 0, 3} -> ok;
        {ok, 0, Type} ->
            hb_event:record(<<"lbry">>, <<"unsupported-channel-curve">>, #{}),
            case Type of
                2 -> {error, unsupported_channel_key_type_2};
                _ -> {error, unsupported_channel_curve}
            end;
        {ok, WireType, _} -> {error, {invalid_wire_type, 2, WireType}};
        Error -> Error
    end.

length_field(Message, FieldNum) ->
    case find_field(Message, FieldNum) of
        {ok, 2, Value} -> {ok, Value};
        {ok, WireType, _Value} -> {error, {invalid_wire_type, FieldNum, WireType}};
        Error -> Error
    end.

find_field(<<>>, FieldNum) ->
    {error, {missing_field, FieldNum}};
find_field(Message, FieldNum) ->
    maybe
        {ok, Key, Rest} ?= read_varint(Message),
        Number = Key bsr 3,
        WireType = Key band 7,
        {ok, Value, Tail} ?= read_value(WireType, Rest),
        case Number of
            FieldNum -> {ok, WireType, Value};
            _ -> find_field(Tail, FieldNum)
        end
    end.

read_value(0, Raw) ->
    read_varint(Raw);
read_value(1, <<Value:8/binary, Rest/binary>>) ->
    {ok, Value, Rest};
read_value(1, _) ->
    {error, truncated_fixed64};
read_value(2, Raw) ->
    maybe
        {ok, Size, Rest} ?= read_varint(Raw),
        take(Size, Rest)
    end;
read_value(5, <<Value:4/binary, Rest/binary>>) ->
    {ok, Value, Rest};
read_value(5, _) ->
    {error, truncated_fixed32};
read_value(WireType, _Raw) ->
    {error, {unsupported_wire_type, WireType}}.

read_varint(Raw) ->
    read_varint(Raw, 0, 0).

read_varint(<<Byte, Rest/binary>>, Shift, Acc) when Shift < 70 ->
    Value = Acc bor ((Byte band 16#7f) bsl Shift),
    case Byte band 16#80 of
        0 -> {ok, Value, Rest};
        _ -> read_varint(Rest, Shift + 7, Value)
    end;
read_varint(_, _Shift, _Acc) ->
    {error, invalid_varint}.

take(Size, Raw) when is_integer(Size), Size >= 0, byte_size(Raw) >= Size ->
    <<Value:Size/binary, Rest/binary>> = Raw,
    {ok, Value, Rest};
take(_, _) ->
    {error, truncated_binary}.

valid_hash(Hash) when byte_size(Hash) == 48 ->
    ok;
valid_hash(Hash) ->
    {error, {invalid_sd_hash_size, byte_size(Hash)}}.

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

stream_sd_hash_from_task0_claim_test() ->
    {ok, Tx} = lib_lbry_tx:parse_hex(lib_lbry_tx:task0_tx_hex()),
    [ClaimOutput | _] = maps:get(<<"outputs">>, Tx),
    Envelope = maps:get(<<"claim-envelope">>, ClaimOutput),
    ?assertEqual(
        {ok, <<"3da16b833f169c21caeb62ca66111227413f30f63c9d2f52f2a787643e086c334ee6949e05875cfe94a816aba02e492e">>},
        stream_sd_hash(maps:get(<<"message">>, Envelope))
    ).

channel_public_key_from_channel_claim_test() ->
    PublicKey = <<2, 1:256>>,
    Channel = field(1, PublicKey),
    Claim = field(2, Channel),
    ?assertEqual({ok, PublicKey}, channel_public_key(Claim)).

channel_public_key_requires_channel_field_test() ->
    Claim = field(1, field(1, <<"stream">>)),
    ?assertEqual({error, {missing_field, 2}}, channel_public_key(Claim)).

stream_sd_hash_rejects_wrong_hash_size_test() ->
    BadHash = <<1, 2, 3>>,
    Source = field(6, BadHash),
    Stream = field(1, Source),
    Claim = field(1, Stream),
    ?assertEqual({error, {invalid_sd_hash_size, 3}}, stream_sd_hash(Claim)).

decode_metadata_extracts_native_value_shape_test() ->
    Source =
        <<
            (field(2, <<"video.mp4">>))/binary,
            (field(4, <<"video/mp4">>))/binary,
            (varint_field_bin(3, 12345))/binary,
            (field(6, <<1:384>>))/binary
        >>,
    Video = <<(varint_field_bin(1, 1920))/binary, (varint_field_bin(2, 1080))/binary, (varint_field_bin(3, 42))/binary>>,
    Stream =
        <<
            (field(1, Source))/binary,
            (field(3, <<"Public Domain">>))/binary,
            (varint_field_bin(5, 1700000000))/binary,
            (field(11, Video))/binary
        >>,
    Thumbnail = field(5, <<"https://example.com/t.png">>),
    Claim =
        <<
            (field(1, Stream))/binary,
            (field(8, <<"Intro to Bloomscroll">>))/binary,
            (field(9, <<"a description">>))/binary,
            (field(10, Thumbnail))/binary,
            (field(11, <<"tag-a">>))/binary,
            (field(11, <<"tag-b">>))/binary
        >>,
    {ok, Value} = decode_metadata(Claim),
    ?assertEqual(<<"Intro to Bloomscroll">>, maps:get(<<"title">>, Value)),
    ?assertEqual(<<"a description">>, maps:get(<<"description">>, Value)),
    ?assertEqual([<<"tag-a">>, <<"tag-b">>], maps:get(<<"tags">>, Value)),
    ?assertEqual(#{ <<"url">> => <<"https://example.com/t.png">> }, maps:get(<<"thumbnail">>, Value)),
    ?assertEqual(<<"Public Domain">>, maps:get(<<"license">>, Value)),
    ?assertEqual(1700000000, maps:get(<<"release_time">>, Value)),
    ?assertEqual(<<"video">>, maps:get(<<"stream_type">>, Value)),
    SourceValue = maps:get(<<"source">>, Value),
    ?assertEqual(<<"video/mp4">>, maps:get(<<"media_type">>, SourceValue)),
    ?assertEqual(<<"video.mp4">>, maps:get(<<"name">>, SourceValue)),
    ?assertEqual(12345, maps:get(<<"size">>, SourceValue)),
    VideoValue = maps:get(<<"video">>, Value),
    ?assertEqual(1920, maps:get(<<"width">>, VideoValue)),
    ?assertEqual(42, maps:get(<<"duration">>, VideoValue)).

decode_metadata_without_stream_returns_not_found_test() ->
    Channel = field(1, <<2, 1:256>>),
    Claim = field(2, Channel),
    ?assertEqual(not_found, decode_metadata(Claim)).

varint_field_bin(Number, Value) ->
    Key = Number bsl 3,
    <<(varint(Key))/binary, (varint(Value))/binary>>.

field(Number, Value) ->
    Key = (Number bsl 3) bor 2,
    <<(varint(Key))/binary, (varint(byte_size(Value)))/binary, Value/binary>>.

varint(Value) when Value < 16#80 ->
    <<Value>>;
varint(Value) ->
    <<((Value band 16#7f) bor 16#80), (varint(Value bsr 7))/binary>>.
-endif.
