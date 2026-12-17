%%% @doc Parsing and verification of LBRY stream descriptors. A stream
%%% descriptor is a JSON blob naming the AES-128-CBC key, the ordered list
%%% of encrypted data blobs (each with its IV, length, and SHA-384 hash),
%%% and a zero-length terminator blob. Every field is validated
%%% fail-closed: hex fields must decode to their exact expected sizes,
%%% non-final data blobs must be exactly the maximum blob size, and the
%%% terminator must carry no hash. Descriptor and blob identifiers remain
%%% lowercase hex, as they are LBRY-native display identity.
-module(lib_lbry_stream_descriptor).
-export([
    parse/1, parse/2,
    descriptor_hash/1,
    blob_hash/1,
    verify_blob_hash/2
]).
-ifdef(TEST).
-export([old_sort_descriptor/0]).
-endif.

-define(MAX_BLOB_SIZE, 2_097_152).

parse(Raw) when is_binary(Raw) ->
    try hb_json:decode(Raw) of
        JSON when is_map(JSON) ->
            parse_json(Raw, JSON, undefined);
        _ ->
            {error, invalid_descriptor_json}
    catch
        _:_ ->
            {error, invalid_descriptor_json}
    end.

parse(Raw, ExpectedSDHash) ->
    case parse(Raw) of
        {ok, Descriptor} ->
            case verify_blob_hash(ExpectedSDHash, Raw) of
                ok ->
                    {ok, Descriptor#{ <<"sd-hash">> => normalize_hex(ExpectedSDHash) }};
                Error ->
                    Error
            end;
        Error ->
            Error
    end.

descriptor_hash(Raw) ->
    blob_hash(Raw).

blob_hash(Bytes) when is_binary(Bytes) ->
    hb_util:to_hex(crypto:hash(sha384, Bytes)).

verify_blob_hash(ExpectedHash, Bytes) when is_binary(Bytes) ->
    ActualHash = blob_hash(Bytes),
    case normalize_hex(ExpectedHash) of
        ActualHash -> ok;
        Normalized -> {error, {hash_mismatch, Normalized, ActualHash}}
    end.

parse_json(Raw, JSON, ExpectedSDHash) ->
    maybe
        {ok, StreamType} ?= require_binary(JSON, <<"stream_type">>),
        {ok, StreamName} ?= require_hex(JSON, <<"stream_name">>, any),
        {ok, Key} ?= require_hex(JSON, <<"key">>, 16),
        {ok, SuggestedFileName} ?= require_hex(JSON, <<"suggested_file_name">>, any),
        {ok, StreamHash} ?= require_hex(JSON, <<"stream_hash">>, 48),
        {ok, RawBlobs} ?= require_list(JSON, <<"blobs">>),
        {ok, Blobs} ?= parse_blobs(RawBlobs),
        Descriptor =
            #{
                <<"raw">> => Raw,
                <<"computed-sd-hash">> => descriptor_hash(Raw),
                <<"stream-type">> => StreamType,
                <<"stream-name">> => StreamName,
                <<"key">> => Key,
                <<"suggested-file-name">> => SuggestedFileName,
                <<"stream-hash">> => StreamHash,
                <<"blobs">> => Blobs,
                <<"data-blob-count">> => length(Blobs) - 1
            },
        case ExpectedSDHash of
            undefined -> {ok, Descriptor};
            _ -> {ok, Descriptor#{ <<"sd-hash">> => normalize_hex(ExpectedSDHash) }}
        end
    else
        Error -> Error
    end.

require_binary(JSON, Key) ->
    case maps:get(Key, JSON, undefined) of
        Value when is_binary(Value) -> {ok, Value};
        _ -> {error, {missing_or_invalid, Key}}
    end.

require_hex(JSON, Key, Bytes) ->
    maybe
        {ok, Value} ?= require_binary(JSON, Key),
        ok ?= validate_hex(Value, Bytes),
        {ok, normalize_hex(Value)}
    end.

require_list(JSON, Key) ->
    case maps:get(Key, JSON, undefined) of
        Value when is_list(Value) -> {ok, Value};
        _ -> {error, {missing_or_invalid, Key}}
    end.

parse_blobs([]) ->
    {error, missing_blobs};
parse_blobs(Blobs) ->
    parse_blobs(Blobs, 0, length(Blobs) - 1, []).

parse_blobs([], _Index, _Last, Acc) ->
    {ok, lists:reverse(Acc)};
parse_blobs([Blob | Rest], Index, Last, Acc) when is_map(Blob) ->
    IsLast = Index == Last,
    IsFinalDataBlob = Index == Last - 1,
    case parse_blob(Blob, Index, IsLast, IsFinalDataBlob) of
        {ok, Parsed} -> parse_blobs(Rest, Index + 1, Last, [Parsed | Acc]);
        Error -> Error
    end;
parse_blobs([_ | _], _Index, _Last, _Acc) ->
    {error, invalid_blob_entry}.

parse_blob(Blob, Index, IsLast, IsFinalDataBlob) ->
    maybe
        {ok, Index} ?= require_blob_num(Blob, Index),
        {ok, Length} ?= require_length(Blob, IsLast, IsFinalDataBlob),
        {ok, IV} ?= require_hex(Blob, <<"iv">>, 16),
        Parsed0 =
            #{
                <<"blob-num">> => Index,
                <<"length">> => Length,
                <<"iv">> => IV
            },
        parse_blob_hash(Blob, Parsed0, IsLast)
    end.

require_blob_num(Blob, Index) ->
    case maps:get(<<"blob_num">>, Blob, undefined) of
        Index -> {ok, Index};
        Other -> {error, {invalid_blob_num, Index, Other}}
    end.

