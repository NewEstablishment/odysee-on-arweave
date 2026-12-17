%%% @doc Public keys of LBRY channels. A channel claim holds its secp256k1
%%% key compressed, uncompressed, or wrapped in DER/SPKI, as legacy channels
%%% store it; `normalize_public_key/1' gives the 33-byte compressed form.
%%% Off-curve points and non-canonical field elements fail closed.
-module(lib_lbry_attestation).
-export([normalize_public_key/1]).
-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").
-endif.

-define(SECP256K1_P,
    16#FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F).
%% DER/SPKI prefixes for secp256k1 public keys, as stored on-chain by legacy
%% channel claims. Matched byte-exactly: any other algorithm identifier or
%% curve OID is rejected.
-define(SPKI_UNCOMPRESSED_PREFIX,
    <<16#30, 16#56, 16#30, 16#10, 16#06, 16#07, 16#2a, 16#86, 16#48, 16#ce,
        16#3d, 16#02, 16#01, 16#06, 16#05, 16#2b, 16#81, 16#04, 16#00, 16#0a,
        16#03, 16#42, 16#00>>).
-define(SPKI_COMPRESSED_PREFIX,
    <<16#30, 16#36, 16#30, 16#10, 16#06, 16#07, 16#2a, 16#86, 16#48, 16#ce,
        16#3d, 16#02, 16#01, 16#06, 16#05, 16#2b, 16#81, 16#04, 16#00, 16#0a,
        16#03, 16#22, 16#00>>).

%% @doc Normalize an on-chain channel public key to the 33-byte compressed
%% secp256k1 form. Accepts bare compressed and uncompressed points as well as
%% the DER/SPKI encodings used by legacy channel claims. Off-curve points and
%% unrecognized encodings fail closed.
normalize_public_key(<<Prefix, X:256>> = PublicKey) when Prefix == 2; Prefix == 3 ->
    case decode_public_key(PublicKey) of
        {ok, {X, _Y}} -> {ok, PublicKey};
        _ -> {error, invalid_channel_public_key}
    end;
normalize_public_key(<<4, X:256, Y:256>>) ->
    case valid_point(X, Y) of
        true -> {ok, <<(2 + (Y band 1)), X:256>>};
        false -> {error, invalid_channel_public_key}
    end;
normalize_public_key(<<Prefix:23/binary, Point:65/binary>>)
        when Prefix == ?SPKI_UNCOMPRESSED_PREFIX ->
    normalize_public_key(Point);
normalize_public_key(<<Prefix:23/binary, Point:33/binary>>)
        when Prefix == ?SPKI_COMPRESSED_PREFIX ->
    normalize_public_key(Point);
normalize_public_key(_) ->
    {error, unsupported_channel_public_key}.

%% Coordinates must be canonical field elements: encodings with `X >= p' or
%% `Y >= p' are invalid even when they satisfy the curve equation modulo `p'.
decode_public_key(<<Prefix, X:256>>)
        when (Prefix == 2 orelse Prefix == 3), X < ?SECP256K1_P ->
    Y2 = mod(pow_mod(X, 3, ?SECP256K1_P) + 7, ?SECP256K1_P),
    Y0 = pow_mod(Y2, (?SECP256K1_P + 1) div 4, ?SECP256K1_P),
    Y =
        case Y0 rem 2 of
            Parity when Parity == Prefix band 1 -> Y0;
            _ -> ?SECP256K1_P - Y0
        end,
    case mod(Y * Y, ?SECP256K1_P) of
        Y2 -> {ok, {X, Y}};
        _ -> {error, invalid_public_key}
    end;
decode_public_key(_) ->
    {error, invalid_public_key}.

valid_point(X, Y) when X < ?SECP256K1_P, Y < ?SECP256K1_P ->
    Y2 = mod(pow_mod(X, 3, ?SECP256K1_P) + 7, ?SECP256K1_P),
    mod(Y * Y, ?SECP256K1_P) == Y2;
valid_point(_, _) ->
    false.

pow_mod(_Base, 0, Modulus) ->
    1 rem Modulus;
pow_mod(Base, Exponent, Modulus) ->
    pow_mod(mod(Base, Modulus), Exponent, Modulus, 1).

pow_mod(_Base, 0, _Modulus, Acc) ->
    Acc;
pow_mod(Base, Exponent, Modulus, Acc) ->
    NextAcc =
        case Exponent band 1 of
            1 -> mod(Acc * Base, Modulus);
            0 -> Acc
        end,
    pow_mod(mod(Base * Base, Modulus), Exponent bsr 1, Modulus, NextAcc).

mod(Value, Modulus) ->
    Result = Value rem Modulus,
    case Result < 0 of
        true -> Result + Modulus;
        false -> Result
    end.

-ifdef(TEST).

normalize_public_key_test() ->
    PrivateKey = <<1:256>>,
    {Uncompressed, _} = crypto:generate_key(ecdh, secp256k1, PrivateKey),
    Compressed = ar_wallet:compress_ecdsa_pubkey(Uncompressed),
    ?assertEqual({ok, Compressed}, normalize_public_key(Compressed)),
    ?assertEqual({ok, Compressed}, normalize_public_key(Uncompressed)),
    ?assertEqual(
        {ok, Compressed},
        normalize_public_key(<<?SPKI_UNCOMPRESSED_PREFIX/binary, Uncompressed/binary>>)
    ),
    ?assertEqual(
        {ok, Compressed},
        normalize_public_key(<<?SPKI_COMPRESSED_PREFIX/binary, Compressed/binary>>)
    ).

normalize_public_key_rejects_other_curves_test() ->
    PrivateKey = <<1:256>>,
    {Uncompressed, _} = crypto:generate_key(ecdh, secp256k1, PrivateKey),
    P256Prefix =
        binary:decode_hex(
            <<"3059301306072a8648ce3d020106082a8648ce3d030107034200">>
        ),
    ?assertEqual(
        {error, unsupported_channel_public_key},
        normalize_public_key(<<P256Prefix/binary, Uncompressed/binary>>)
    ).

normalize_public_key_rejects_non_canonical_coordinates_test() ->
    ?assertEqual(
        {error, invalid_channel_public_key},
        normalize_public_key(<<2, (?SECP256K1_P + 1):256>>)
    ),
    ?assertEqual(
        {error, invalid_channel_public_key},
        normalize_public_key(<<4, 1:256, ?SECP256K1_P:256>>)
    ).

normalize_public_key_rejects_off_curve_points_test() ->
    % x = 0 is not on secp256k1: 7 is not a quadratic residue mod p.
    ?assertEqual(
        {error, invalid_channel_public_key},
        normalize_public_key(<<2, 0:256>>)
    ),
    ?assertEqual(
        {error, invalid_channel_public_key},
        normalize_public_key(<<4, 0:256, 1:256>>)
    ),
    ?assertEqual(
        {error, unsupported_channel_public_key},
        normalize_public_key(<<1, 2, 3>>)
    ).

-endif.