require_length(Blob, true, _IsFinalDataBlob) ->
    case maps:get(<<"length">>, Blob, undefined) of
        0 -> {ok, 0};
        Other -> {error, {invalid_terminator_length, Other}}
    end;
require_length(Blob, false, true) ->
    case maps:get(<<"length">>, Blob, undefined) of
        Length when is_integer(Length),
                Length > 0,
                Length =< ?MAX_BLOB_SIZE,
                Length rem 16 == 0 ->
            {ok, Length};
        Other ->
            {error, {invalid_blob_length, Other}}
    end;
require_length(Blob, false, false) ->
    case maps:get(<<"length">>, Blob, undefined) of
        ?MAX_BLOB_SIZE -> {ok, ?MAX_BLOB_SIZE};
        Other -> {error, {invalid_full_blob_length, Other}}
    end.

parse_blob_hash(Blob, Parsed, true) ->
    case maps:is_key(<<"blob_hash">>, Blob) of
        false -> {ok, Parsed#{ <<"terminator">> => true }};
        true -> {error, terminator_has_blob_hash}
    end;
parse_blob_hash(Blob, Parsed, false) ->
    maybe
        {ok, Hash} ?= require_hex(Blob, <<"blob_hash">>, 48),
        {ok, Parsed#{ <<"blob-hash">> => Hash }}
    end.

validate_hex(Value, any) ->
    try binary:decode_hex(Value) of
        _ -> ok
    catch
        _:_ -> {error, invalid_hex}
    end;
validate_hex(Value, Bytes) ->
    try binary:decode_hex(Value) of
        Decoded when byte_size(Decoded) == Bytes -> ok;
        Decoded -> {error, {invalid_hex_size, byte_size(Decoded), Bytes}}
    catch
        _:_ -> {error, invalid_hex}
    end.

normalize_hex(Hex) when is_binary(Hex) ->
    hb_util:to_lower(Hex).

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

parse_with_sd_hash_test() ->
    Raw = old_sort_descriptor(),
    SDHash = descriptor_hash(Raw),
    {ok, Descriptor} = parse(Raw, SDHash),
    ?assertEqual(SDHash, maps:get(<<"computed-sd-hash">>, Descriptor)),
    ?assertEqual(SDHash, maps:get(<<"sd-hash">>, Descriptor)),
    WrongHash = descriptor_hash(<<"other">>),
    ?assertEqual({error, {hash_mismatch, WrongHash, SDHash}}, parse(Raw, WrongHash)).

parse_rejects_bad_terminator_test() ->
    Raw = old_sort_descriptor(),
    JSON = hb_json:decode(Raw),
    [Data, Terminator] = maps:get(<<"blobs">>, JSON),
    BadTerminator = Terminator#{ <<"blob_hash">> => blob_hash(<<"bad">>) },
    BadJSON = JSON#{ <<"blobs">> => [Data, BadTerminator] },
    ?assertEqual(
        {error, terminator_has_blob_hash},
        parse(hb_json:encode(BadJSON))
    ).

parse_rejects_short_non_final_data_blob_test() ->
    Raw = old_sort_descriptor(),
    JSON = hb_json:decode(Raw),
    [Data, Terminator] = maps:get(<<"blobs">>, JSON),
    SecondData = Data#{
        <<"blob_num">> => 1,
        <<"blob_hash">> => blob_hash(<<"second">>)
    },
    BadJSON = JSON#{ <<"blobs">> => [Data, SecondData, Terminator#{ <<"blob_num">> => 2 }] },
    ?assertMatch(
        {error, {invalid_full_blob_length, _}},
        parse(hb_json:encode(BadJSON))
    ).

parse_old_sort_descriptor_test() ->
    Raw = old_sort_descriptor(),
    SDHash = <<"9313d1807551186126acc3662e74d9de29cede78d4f133349ace846273ef116b9bb86be86c54509eb84840e4b032f6b2">>,
    {ok, Descriptor} = parse(Raw, SDHash),
    ?assertEqual(SDHash, maps:get(<<"sd-hash">>, Descriptor)),
    ?assertEqual(SDHash, maps:get(<<"computed-sd-hash">>, Descriptor)),
    ?assertEqual(1, maps:get(<<"data-blob-count">>, Descriptor)).

old_sort_descriptor() ->
    iolist_to_binary([
        <<"{\"stream_name\": \"4f62616d6120446f6e6b65792d322e73746c\", ">>,
        <<"\"blobs\": [{\"length\": 1153488, \"blob_num\": 0, ">>,
        <<"\"blob_hash\": \"9fa32a249ce3f2d4e46b78599800f368b72f2a7f22b81df443c7f6bdbef496bd61b4c0079c73d79c8bb9be9a6bf86592\", ">>,
        <<"\"iv\": \"0bf348867244019c9e22196339016ea6\"}, ">>,
        <<"{\"length\": 0, \"blob_num\": 1, ">>,
        <<"\"iv\": \"9f36abae16955463919b07ed530a3d18\"}], ">>,
        <<"\"stream_type\": \"lbryfile\", ">>,
        <<"\"key\": \"a03742b87628aa7228e48f1dcd207e48\", ">>,
        <<"\"suggested_file_name\": \"4f62616d6120446f6e6b65792d322e73746c\", ">>,
        <<"\"stream_hash\": \"b43f4b1379780caf60d20aa06ac38fb144df61e514ebfa97537018ba73bce8fe37ae712f473ff0ba0be0eef44e160207\"}">>
    ]).

-endif.
