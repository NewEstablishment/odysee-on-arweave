%%% @doc Construction and verification helpers for native LBRY commitments.
%%% A native commitment binds a HyperBEAM message to an LBRY source object
%%% (blob, stream descriptor, transaction, claim output) through the object's
%%% own content addressing, rather than through a node signature. Every
%%% commitment carries `commitment-device' `lbry@1.0' and an `evidence' field
%%% naming its verification recipe (`claim', `channel', `stream',
%%% `descriptor', `blob', `transaction', or `attestation'); evidence messages
%%% themselves carry no `device' key. Messages carrying these commitments
%%% verify through `hb_message:verify' via the `commitment-device' dispatch
%%% in `dev_message'; every recipe re-derives its facts from the committed
%%% raw bytes, so a forged `evidence' value can only select a recipe that
%%% fails, never one that accepts.
-module(lib_lbry_commitment).
-export([commitment_id/1, commitment/5, with_commitment/6]).
-export([content_digest_sha384/1]).
-export([native_id/2, native_id_bytes/1, outpoint_bytes/2]).
-export([evidence_encode/1, evidence_decode/1]).
-export([blob_message/2, transaction_message/1, descriptor_message/2]).
-export([claim_output_message/2, claim_output_message/3]).
-export([channel_output_message/2, channel_output_message/3]).
-export([stream_claim_message/2, stream_claim_message/3]).
-export([with_attestation_commitment/2]).
-export([verify_evidence/3]).
-export([claim_output_verification/3, channel_output_verification/3]).
-export([stream_output_verification/3, attestation_verification/3]).
-export([committed_subset/3, normalized_ancestry/2]).
-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").
-endif.

%% @doc Derive the commitment map key for a native LBRY identifier.
%% Commitment map keys must be 43-character human IDs: `dev_message:id'
%% accumulates selected commitment keys through `hb_util:native_id', which
%% only accepts 32-byte IDs. Non-32-byte native identifiers are therefore
%% rehashed with SHA-256 before encoding. This matches the HTTP signature
%% layer's `derived_commitment_id', so the key survives wire round-trips
%% without an explicit `id' parameter.
commitment_id(NativeIDBytes) when byte_size(NativeIDBytes) == 32 ->
    hb_util:human_id(NativeIDBytes);
commitment_id(NativeIDBytes) when is_binary(NativeIDBytes) ->
    hb_util:human_id(crypto:hash(sha256, NativeIDBytes)).

%% @doc Build a native commitment message and its map key. The `signature'
%% field carries the base64url-encoded native identifier bytes: the HTTP
%% signature transport requires the field, and deriving it from the native
%% identifier keeps the commitment deterministic from the source object.
%% `Extra' fields are merged into the commitment message; their values must
%% be binaries to survive the HTTP signature transport.
commitment(Evidence, Type, {NativeIDType, NativeIDBytes}, Committed, Extra) ->
    {
        commitment_id(NativeIDBytes),
        maps:merge(
            Extra,
            #{
                <<"commitment-device">> => <<"lbry@1.0">>,
                <<"evidence">> => Evidence,
                <<"type">> => Type,
                <<"signature">> => native_signature_encode(NativeIDBytes),
                <<"committed">> => Committed,
                <<"native-id">> => hb_util:to_hex(NativeIDBytes),
                <<"native-id-type">> => NativeIDType
            }
        )
    }.

%% @doc Attach a native commitment to a message, merging with any
%% commitments already present: a single evidence message may carry several
%% native commitments (for example a stream claim output carries the claim
%% binding, the descriptor `sd_hash' binding, and the channel attestation).
with_commitment(Msg, Evidence, Type, NativeIDSpec, Committed, Extra) ->
    {ID, Commitment} = commitment(Evidence, Type, NativeIDSpec, Committed, Extra),
    Commitments = maps:get(<<"commitments">>, Msg, #{}),
    Msg#{ <<"commitments">> => Commitments#{ ID => Commitment } }.

%% @doc Extract the native identifier from a commitment message, requiring
%% the `signature' field to encode the same bytes. Returns the normalized
%% hex form and the raw bytes.
native_id(Commitment, Opts) ->
    maybe
        {ok, Hex, Bytes} ?=
            native_id_bytes(hb_maps:get(<<"native-id">>, Commitment, undefined, Opts)),
        true ?=
            signature_matches(
                hb_maps:get(<<"signature">>, Commitment, undefined, Opts),
                Bytes
            ) orelse {error, signature_native_id_mismatch},
        {ok, Hex, Bytes}
    end.

%% @doc Decode a hex native identifier into normalized hex and raw bytes.
%% Arbitrary (forged) bytes must fail closed, so normalization runs inside
%% the guard as well: `hb_util:to_lower' raises on non-UTF-8 input.
native_id_bytes(Hex) when is_binary(Hex) ->
    try
        Normalized = hb_util:to_lower(Hex),
        {ok, Normalized, binary:decode_hex(Normalized)}
    catch
        _:_ -> {error, invalid_native_id}
    end;
native_id_bytes(_) ->
    {error, missing_native_id}.

signature_matches(Signature, NativeIDBytes) when is_binary(Signature) ->
    try native_signature_decode(Signature) of
        NativeIDBytes -> true;
        _ -> false
    catch
        _:_ -> false
    end;
signature_matches(_, _) ->
    false.

native_signature_encode(Bytes) ->
    hb_util:encode(Bytes).

native_signature_decode(Encoded) ->
    hb_util:decode(Encoded).

%% @doc Encode raw evidence bytes for embedding in a message. Message
%% values must be header-safe on the wire; b64u is the standard binary
%% encoding.
evidence_encode(Bytes) ->
    hb_util:encode(Bytes).

%% @doc Decode embedded raw evidence bytes, failing closed on any value
%% that is not b64u. The decoder is lenient, so canonicality is checked
%% by re-encoding: forged or misplaced values cannot slip through as
%% accidental decodes.
evidence_decode(Encoded) when is_binary(Encoded) ->
    try hb_util:decode(Encoded) of
        Bytes ->
            case hb_util:encode(Bytes) of
                Encoded -> {ok, Bytes};
                _ -> {error, invalid_evidence_bytes}
            end
    catch
        _:_ -> {error, invalid_evidence_bytes}
    end;
evidence_decode(_) ->
    {error, missing_evidence_bytes}.

%% @doc Build the canonical blob message for verified encrypted blob bytes.
%% The caller must have verified that `SHA-384(Bytes)' matches `HexHash'.
blob_message(HexHash, Bytes) ->
    Normalized = hb_util:to_lower(HexHash),
    ContentDigest = content_digest_sha384(Bytes),
    with_commitment(
        #{
            <<"data">> => Bytes,
            <<"blob-hash">> => Normalized,
            <<"content-digest">> => ContentDigest
        },
        <<"blob">>,
        <<"sha-384">>,
        {<<"blob-hash">>, binary:decode_hex(Normalized)},
        [<<"blob-hash">>, <<"content-digest">>, <<"data">>],
        #{}
    ).

%% @doc RFC 9530 Content-Digest value for encrypted blob bytes.
content_digest_sha384(Bytes) when is_binary(Bytes) ->
    content_digest_sha384_hash(crypto:hash(sha384, Bytes)).

content_digest_sha384_hash(Hash) when is_binary(Hash), byte_size(Hash) == 48 ->
    hb_util:bin(
        hb_structured_fields:dictionary(
            #{
                <<"sha-384">> => {item, {binary, Hash}, []}
            }
        )
    ).

%% @doc Build the canonical transaction message for raw LBRY transaction
%% bytes. The native identifier is the display-order txid, which is recomputed
%% from the raw bytes, so the commitment cannot disagree with the content.
transaction_message(Raw) when is_binary(Raw) ->
    case lib_lbry_tx:parse(Raw) of
        {ok, Tx} ->
            TxIDHex = maps:get(<<"txid">>, Tx),
            {ok,
                with_commitment(
                    Tx#{ <<"raw">> => evidence_encode(Raw) },
                    <<"transaction">>,
                    <<"sha-256d">>,
                    {<<"txid">>, binary:decode_hex(TxIDHex)},
                    [<<"raw">>, <<"txid">>],
                    #{}
                )};
        Error ->
            Error
    end.

%% @doc Build the canonical stream-descriptor message for raw descriptor
%% bytes and their expected `sd_hash'. The parse enforces the hash match and
%% the full descriptor structure rules.
descriptor_message(Raw, SDHash) ->
    case lib_lbry_stream_descriptor:parse(Raw, SDHash) of
        {ok, Descriptor} ->
            Normalized = hb_util:to_lower(SDHash),
            {ok,
                with_commitment(
                    Descriptor,
                    <<"descriptor">>,
                    <<"sha-384">>,
                    {<<"sd-hash">>, binary:decode_hex(Normalized)},
                    [<<"raw">>, <<"sd-hash">>],
                    #{}
                )};
        Error ->
            Error
    end.

%% @doc Build the canonical claim-output message for an output of a raw LBRY
%% transaction. The native identifier is the immutable display-order
%% outpoint. The commitment `type' distinguishes hash-derived claim-id
%% bindings (`create' outputs), ancestry-verified bindings (`update' outputs
%% with a complete create-ancestry proof), and assertion-level bindings
%% (`update' outputs whose create ancestry was not walked). The matching
%% `claim-proof-strength' is committed on the message; with ancestry, the
%% entries are committed under `claim-ancestry' and the chain is replayed
%% before the upgraded commitment is constructed.
claim_output_message(Raw, Nout) ->
    claim_output_message(Raw, Nout, undefined).

claim_output_message(Raw, Nout, Ancestry) when is_binary(Raw), is_integer(Nout) ->
    maybe
        {ok, Tx} ?= lib_lbry_tx:parse(Raw),
        {ok, Output} ?= claim_output(Tx, Nout),
        TxIDHex = maps:get(<<"txid">>, Tx),
        ClaimOp = maps:get(<<"claim-op">>, Output),
        ClaimID = maps:get(<<"claim-id">>, Output),
        {ok, Type} ?= ancestry_claim_type(ClaimOp, Raw, Nout, Ancestry),
        Strength = proof_strength(Type),
        Envelope = maps:get(<<"claim-envelope">>, Output),
        % Attach a native, Odysee-shaped `value' decoded from the committed
        % claim protobuf, so the client parses legacy and native content through
        % one identical codepath. Committed (deterministic, derived from the
        % already-committed `claim') so it survives caching and stays verifiable.
        {ValueFields, ValueKeys} = decoded_value_fields(Envelope),
        Msg = with_ancestry_field(
            maps:merge(
                ValueFields,
                #{
                    <<"claim-id">> => ClaimID,
                    <<"claim-op">> => ClaimOp,
                    <<"claim-name">> => maps:get(<<"claim-name">>, Output),
                    <<"claim">> => evidence_encode(maps:get(<<"claim">>, Output)),
                    <<"claim-envelope">> => Envelope,
                    <<"claim-proof-strength">> => Strength,
                    <<"txid">> => TxIDHex,
                    <<"nout">> => Nout,
                    <<"raw-transaction">> => evidence_encode(Raw)
                }
            ),
            Ancestry
        ),
        {ok,
            with_commitment(
                Msg,
                <<"claim">>,
                Type,
                {<<"outpoint">>, outpoint_bytes(TxIDHex, Nout)},
                lists:sort(claim_committed_list(Ancestry) ++ ValueKeys),
                #{
                    <<"claim-id">> => ClaimID,
                    <<"claim-op">> => ClaimOp,
                    <<"claim-proof-strength">> => Strength
                }
            )}
    end.

%% Replay the ancestry walk before constructing an upgraded commitment, so
%% a buggy or dishonest builder cannot label an unproven update as
%% ancestor-derived.
ancestry_claim_type(ClaimOp, _Raw, _Nout, undefined) ->
    {ok, claim_type(ClaimOp)};
ancestry_claim_type(<<"update">>, Raw, Nout, Ancestry)
        when is_list(Ancestry), Ancestry =/= [] ->
    case
        lib_lbry_ancestry:verify_walk(
            Raw,
            Nout,
            Ancestry,
            lib_lbry_ancestry:default_depth_limit()
        )
    of
        {ok, _CreateTxID} -> {ok, <<"ancestor-hash160-outpoint">>};
        {error, Reason} -> {error, {invalid_ancestry, Reason}}
    end;
ancestry_claim_type(_ClaimOp, _Raw, _Nout, _Ancestry) ->
    {error, invalid_ancestry}.

%% Message-embedded raw bytes travel as lowercase hex (see `evidence
%% encoding' note on the module doc): ancestry entries carry whole parent
%% transactions, so their binary fields are hex-encoded on embed and
%% decoded again by `normalized_ancestry' before replay.
with_ancestry_field(Msg, undefined) -> Msg;
with_ancestry_field(Msg, Ancestry) ->
    Msg#{
        <<"claim-ancestry">> =>
            [
                Entry#{
                    <<"raw-transaction">> =>
                        evidence_encode(maps:get(<<"raw-transaction">>, Entry)),
                    <<"input-parents">> =>
                        [
                            evidence_encode(Parent)
                        ||
                            Parent <- maps:get(<<"input-parents">>, Entry, [])
                        ]
                }
            ||
                Entry <- Ancestry
            ]
    }.

%% Decode the claim protobuf into a native Odysee-shaped `value' map. Returns
%% `{Fields, CommittedKeys}' so the caller can both attach the field and extend
%% its commitment. Empty for non-stream claims (e.g. channels).
decoded_value_fields(Envelope) when is_map(Envelope) ->
    case lib_lbry_claim_proto:decode_metadata(Envelope) of
        {ok, Value} when map_size(Value) > 0 -> {#{ <<"value">> => Value }, [<<"value">>]};
        _ -> {#{}, []}
    end;
decoded_value_fields(_Envelope) ->
    {#{}, []}.

claim_committed_list(undefined) ->
    [
        <<"claim">>, <<"claim-id">>, <<"claim-name">>, <<"claim-op">>,
        <<"claim-proof-strength">>, <<"nout">>, <<"raw-transaction">>,
        <<"txid">>
    ];
claim_committed_list(_Ancestry) ->
    [
        <<"claim">>, <<"claim-ancestry">>, <<"claim-id">>, <<"claim-name">>,
        <<"claim-op">>, <<"claim-proof-strength">>, <<"nout">>,
        <<"raw-transaction">>, <<"txid">>
    ].

%% @doc Build the canonical channel-output message for a channel claim
%% output. Extends the claim-output evidence with the channel public key,
%% extracted from the raw channel claim protobuf and normalized to the
%% compressed form. Outputs without channel key material fail closed.
channel_output_message(Raw, Nout) ->
    channel_output_message(Raw, Nout, undefined).

channel_output_message(Raw, Nout, Ancestry) ->
    maybe
        {ok, ClaimMsg} ?= claim_output_message(Raw, Nout, Ancestry),
        Envelope = maps:get(<<"claim-envelope">>, ClaimMsg),
        {ok, RawPublicKey} ?= lib_lbry_claim_proto:channel_public_key(Envelope),
        {ok, PublicKey} ?= lib_lbry_attestation:normalize_public_key(RawPublicKey),
        PublicKeyHex = hb_util:to_hex(PublicKey),
        ClaimID = maps:get(<<"claim-id">>, ClaimMsg),
        ClaimOp = maps:get(<<"claim-op">>, ClaimMsg),
        Type = claim_commitment_type(ClaimMsg),
        TxIDHex = maps:get(<<"txid">>, ClaimMsg),
        Msg = (maps:remove(<<"commitments">>, ClaimMsg))#{
            <<"channel-id">> => ClaimID,
            <<"public-key">> => PublicKeyHex
        },
        {ok,
            with_commitment(
                Msg,
                <<"channel">>,
                Type,
                {<<"outpoint">>, outpoint_bytes(TxIDHex, Nout)},
                lists:sort(
                    claim_committed_list(Ancestry) ++
                        [<<"channel-id">>, <<"public-key">>]
                ),
                #{
                    <<"claim-id">> => ClaimID,
                    <<"claim-op">> => ClaimOp,
                    <<"claim-proof-strength">> => proof_strength(Type),
                    <<"public-key">> => PublicKeyHex
                }
            )}
    end.

%% The single claim commitment on a freshly constructed claim-output
%% message carries the ancestry-validated commitment type.
claim_commitment_type(ClaimMsg) ->
    [Commitment] = maps:values(maps:get(<<"commitments">>, ClaimMsg)),
    maps:get(<<"type">>, Commitment).

%% @doc Build the canonical stream claim-output message: claim-output
%% evidence extended with the descriptor `sd_hash' extracted from the stream
%% claim protobuf. Carries two native commitments -- the claim binding and
%% the stream `sd_hash' binding -- each verified by its own recipe.
stream_claim_message(Raw, Nout) ->
    stream_claim_message(Raw, Nout, undefined).

stream_claim_message(Raw, Nout, Ancestry) ->
    maybe
        {ok, ClaimMsg} ?= claim_output_message(Raw, Nout, Ancestry),
        Envelope = maps:get(<<"claim-envelope">>, ClaimMsg),
        {ok, SDHash} ?= lib_lbry_claim_proto:stream_sd_hash(Envelope),
        ClaimID = maps:get(<<"claim-id">>, ClaimMsg),
        ClaimOp = maps:get(<<"claim-op">>, ClaimMsg),
        Type = claim_commitment_type(ClaimMsg),
        TxIDHex = maps:get(<<"txid">>, ClaimMsg),
        % `value' is decoded and committed by claim_output_message above; carry
        % it into the stream commitment's committed set so it stays verifiable.
        ValueKeys = case maps:is_key(<<"value">>, ClaimMsg) of true -> [<<"value">>]; false -> [] end,
        % A v1 publisher ID is exposed only with its verified attestation.
        SigningChannelFields =
            case Envelope of
                #{ <<"encoding">> := <<"v2-protobuf">>, <<"signed">> := true } ->
                    maps:with([<<"signing-channel-id">>], Envelope);
                _ -> #{}
            end,
        SigningChannelKeys = maps:keys(SigningChannelFields),
        Msg = maps:merge(
            ClaimMsg#{ <<"sd-hash">> => SDHash },
            SigningChannelFields
        ),
        {ok,
            share_committed_keys(
                with_commitment(
                    Msg,
                    <<"stream">>,
                    Type,
                    {<<"sd-hash">>, binary:decode_hex(SDHash)},
                    lists:sort(
                        claim_committed_list(Ancestry) ++ [<<"sd-hash">>] ++
                            ValueKeys ++ SigningChannelKeys
                    ),
                    #{
                        <<"claim-id">> => ClaimID,
                        <<"claim-op">> => ClaimOp,
                        <<"claim-proof-strength">> => proof_strength(Type),
                        <<"outpoint">> => hb_util:to_hex(outpoint_bytes(TxIDHex, Nout))
                    }
                )
            )}
    end.

%% @doc Set every commitment on a message to the union of all the
%% commitments' committed key lists. `hb_message:with_only_committed' (and
%% therefore every cache write) narrows a message to the intersection of its
%% commitments' committed keys, so co-resident commitments that bind
%% complementary aspects of one evidence message must share a single
%% committed list or the narrowing strips the keys that only one of them
%% binds. The committed-key allowlist in the verification paths keeps the
%% shared list from widening beyond the evidence kind's key set.
share_committed_keys(Msg) ->
    Commitments = maps:get(<<"commitments">>, Msg, #{}),
    Keys =
        lists:usort(
            lists:flatten(
                [
                    maps:get(<<"committed">>, Commitment, [])
                 ||
                    Commitment <- maps:values(Commitments)
                ]
            )
        ),
    Msg#{
        <<"commitments">> =>
            maps:map(
                fun(_ID, Commitment) ->
                    Commitment#{ <<"committed">> => Keys }
                end,
                Commitments
            )
    }.

%% @doc Attach a channel-attestation commitment to a signed stream claim
%% message. The channel evidence message provides the normalized public key
%% and its claim-id binding; the envelope's embedded signing-channel hash
%% must match the channel evidence, and the claim signature must verify
%% against the channel key before the commitment is attached. The commitment
%% records the channel outpoint so an independent verifier can re-fetch and
%% re-verify the channel evidence by immutable identifier. The evidence is
%% embedded as its committed view, matching the shape the remote-read trust
%% boundary produces.
with_attestation_commitment(StreamMsg, ChannelMsg) ->
    maybe
        true ?=
            has_evidence_commitment(ChannelMsg, <<"channel">>, #{})
                orelse {error, invalid_channel_evidence},
        true ?=
            hb_message:verify(
                ChannelMsg,
                #{ <<"ids">> => <<"all">> },
                #{}
            ) orelse {error, invalid_channel_evidence},
        Envelope = maps:get(<<"claim-envelope">>, StreamMsg),
        true ?=
            maps:get(<<"signed">>, Envelope, false)
                orelse {error, unsigned_claim},
        SigningChannelID = maps:get(<<"signing-channel-id">>, Envelope),
        ChannelID = maps:get(<<"claim-id">>, ChannelMsg),
        true ?=
            ChannelID == SigningChannelID
                orelse {error, {channel_binding_mismatch, ChannelID, SigningChannelID}},
        PublicKeyHex = maps:get(<<"public-key">>, ChannelMsg),
        ok ?=
            verify_claim_signature(
                StreamMsg,
                Envelope,
                binary:decode_hex(PublicKeyHex),
                #{}
            ),
        Signature = maps:get(<<"claim-signature">>, Envelope),
        TxIDHex = maps:get(<<"txid">>, StreamMsg),
        Nout = maps:get(<<"nout">>, StreamMsg),
        % Embed the channel evidence as its committed view. An embedded
        % committed child must carry no uncommitted keys: our commitments
        % have no committer, so the id the HTTP layer links the child under
        % is recalculated from its full key set, while the cache write
        % registers ids for the committed view only -- an uncommitted key
        % (such as the derived `claim-envelope') makes the two diverge,
        % leaving a dangling link when the message is served.
        {ok, ChannelView} ?= hb_message:with_only_committed(ChannelMsg, #{}),
        % V2 already commits the publisher on the stream.
        Publisher =
            case maps:get(<<"encoding">>, Envelope) of
                <<"v1-protobuf">> -> #{ <<"signing-channel-id">> => ChannelID };
                <<"v2-protobuf">> -> #{}
            end,
        ID = commitment_id(Signature),
        Commitment = #{
            <<"commitment-device">> => <<"lbry@1.0">>,
            <<"evidence">> => <<"attestation">>,
            <<"type">> => <<"secp256k1-sha256">>,
            <<"signature">> => native_signature_encode(Signature),
            <<"committed">> => [
                <<"channel-evidence">>, <<"claim">>, <<"claim-id">>,
                <<"claim-op">>, <<"nout">>, <<"raw-transaction">>, <<"txid">>
            ] ++ maps:keys(Publisher),
            <<"native-id">> => hb_util:to_hex(outpoint_bytes(TxIDHex, Nout)),
            <<"native-id-type">> => <<"outpoint">>,
            <<"claim-id">> => maps:get(<<"claim-id">>, StreamMsg),
            <<"claim-op">> => maps:get(<<"claim-op">>, StreamMsg),
            <<"channel-id">> => ChannelID,
            <<"channel-public-key">> => PublicKeyHex,
            <<"channel-txid">> => maps:get(<<"txid">>, ChannelMsg),
            <<"channel-nout">> =>
                integer_to_binary(maps:get(<<"nout">>, ChannelMsg))
        },
        Commitments = maps:get(<<"commitments">>, StreamMsg, #{}),
        Msg = maps:merge(StreamMsg, Publisher),
        {ok,
            share_committed_keys(
                Msg#{
                    <<"channel-evidence">> => ChannelView,
                    <<"commitments">> => Commitments#{ ID => Commitment }
                }
            )}
    else
        {error, _} = Error -> Error;
        _ -> {error, invalid_attestation_input}
    end.

%% @doc Verify the selected commitments and the structure of the whole
%% evidence message. HyperBEAM gives each recipe only its own commitment.
%% A claim carrying a descriptor hash must also carry its stream commitment,
%% even when the caller selects just the claim or the attestation.
verify_evidence(Msg, Req, Opts) ->
    hb_message:verify(Msg, Req, Opts) andalso
        case Msg of
            #{ <<"claim">> := _, <<"sd-hash">> := _ } ->
                has_evidence_commitment(Msg, <<"stream">>, Opts);
            _ -> true
        end.

%% @doc Verify a claim-output commitment against its message. Re-parses the
%% committed raw transaction, requires the recomputed txid to match the
%% commitment's outpoint, selects the committed output, and requires every
%% committed claim field to match the freshly parsed output. For `create'
%% outputs the claim id is hash-derived; for `update' outputs it is only
%% asserted in-script, which the commitment `type' makes explicit. Returns
%% the freshly parsed claim envelope on success for further checks.
claim_output_verification(Base, Req, Opts) ->
    maybe
        {ok, _Hex, OutpointBytes} ?= native_id(Req, Opts),
        verify_claim_output(Base, Req, OutpointBytes, Opts)
    else
        {error, _} = Error -> Error;
        _ -> {error, claim_output_mismatch}
    end.

%% @doc Verify a stream commitment: the claim-output binding must hold for
%% the outpoint recorded in the commitment, and the descriptor `sd_hash'
%% must re-derive from the freshly parsed stream claim protobuf to the
%% commitment's native identifier.
stream_output_verification(Base, Req, Opts) ->
    maybe
        {ok, SDHex, SDBytes} ?= native_id(Req, Opts),
        48 ?= byte_size(SDBytes),
        {ok, _OutHex, OutpointBytes} ?=
            native_id_bytes(hb_maps:get(<<"outpoint">>, Req, undefined, Opts)),
        {ok, Envelope} ?= verify_claim_output(Base, Req, OutpointBytes, Opts),
        {ok, DerivedSDHash} ?= lib_lbry_claim_proto:stream_sd_hash(Envelope),
        SDHex ?= DerivedSDHash,
        SDHex ?= lower_field(Base, <<"sd-hash">>, Opts),
        {ok, Envelope}
    else
        {error, _} = Error -> Error;
        _ -> {error, stream_output_mismatch}
    end.

%% @doc Verify a channel-attestation commitment. HyperBEAM verifies each
%% commitment as the only commitment of its base, so the attestation stands
%% alone: it replays the claim binding for the stream claim at its outpoint,
%% verifies the channel signature over that claim, and requires its own
%% signature and channel fields to be the ones the committed evidence
%% re-derives. The key-to-channel binding itself is the channel evidence
%% message's commitment to prove; the recorded channel outpoint locates
%% that evidence.
attestation_verification(Base, Req, Opts) ->
    maybe
        <<"secp256k1-sha256">> ?= hb_maps:get(<<"type">>, Req, undefined, Opts),
        {ok, _OutHex, OutpointBytes} ?=
            native_id_bytes(hb_maps:get(<<"native-id">>, Req, undefined, Opts)),
        {ok, Envelope} ?=
            verify_claim_output(
                Base,
                attestation_claim_binding(Base, Req, Opts),
                OutpointBytes,
                Opts
            ),
        {ok, _SDHash} ?= lib_lbry_claim_proto:stream_sd_hash(Envelope),
        {ok, ChannelMsg} ?=
            channel_signature_verification(Base, Envelope, Opts),
        {ok, Signature} ?=
            decode_signature(hb_maps:get(<<"signature">>, Req, undefined, Opts)),
        Signature ?= maps:get(<<"claim-signature">>, Envelope),
        ChannelID = lower_field(ChannelMsg, <<"claim-id">>, Opts),
        ChannelID ?= lower_field(Req, <<"channel-id">>, Opts),
        PublicKeyHex = lower_field(ChannelMsg, <<"public-key">>, Opts),
        PublicKeyHex ?= lower_field(Req, <<"channel-public-key">>, Opts),
        ChannelTxID = lower_field(ChannelMsg, <<"txid">>, Opts),
        ChannelTxID ?= lower_field(Req, <<"channel-txid">>, Opts),
        ChannelNout = integer_field(ChannelMsg, <<"nout">>, Opts),
        ChannelNout ?= integer_field(Req, <<"channel-nout">>, Opts),
        {ok, ChannelID}
    else
        {error, _} = Error -> Error;
        _ -> {error, attestation_mismatch}
    end.

%% The claim binding an attestation commitment replays. The commitment
%% records the claim id and operation but no claim proof type of its own, so
%% the binding takes the type that the committed `claim-proof-strength'
%% names; `verify_claim_proof/5' then holds that type to the freshly parsed
%% claim operation and the committed ancestry, as it holds a claim
%% commitment's own.
attestation_claim_binding(Base, Req, Opts) ->
    Strength = lower_field(Base, <<"claim-proof-strength">>, Opts),
    Req#{
        <<"type">> => proof_type(Strength),
        <<"claim-proof-strength">> => Strength
    }.

%% @doc Verify the channel signature of a signed claim from its base alone:
%% the embedded channel evidence must verify as channel evidence under its
%% own commitment and be the channel the claim envelope names, and its
%% public key must verify the envelope's signature over the claim signature
%% digest. Returns the channel evidence message.
channel_signature_verification(Base, Envelope, Opts) ->
    maybe
        true ?=
            maps:get(<<"signed">>, Envelope, false)
                orelse {error, unsigned_claim},
        {ok, ChannelMsg} ?= verified_channel_evidence(Base, Opts),
        ChannelID = lower_field(ChannelMsg, <<"claim-id">>, Opts),
        Hash = maps:get(<<"signing-channel-hash">>, Envelope),
        true ?=
            ChannelID == hb_util:to_hex(reverse(Hash))
                orelse {error, channel_signature_mismatch},
        PublicKeyHex = lower_field(ChannelMsg, <<"public-key">>, Opts),
        {ok, _, PublicKey} ?= native_id_bytes(PublicKeyHex),
        ok ?= verify_claim_signature(Base, Envelope, PublicKey, Opts),
        {ok, ChannelMsg}
    end.

%% Construction and replay both take the payment script from the same
%% transaction output as the claim.
verify_claim_signature(Base, Envelope, PublicKey, Opts) ->
    maybe
        {ok, Raw} ?=
            evidence_decode(
                hb_maps:get(<<"raw-transaction">>, Base, undefined, Opts)
            ),
        {ok, Tx} ?= lib_lbry_tx:parse(Raw),
        Inputs = maps:get(<<"inputs">>, Tx),
        true ?= Inputs =/= [] orelse {error, missing_input},
        {ok, Output} ?= claim_output(Tx, integer_field(Base, <<"nout">>, Opts)),
        true ?=
            Envelope == maps:get(<<"claim-envelope">>, Output)
                orelse {error, claim_output_mismatch},
        {ok, Digest} ?= lib_lbry_attestation:signature_digest(hd(Inputs), Output),
        Signature = maps:get(<<"claim-signature">>, Envelope),
        {ok, Valid} ?=
            lib_lbry_attestation:verify_signature(Signature, Digest, PublicKey),
        true ?= Valid orelse {error, invalid_claim_signature},
        ok
    end.

verified_channel_evidence(Base, Opts) ->
    maybe
        ChannelMsg0 ?= hb_maps:get(<<"channel-evidence">>, Base, undefined, Opts),
        true ?= ChannelMsg0 =/= undefined orelse {error, missing_channel_evidence},
        ChannelMsg = hb_cache:ensure_all_loaded(ChannelMsg0, Opts),
        true ?=
            has_evidence_commitment(ChannelMsg, <<"channel">>, Opts)
                orelse {error, invalid_channel_evidence},
        true ?=
            hb_message:verify(
                ChannelMsg,
                #{ <<"ids">> => <<"all">> },
                Opts
            ) orelse {error, invalid_channel_evidence},
        <<"channel">> ?= base_evidence(ChannelMsg, Opts),
        ChannelID = lower_field(ChannelMsg, <<"claim-id">>, Opts),
        ChannelID ?= lower_field(ChannelMsg, <<"channel-id">>, Opts),
        {ok, ChannelMsg}
    else
        {error, _} = Error -> Error;
        _ -> {error, invalid_channel_evidence}
    end.

%% @doc Whether any `lbry@1.0' commitment on a message names the given
%% evidence kind.
has_evidence_commitment(Msg, Evidence, Opts) ->
    lists:member(Evidence, evidence_kinds(Msg, Opts)).

%% The evidence kinds named by a message's own `lbry@1.0' commitments.
evidence_kinds(Msg, Opts) ->
    Commitments =
        hb_cache:ensure_all_loaded(
            hb_maps:get(<<"commitments">>, Msg, #{}, Opts),
            Opts
        ),
    [
        maps:get(<<"evidence">>, Commitment, undefined)
     ||
        Commitment <- maps:values(Commitments),
        lbry_commitment(Commitment)
    ].

%% @doc The claim-family evidence kind of a whole message, derived from its
%% own commitments: the most specific claim-family evidence they name.
%% Channel and stream evidence extend the claim evidence key set, so they
%% win over a co-resident claim commitment. The kind is attacker-supplied;
%% every recipe re-derives its facts, so it only pins which evidence an
%% embedded message is held to. A recipe cannot ask this of its own base:
%% HyperBEAM hands it that base with no commitment but the one it verifies.
base_evidence(Base, Opts) ->
    Kinds = evidence_kinds(Base, Opts),
    case {
        lists:member(<<"stream">>, Kinds),
        lists:member(<<"channel">>, Kinds),
        lists:member(<<"claim">>, Kinds)
    } of
        {true, _, _} -> <<"stream">>;
        {_, true, _} -> <<"channel">>;
        {_, _, true} -> <<"claim">>;
        _ -> undefined
    end.

%% @doc Require a commitment's committed key list to be a subset of the
%% allowed keys. Commitment IDs derive from the native identifier alone, so
%% the committed list is not bound by the commitment itself: without this
%% check a forged committed list could smuggle unverified keys through the
%% committed-view narrowing at the trust boundaries.
committed_subset(Req, Allowed, Opts) ->
    case committed_keys(Req, Opts) -- Allowed of
        [] -> ok;
        Extra -> {error, {uncommittable_keys, Extra}}
    end.

committed_keys(Req, Opts) ->
    hb_util:message_to_ordered_list(
        hb_maps:get(<<"committed">>, Req, [], Opts),
        Opts
    ).

%% @doc Enforce the committed-key rule for claim-family evidence: the
%% committed list must stay inside the key set of the commitment's evidence
%% kind. HyperBEAM verifies each commitment as the only commitment of its
%% base, so the kind is the commitment's own, and a set admits only keys
%% that the kind's recipe re-derives itself: no key can rest on a sibling
%% commitment.
claim_committed_keys_allowed(Req, Opts) ->
    committed_subset(
        Req,
        allowed_evidence_keys(
            hb_maps:get(<<"evidence">>, Req, undefined, Opts)
        ),
        Opts
    ).

%% @doc `value' is deterministically decoded from the committed claim
%% envelope; when it is in the committed set, it must re-derive from the
%% envelope exactly, or a forged `value' would ride on otherwise-valid
%% claim evidence.
verify_committed_value(Base, Req, Envelope, Opts) ->
    case lists:member(<<"value">>, committed_keys(Req, Opts)) of
        false ->
            ok;
        true ->
            {Fields, _Keys} = decoded_value_fields(Envelope),
            Expected = maps:get(<<"value">>, Fields, undefined),
            Actual =
                hb_cache:ensure_all_loaded(
                    hb_maps:get(<<"value">>, Base, undefined, Opts),
                    Opts
                ),
            % Compare by unsigned message id: the base arrives here in
            % different encodings (structured or TABM) depending on the
            % verification entrypoint, and the id is canonical across them.
            case value_content_id(Actual, Opts) =:= value_content_id(Expected, Opts) of
                true -> ok;
                false -> {error, committed_value_mismatch}
            end
    end.

value_content_id(Value, Opts) when is_map(Value) ->
    catch hb_message:id(Value, uncommitted, Opts);
value_content_id(Value, _Opts) ->
    Value.

%% @doc Vouch for co-evidence keys named in this commitment's committed
%% list, so verifying a single commitment cannot accept keys that only an
%% unverified sibling commitment would have proven. `sd-hash' re-derives
%% directly from the freshly parsed claim envelope; `channel-evidence' is
%% proven by verifying the channel signature against it. The attestation
%% commitment skips that check here: it is the one it is already running.
co_evidence_vouched(Base, Req, Envelope, Opts) ->
    Keys = committed_keys(Req, Opts),
    maybe
        true ?=
            maps:get(<<"encoding">>, Envelope) =/= <<"v1-protobuf">> orelse
                not lists:member(<<"signing-channel-id">>, Keys) orelse
                lists:member(<<"channel-evidence">>, Keys) orelse
                {error, co_evidence_mismatch},
        ok ?=
            vouch_sd_hash(
                lists:member(<<"sd-hash">>, Keys),
                Base,
                Envelope,
                Opts
            ),
        ok ?=
            vouch_channel_evidence(
                lists:member(<<"channel-evidence">>, Keys)
                    andalso
                        hb_maps:get(<<"evidence">>, Req, undefined, Opts)
                            =/= <<"attestation">>,
                Base,
                Envelope,
                Opts
            ),
        vouch_signing_channel_id(
            lists:member(<<"signing-channel-id">>, Keys),
            Base,
            Envelope,
            Opts
        )
    end.

vouch_sd_hash(false, _Base, _Envelope, _Opts) ->
    ok;
vouch_sd_hash(true, Base, Envelope, Opts) ->
    maybe
        {ok, Derived} ?= lib_lbry_claim_proto:stream_sd_hash(Envelope),
        Derived ?= lower_field(Base, <<"sd-hash">>, Opts),
        ok
    else
        {error, _} = Error -> Error;
        _ -> {error, sd_hash_mismatch}
    end.

vouch_channel_evidence(false, _Base, _Envelope, _Opts) ->
    ok;
vouch_channel_evidence(true, Base, Envelope, Opts) ->
    case channel_signature_verification(Base, Envelope, Opts) of
        {ok, _ChannelMsg} -> ok;
        _ -> {error, unvouched_channel_evidence}
    end.

vouch_signing_channel_id(false, _Base, _Envelope, _Opts) ->
    ok;
vouch_signing_channel_id(true, Base, Envelope, Opts) ->
    case maps:get(<<"signed">>, Envelope, false) of
        true ->
            case maps:get(<<"signing-channel-id">>, Envelope) =:=
                    lower_field(Base, <<"signing-channel-id">>, Opts) of
                true -> ok;
                false -> {error, signing_channel_id_mismatch}
            end;
        false -> {error, unsigned_claim}
    end.

allowed_evidence_keys(<<"channel">>) ->
    claim_evidence_keys() ++ [<<"channel-id">>, <<"public-key">>];
allowed_evidence_keys(Evidence)
        when Evidence == <<"claim">>;
            Evidence == <<"stream">>;
            Evidence == <<"attestation">> ->
    claim_evidence_keys() ++
        [<<"channel-evidence">>, <<"sd-hash">>, <<"signing-channel-id">>];
allowed_evidence_keys(_) ->
    [].

claim_evidence_keys() ->
    [
        <<"claim">>, <<"claim-ancestry">>, <<"claim-id">>, <<"claim-name">>,
        <<"claim-op">>, <<"claim-proof-strength">>, <<"nout">>,
        <<"raw-transaction">>, <<"txid">>, <<"value">>
    ].

%% The claim binding that every claim-family recipe replays. HyperBEAM hands
%% a recipe its base with the keys its commitment lists and no commitment
%% but that one, so the binding re-derives every one of those keys from the
%% committed raw transaction on its own.
verify_claim_output(Base, Req, OutpointBytes, Opts) ->
    maybe
        ok ?= claim_committed_keys_allowed(Req, Opts),
        {ok, _Tx, Output} ?= output_evidence(Base, OutpointBytes, Opts),
        ClaimOp = maps:get(<<"claim-op">>, Output),
        ClaimOp ?= hb_maps:get(<<"claim-op">>, Base, undefined, Opts),
        ClaimOp ?= hb_maps:get(<<"claim-op">>, Req, undefined, Opts),
        ok ?=
            verify_claim_proof(
                hb_maps:get(<<"type">>, Req, undefined, Opts),
                ClaimOp,
                Base,
                Req,
                Opts
            ),
        ClaimID = maps:get(<<"claim-id">>, Output),
        ClaimID ?= lower_field(Base, <<"claim-id">>, Opts),
        ClaimID ?= lower_field(Req, <<"claim-id">>, Opts),
        ClaimEncoded = evidence_encode(maps:get(<<"claim">>, Output)),
        ClaimEncoded ?= hb_maps:get(<<"claim">>, Base, undefined, Opts),
        ClaimName = maps:get(<<"claim-name">>, Output),
        ClaimName ?= hb_maps:get(<<"claim-name">>, Base, undefined, Opts),
        ok ?=
            verify_committed_value(
                Base,
                Req,
                maps:get(<<"claim-envelope">>, Output),
                Opts
            ),
        ok ?=
            co_evidence_vouched(
                Base,
                Req,
                maps:get(<<"claim-envelope">>, Output),
                Opts
            ),
        {ok, maps:get(<<"claim-envelope">>, Output)}
    else
        {error, _} = Error -> Error;
        _ -> {error, claim_output_mismatch}
    end.

output_evidence(Base, OutpointBytes, Opts) ->
    maybe
        {ok, TxIDHex, Nout} ?= split_outpoint(OutpointBytes),
        {ok, Raw} ?= evidence_decode(hb_maps:get(<<"raw-transaction">>, Base, undefined, Opts)),
        {ok, Tx} ?= lib_lbry_tx:parse(Raw),
        TxIDHex ?= maps:get(<<"txid">>, Tx),
        TxIDHex ?= lower_field(Base, <<"txid">>, Opts),
        Nout ?= integer_field(Base, <<"nout">>, Opts),
        {ok, Output} ?= claim_output(Tx, Nout),
        {ok, Tx, Output}
    else
        {error, _} = Error -> Error;
        _ -> {error, output_evidence_mismatch}
    end.

decode_signature(Signature) when is_binary(Signature) ->
    try native_signature_decode(Signature) of
        Bytes when byte_size(Bytes) == 64 -> {ok, Bytes};
        _ -> {error, invalid_attestation_signature}
    catch
        _:_ -> {error, invalid_attestation_signature}
    end;
decode_signature(_) ->
    {error, invalid_attestation_signature}.

reverse(Bin) ->
    list_to_binary(lists:reverse(binary_to_list(Bin))).

%% @doc Verify a channel-output commitment: the claim-output binding must
%% hold, and the channel public key must re-derive from the raw channel
%% claim protobuf to the committed normalized value.
channel_output_verification(Base, Req, Opts) ->
    maybe
        {ok, Envelope} ?= claim_output_verification(Base, Req, Opts),
        {ok, RawPublicKey} ?= lib_lbry_claim_proto:channel_public_key(Envelope),
        {ok, PublicKey} ?= lib_lbry_attestation:normalize_public_key(RawPublicKey),
        PublicKeyHex = hb_util:to_hex(PublicKey),
        PublicKeyHex ?= lower_field(Base, <<"public-key">>, Opts),
        PublicKeyHex ?= lower_field(Req, <<"public-key">>, Opts),
        ChannelID = lower_field(Base, <<"claim-id">>, Opts),
        ChannelID ?= lower_field(Base, <<"channel-id">>, Opts),
        {ok, PublicKeyHex}
    else
        {error, _} = Error -> Error;
        _ -> {error, channel_output_mismatch}
    end.

lbry_commitment(#{ <<"commitment-device">> := <<"lbry@1.0">> }) -> true;
lbry_commitment(_) -> false.

%% @doc Encode a display-order outpoint as native identifier bytes.
outpoint_bytes(TxIDHex, Nout) ->
    <<(binary:decode_hex(hb_util:to_lower(TxIDHex)))/binary, Nout:32/big>>.

split_outpoint(<<TxIDBytes:32/binary, Nout:32/big>>) ->
    {ok, hb_util:to_hex(TxIDBytes), Nout};
split_outpoint(_) ->
    {error, invalid_outpoint}.

claim_type(<<"create">>) -> <<"hash160-outpoint">>;
claim_type(<<"update">>) -> <<"asserted-claim-id">>.

proof_strength(<<"hash160-outpoint">>) -> <<"hash-derived">>;
proof_strength(<<"ancestor-hash160-outpoint">>) -> <<"ancestor-derived">>;
proof_strength(<<"asserted-claim-id">>) -> <<"asserted">>.

proof_type(<<"hash-derived">>) -> <<"hash160-outpoint">>;
proof_type(<<"ancestor-derived">>) -> <<"ancestor-hash160-outpoint">>;
proof_type(<<"asserted">>) -> <<"asserted-claim-id">>;
proof_type(_) -> undefined.

%% @doc Require the commitment `type', the parsed claim operation, the
%% committed `claim-proof-strength', and the presence or absence of a
%% committed ancestry proof to agree. There is no legacy fallback: every
%% claim-family evidence message must carry a proof-strength field matching
%% its commitment type, and `ancestor-hash160-outpoint' commitments must
%% replay their committed ancestry -- including each hop's spend signature
%% -- from the message material alone.
verify_claim_proof(Type, ClaimOp, Base, Req, Opts) ->
    maybe
        {ok, Ancestry} ?= normalized_ancestry(Base, Opts),
        ok ?= claim_type_shape(Type, ClaimOp, Ancestry),
        Strength = proof_strength(Type),
        Strength ?= lower_field(Base, <<"claim-proof-strength">>, Opts),
        Strength ?= lower_field(Req, <<"claim-proof-strength">>, Opts),
        ok ?= replay_ancestry(Type, Base, Ancestry, Opts)
    else
        {error, _} = Error -> Error;
        _ -> {error, claim_proof_mismatch}
    end.

claim_type_shape(<<"hash160-outpoint">>, <<"create">>, undefined) -> ok;
claim_type_shape(<<"asserted-claim-id">>, <<"update">>, undefined) -> ok;
claim_type_shape(<<"ancestor-hash160-outpoint">>, <<"update">>, Ancestry)
        when is_list(Ancestry), Ancestry =/= [] ->
    ok;
claim_type_shape(_Type, _ClaimOp, _Ancestry) ->
    {error, claim_type_mismatch}.

replay_ancestry(<<"ancestor-hash160-outpoint">>, Base, Ancestry, Opts) ->
    maybe
        {ok, Raw} ?= evidence_decode(hb_maps:get(<<"raw-transaction">>, Base, undefined, Opts)),
        Nout = integer_field(Base, <<"nout">>, Opts),
        case
            lib_lbry_ancestry:verify_walk(Raw, Nout, Ancestry, ancestry_depth_limit(Opts))
        of
            {ok, _CreateTxID} -> ok;
            {error, Reason} -> {error, {invalid_ancestry, Reason}}
        end
    end;
replay_ancestry(_Type, _Base, _Ancestry, _Opts) ->
    ok.

%% The depth limit is a resource bound, not a verification fact: lowering it
%% can only deny verification of deep proofs, never accept an invalid one.
ancestry_depth_limit(Opts) ->
    lib_lbry_ancestry:depth_limit(
        hb_opts:get(ancestry_depth_limit, undefined, Opts)
    ).

%% @doc Decode the committed `claim-ancestry' entries into the walker's
%% plain form: an ordered list of maps with integer `nout' values and loaded
%% binaries. Absent ancestry decodes to `undefined'. Transported messages
%% carry the entries as a TABM numbered map whose `ao-types' annotation must
%% be dropped before the ordered-list decode.
normalized_ancestry(Base, Opts) ->
    case hb_maps:get(<<"claim-ancestry">>, Base, undefined, Opts) of
        undefined ->
            {ok, undefined};
        Raw0 ->
            Loaded = hb_cache:ensure_all_loaded(Raw0, Opts),
            try ancestry_entry_list(Loaded, Opts) of
                Entries when is_list(Entries) ->
                    normalize_ancestry_entries(Entries, Opts, []);
                _ ->
                    {error, invalid_ancestry}
            catch
                _:_ -> {error, invalid_ancestry}
            end
    end.

ancestry_entry_list(Entries, _Opts) when is_list(Entries) ->
    Entries;
ancestry_entry_list(Entries, Opts) when is_map(Entries) ->
    hb_util:message_to_ordered_list(
        maps:without([<<"ao-types">>], Entries),
        Opts
    ).

normalize_ancestry_entries([], _Opts, Acc) ->
    {ok, lists:reverse(Acc)};
normalize_ancestry_entries([Entry0 | Rest], Opts, Acc) when is_map(Entry0) ->
    Entry = hb_cache:ensure_all_loaded(Entry0, Opts),
    maybe
        Nout = integer_field(Entry, <<"nout">>, Opts),
        true ?= is_integer(Nout) orelse {error, invalid_ancestry},
        {ok, Raw} ?= evidence_decode(maps:get(<<"raw-transaction">>, Entry, undefined)),
        {ok, Normalized} ?=
            normalize_input_parents(
                Entry#{ <<"nout">> => Nout, <<"raw-transaction">> => Raw },
                Opts
            ),
        normalize_ancestry_entries(Rest, Opts, [Normalized | Acc])
    else
        _ -> {error, invalid_ancestry}
    end;
normalize_ancestry_entries(_Entries, _Opts, _Acc) ->
    {error, invalid_ancestry}.

%% The embedded sibling parents are a list of raw transaction binaries,
%% which transports as a TABM numbered map like the entry list itself.
normalize_input_parents(Entry, Opts) ->
    case maps:get(<<"input-parents">>, Entry, undefined) of
        undefined ->
            {ok, Entry};
        Raw0 ->
            try ancestry_entry_list(hb_cache:ensure_all_loaded(Raw0, Opts), Opts) of
                Raws when is_list(Raws) ->
                    {ok,
                        Entry#{
                            <<"input-parents">> =>
                                [
                                    begin
                                        {ok, Parent} = evidence_decode(RawParent),
                                        Parent
                                    end
                                ||
                                    RawParent <- Raws
                                ]
                        }
                    };
                _ ->
                    {error, invalid_ancestry}
            catch
                _:_ -> {error, invalid_ancestry}
            end
    end.

claim_output(Tx, Nout) ->
    Outputs =
        [
            Output
         ||
            Output <- maps:get(<<"outputs">>, Tx, []),
            maps:get(<<"nout">>, Output, undefined) == Nout,
            maps:is_key(<<"claim">>, Output)
        ],
    case Outputs of
        [#{ <<"claim-envelope">> := #{ <<"signature-error">> := Reason } }] ->
            {error, Reason};
        [Output | _] -> {ok, Output};
        [] -> {error, missing_claim_output}
    end.

lower_field(Msg, Key, Opts) ->
    case hb_maps:get(Key, Msg, undefined, Opts) of
        Value when is_binary(Value) -> hb_util:to_lower(Value);
        _ -> undefined
    end.

integer_field(Msg, Key, Opts) ->
    case hb_maps:get(Key, Msg, undefined, Opts) of
        Value when is_integer(Value) ->
            Value;
        Value when is_binary(Value) ->
            try binary_to_integer(Value) of
                Int -> Int
            catch
                _:_ -> undefined
            end;
        _ ->
            undefined
    end.

%%% Tests

-ifdef(TEST).

commitment_id_is_human_id_safe_test() ->
    BlobID = commitment_id(crypto:hash(sha384, <<"blob">>)),
    TxID = commitment_id(crypto:hash(sha256, <<"tx">>)),
    ClaimID = commitment_id(binary:part(crypto:hash(sha256, <<"claim">>), 0, 20)),
    lists:foreach(
        fun(ID) ->
            ?assertEqual(43, byte_size(ID)),
            ?assertEqual(32, byte_size(hb_util:native_id(ID)))
        end,
        [BlobID, TxID, ClaimID]
    ),
    ?assertEqual(
        hb_util:human_id(crypto:hash(sha256, <<"tx">>)),
        TxID
    ).

commitment_signature_round_trips_to_id_test() ->
    NativeBytes = crypto:hash(sha384, <<"native">>),
    {ID, Commitment} =
        commitment(
            <<"blob">>,
            <<"sha-384">>,
            {<<"blob-hash">>, NativeBytes},
            [<<"data">>],
            #{}
        ),
    ?assertEqual(<<"lbry@1.0">>, maps:get(<<"commitment-device">>, Commitment)),
    ?assertEqual(<<"blob">>, maps:get(<<"evidence">>, Commitment)),
    Signature =
        base64:decode(
            maps:get(<<"signature">>, Commitment),
            #{mode => urlsafe, padding => false}
        ),
    ?assertEqual(NativeBytes, Signature),
    ?assertEqual(ID, hb_util:human_id(crypto:hash(sha256, Signature))).

native_id_requires_signature_match_test() ->
    NativeBytes = crypto:hash(sha384, <<"native">>),
    {_, Commitment} =
        commitment(
            <<"blob">>,
            <<"sha-384">>,
            {<<"blob-hash">>, NativeBytes},
            [<<"data">>],
            #{}
        ),
    ?assertMatch({ok, _, NativeBytes}, native_id(Commitment, #{})),
    Tampered = Commitment#{
        <<"signature">> => hb_util:encode(crypto:hash(sha384, <<"other">>))
    },
    ?assertEqual(
        {error, signature_native_id_mismatch},
        native_id(Tampered, #{})
    ),
    ?assertEqual(
        {error, missing_native_id},
        native_id(maps:remove(<<"native-id">>, Commitment), #{})
    ).

blob_message_verifies_test() ->
    Bytes = <<"encrypted blob bytes">>,
    Hash = lib_lbry_stream_descriptor:blob_hash(Bytes),
    Msg = blob_message(Hash, Bytes),
    ?assertEqual(
        content_digest_sha384(Bytes),
        maps:get(<<"content-digest">>, Msg)
    ),
    [Commitment] = maps:values(maps:get(<<"commitments">>, Msg)),
    ?assertEqual(<<"blob">>, maps:get(<<"evidence">>, Commitment)),
    ?assert(lists:member(
        <<"content-digest">>,
        maps:get(<<"committed">>, Commitment)
    )),
    ?assertEqual(
        true,
        hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
    ).

blob_message_rejects_tampered_data_test() ->
    Bytes = <<"encrypted blob bytes">>,
    Hash = lib_lbry_stream_descriptor:blob_hash(Bytes),
    Msg = blob_message(Hash, Bytes),
    Tampered = Msg#{ <<"data">> => <<"tampered blob bytes!">> },
    ?assertEqual(
        false,
        hb_message:verify(Tampered, #{ <<"ids">> => <<"all">> }, #{})
    ).

transaction_message_verifies_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = transaction_message(Raw),
    ?assertEqual(
        <<"51d3cd6a27420addb648347410233931b862ab52660c1dba58806b5b0f38a460">>,
        maps:get(<<"txid">>, Msg)
    ),
    ?assertEqual(
        true,
        hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
    ).

transaction_message_rejects_tampered_raw_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = transaction_message(Raw),
    <<First, Rest/binary>> = Raw,
    Tampered = Msg#{ <<"raw">> => <<(First bxor 1), Rest/binary>> },
    ?assertEqual(
        false,
        hb_message:verify(Tampered, #{ <<"ids">> => <<"all">> }, #{})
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

blob_message_id_calculation_is_safe_test() ->
    Bytes = <<"encrypted blob bytes">>,
    Hash = lib_lbry_stream_descriptor:blob_hash(Bytes),
    Msg = blob_message(Hash, Bytes),
    ?assertEqual(43, byte_size(hb_message:id(Msg))),
    ?assertEqual(43, byte_size(hb_message:id(Msg, all))).

claim_output_message_from_create_verifies_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = claim_output_message(Raw, 0),
    ?assertEqual(
        <<"9cc7f0e3de8db3b2ffd6dc0b4f1a0f0ca48a6b49">>,
        maps:get(<<"claim-id">>, Msg)
    ),
    ?assertEqual(<<"create">>, maps:get(<<"claim-op">>, Msg)),
    ?assertEqual(<<"hash-derived">>, maps:get(<<"claim-proof-strength">>, Msg)),
    [Commitment] = maps:values(maps:get(<<"commitments">>, Msg)),
    ?assertEqual(<<"claim">>, maps:get(<<"evidence">>, Commitment)),
    ?assertEqual(<<"hash160-outpoint">>, maps:get(<<"type">>, Commitment)),
    ?assertEqual(
        true,
        hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
    ).

claim_output_message_rejects_tampering_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = claim_output_message(Raw, 0),
    <<First, Rest/binary>> = Raw,
    Tampers = [
        Msg#{ <<"raw-transaction">> => <<(First bxor 1), Rest/binary>> },
        Msg#{ <<"claim-id">> => <<"0000000000000000000000000000000000000000">> },
        Msg#{ <<"claim">> => <<"forged envelope">> },
        Msg#{ <<"claim-op">> => <<"update">> },
        Msg#{ <<"claim-name">> => <<"forged-name">> },
        Msg#{ <<"nout">> => 1 }
    ],
    lists:foreach(
        fun(Tampered) ->
            ?assertEqual(
                false,
                hb_message:verify(
                    Tampered,
                    #{ <<"ids">> => <<"all">> },
                    #{}
                )
            )
        end,
        Tampers
    ).

claim_output_message_labels_updates_as_asserted_test() ->
    Raw = update_claim_tx(),
    {ok, Msg} = claim_output_message(Raw, 0),
    ?assertEqual(<<"update">>, maps:get(<<"claim-op">>, Msg)),
    ?assertEqual(<<"asserted">>, maps:get(<<"claim-proof-strength">>, Msg)),
    ?assertEqual(false, maps:is_key(<<"claim-ancestry">>, Msg)),
    [Commitment] = maps:values(maps:get(<<"commitments">>, Msg)),
    ?assertEqual(<<"asserted-claim-id">>, maps:get(<<"type">>, Commitment)),
    ?assertEqual(
        true,
        hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
    ).

ancestry_chain_message() ->
    {CreateRaw, [UpdateRaw], ClaimID} = lib_lbry_ancestry:test_chain(1),
    CreateTxID = lib_lbry_tx:txid(CreateRaw),
    Fetch =
        fun(TxID) ->
            case TxID of
                CreateTxID -> {ok, CreateRaw};
                _ -> {error, not_found}
            end
        end,
    {ok, Entries} =
        lib_lbry_ancestry:build(
            UpdateRaw,
            0,
            Fetch,
            lib_lbry_ancestry:default_depth_limit()
        ),
    {ok, Msg} = claim_output_message(UpdateRaw, 0, Entries),
    {Msg, CreateRaw, ClaimID}.

claim_output_message_with_ancestry_upgrades_test() ->
    {Msg, _CreateRaw, ClaimID} = ancestry_chain_message(),
    ?assertEqual(<<"update">>, maps:get(<<"claim-op">>, Msg)),
    ?assertEqual(ClaimID, maps:get(<<"claim-id">>, Msg)),
    ?assertEqual(<<"ancestor-derived">>, maps:get(<<"claim-proof-strength">>, Msg)),
    [Entry] = maps:get(<<"claim-ancestry">>, Msg),
    ?assertEqual(<<"create">>, maps:get(<<"claim-op">>, Entry)),
    [Commitment] = maps:values(maps:get(<<"commitments">>, Msg)),
    ?assertEqual(<<"ancestor-hash160-outpoint">>, maps:get(<<"type">>, Commitment)),
    ?assert(
        lists:member(
            <<"claim-ancestry">>,
            maps:get(<<"committed">>, Commitment)
        )
    ),
    ?assertEqual(
        true,
        hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
    ).

ancestry_with_input_parents_verifies_through_dispatch_test() ->
    % Sibling input parents travel inside the committed entries; the
    % verification dispatch must decode them from the transported TABM form
    % and replay the candidate-uniqueness rule.
    {CreateRaw, _Updates, ClaimID} = lib_lbry_ancestry:test_chain(1),
    OtherCreate = lib_lbry_ancestry:test_create_tx(<<"other">>),
    Child =
        lib_lbry_ancestry:test_update_tx(
            <<"chain">>,
            ClaimID,
            [{CreateRaw, 0}, {OtherCreate, 1}],
            #{}
        ),
    Raws = #{
        lib_lbry_tx:txid(CreateRaw) => CreateRaw,
        lib_lbry_tx:txid(OtherCreate) => OtherCreate
    },
    Fetch =
        fun(TxID) ->
            case maps:get(TxID, Raws, undefined) of
                undefined -> {error, not_found};
                Raw -> {ok, Raw}
            end
        end,
    {ok, Entries} =
        lib_lbry_ancestry:build(
            Child,
            0,
            Fetch,
            lib_lbry_ancestry:default_depth_limit()
        ),
    ?assertMatch([#{ <<"input-parents">> := [_] }], Entries),
    {ok, Msg} = claim_output_message(Child, 0, Entries),
    ?assertEqual(
        true,
        hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
    ).

claim_output_message_rejects_invalid_ancestry_test() ->
    {CreateRaw, [UpdateRaw], ClaimID} = lib_lbry_ancestry:test_chain(1),
    % Ancestry on a create output is meaningless and fails closed.
    BogusEntry = #{
        <<"txid">> => lib_lbry_tx:txid(CreateRaw),
        <<"nout">> => 0,
        <<"claim-op">> => <<"create">>,
        <<"claim-id">> => ClaimID,
        <<"raw-transaction">> => CreateRaw
    },
    ?assertEqual(
        {error, invalid_ancestry},
        claim_output_message(CreateRaw, 0, [BogusEntry])
    ),
    % An update with an ancestry chain that does not replay fails closed.
    <<First, Rest/binary>> = CreateRaw,
    Tampered = BogusEntry#{
        <<"raw-transaction">> => <<(First bxor 1), Rest/binary>>
    },
    ?assertMatch(
        {error, {invalid_ancestry, _}},
        claim_output_message(UpdateRaw, 0, [Tampered])
    ).

ancestry_forgeries_fail_verification_test() ->
    {Msg, _CreateRaw, _ClaimID} = ancestry_chain_message(),
    [{ID, Commitment}] = maps:to_list(maps:get(<<"commitments">>, Msg)),
    [Entry] = maps:get(<<"claim-ancestry">>, Msg),
    <<First, Rest/binary>> = maps:get(<<"raw-transaction">>, Entry),
    Forgeries = [
        % The upgraded commitment relabeled to a weaker type.
        Msg#{
            <<"commitments">> =>
                #{ ID => Commitment#{ <<"type">> => <<"asserted-claim-id">> } }
        },
        % The committed proof-strength field tampered.
        Msg#{ <<"claim-proof-strength">> => <<"hash-derived">> },
        % The committed proof-strength field removed: no legacy fallback.
        maps:remove(<<"claim-proof-strength">>, Msg),
        % The committed ancestry removed while the type stays upgraded.
        maps:remove(<<"claim-ancestry">>, Msg),
        % An ancestry entry's raw transaction tampered.
        Msg#{
            <<"claim-ancestry">> =>
                [Entry#{ <<"raw-transaction">> => <<(First bxor 1), Rest/binary>> }]
        }
    ],
    lists:foreach(
        fun(Forged) ->
            ?assertEqual(
                false,
                hb_message:verify(
                    Forged,
                    #{ <<"ids">> => <<"all">> },
                    #{}
                )
            )
        end,
        Forgeries
    ).

relabeling_update_without_ancestry_fails_test() ->
    Raw = update_claim_tx(),
    {ok, Msg} = claim_output_message(Raw, 0),
    [{ID, Commitment}] = maps:to_list(maps:get(<<"commitments">>, Msg)),
    Relabeled = Msg#{
        <<"claim-proof-strength">> => <<"ancestor-derived">>,
        <<"commitments">> =>
            #{
                ID =>
                    Commitment#{
                        <<"type">> => <<"ancestor-hash160-outpoint">>,
                        <<"claim-proof-strength">> => <<"ancestor-derived">>
                    }
            }
    },
    ?assertEqual(
        false,
        hb_message:verify(Relabeled, #{ <<"ids">> => <<"all">> }, #{})
    ).

claim_output_verify_rejects_type_forgery_test() ->
    Raw = update_claim_tx(),
    {ok, Msg} = claim_output_message(Raw, 0),
    [{ID, Commitment}] = maps:to_list(maps:get(<<"commitments">>, Msg)),
    % An update commitment relabeled as a hash-derived proof must not verify.
    Forged = Msg#{
        <<"commitments">> =>
            #{ ID => Commitment#{ <<"type">> => <<"hash160-outpoint">> } }
    },
    ?assertEqual(
        false,
        hb_message:verify(Forged, #{ <<"ids">> => <<"all">> }, #{})
    ).

v1_channel_test() ->
    lists:foreach(
        fun({Raw, Nout, ID, Key}) ->
            {ok, Msg} = channel_output_message(Raw, Nout),
            ?assertEqual(ID, maps:get(<<"channel-id">>, Msg)),
            ?assertEqual(Key, maps:get(<<"public-key">>, Msg)),
            ?assert(verify_evidence(Msg, #{ <<"ids">> => <<"all">> }, #{}))
        end,
        [
            {v1_channel_tx(), 1,
                <<"1f30267438257020f08abf452746a48e53a71ad5">>,
                <<"03c5f1523643efbfbaaf1bb42c9ea51a7bf37a7e5e6e4abf80d9266214f93839ee">>},
            {v1_second_channel_tx(), 1,
                <<"d4a887bcc20999f22aeedaad779810f77930c331">>,
                <<"03f22db6c443791cf5bebe0f19711f33476c9153cb7819b8feecf4948ada74e88c">>},
            {v1_third_channel_tx(), 1,
                <<"82433028490fb130238ad6cdd59d48bdb64b7d79">>,
                <<"02c73e433e1fa00b5e52c09d10f5a23629f123976c8fe11cbe0f21bd0afb155962">>},
            {v1_quicktime_channel_tx(), 0,
                <<"a044967804fc026860ef96a2403e07ac83a23108">>,
                <<"03357f46c2f53942dba815b68a8c90d2b3edef30ffd7865f652e8e973e1fbf580a">>}
        ]
    ).

v1_wrong_curve_test() ->
    Raw = v1_channel_tx(),
    % Keep a valid secp256k1 point and change only the declared key type.
    Bad = binary:replace(Raw, <<8, 1, 16, 3, 34, 88>>, <<8, 1, 16, 1, 34, 88>>),
    ?assertEqual({error, unsupported_channel_curve}, channel_output_message(Bad, 1)),
    Type2 = binary:replace(Raw, <<8, 1, 16, 3, 34, 88>>, <<8, 1, 16, 2, 34, 88>>),
    ?assertEqual(
        {error, unsupported_channel_key_type_2},
        channel_output_message(Type2, 1)
    ).

v1_channel_tx() ->
    hb_util:decode(<<
        "AQAAAAI__BGJG5KoRAHP4V57Txk0ieE_9xJu4NvIlzJzv1HVWAAAAABqRzBEAiAHNZcn3Eor"
        "DloG7SXtZfZYDQhWdudFsnRJ91z_YXGJowIgO4OvK6LglS3hFN8sDRSref6ndrKrS4RUkqvS"
        "o_2gKFoBIQKmugZDYOcrAsgdUfJEsV6Ml2yqccHPAwjRQnkGg1OAhv____-cf2sOTUJJQM2A"
        "ZmAfoo3mUwsc_nqp1C-i6ANxAlGoowIAAABrSDBFAiEAyesHO_ucnl2Wm0NBpkFupdeG3zZq"
        "nt0PN7PEIuPUYvwCICPt5tzHfiUXjMDTQ9CaEYnoYC3RulrGMHp5974vpocaASEC5ILuVpxR"
        "1fwmZcrUMJ4I6fIvlxUF2wrG_VbJaNfcjin_____AhyRsp8AAAAAGXapFE8ZT8quSoPb86Iz"
        "5sAqLCJx2v8EiKwA5AtUAgAAAJW1EkBDYXN1YWxseUV4cGxhaW5lZExkCAEQAiJeCAEQAyJY"
        "MFYwEAYHKoZIzj0CAQYFK4EEAAoDQgAExfFSNkPvv7qvG7QsnqUae_N6fl5uSr-A2SZiFPk4"
        "Oe6j63JcoYTbBLeTmz5Lv96JJX5jJyYQnYRCuPg4j_XsG211dqkUZeNHCSt1vfXfTxZMrQs_"
        "Sqf7rYyIrAAAAAA"
    >>).

v1_second_channel_tx() ->
    hb_util:decode(<<
        "AQAAAAJV6K9zJYT3LU-S7CK-zDgQoVr54x0E_iYGyf6GWsuXnQIAAABqRzBEAiBlEaYj-cJc"
        "h6GE6LQBR3Y_Em7BXqWyLL2AtXXYr-339QIgbbB5PPS62rnU_ONnzSnkXG3ivHG-jNM8qB-8"
        "piXlAd4BIQKmugZDYOcrAsgdUfJEsV6Ml2yqccHPAwjRQnkGg1OAhv____97SHUwMe1CU8MR"
        "zneffcFEZGl9jtLKU2AznS8jIvZloAAAAABrSDBFAiEAtj51BMDQPaFM5i02pGZMv8PlFof7"
        "_XHTdTXS5cDu2rECIGEERRks6kxu4xN_jMeagbK03-N2nbP5Fm0oNJMcy9rOASEC5ILuVpxR"
        "1fwmZcrUMJ4I6fIvlxUF2wrG_VbJaNfcjin_____AjTKUZEAAAAAGXapFCOwbw4GlF55kpM9"
        "ztfpQcVEvFlyiKwA5AtUAgAAAJC1DUBHcmFkZUFVbmRlckFMZAgBEAIiXggBEAMiWDBWMBAG"
        "ByqGSM49AgEGBSuBBAAKA0IABPIttsRDeRz1vr4PGXEfM0dskVPLeBm4_uz0lIradOiMlbFl"
        "yNlWayFPpNt6eSZDVEdK0skF0VsXqIMgVC-hDbltdXapFEKDO-Q9oUjgkFtpMnhOcP2vdzl8"
        "iKwAAAAA"
    >>).

v1_third_channel_tx() ->
    hb_util:decode(<<
        "AQAAAAJv6d5g7wwQUf-0pxq9NO0B_gXEQ9el9EYPywC3IfURJgAAAABqRzBEAiA7R9563oF2"
        "cZ5CTNSa1m5EhddLa7JNVzP-4_RhZO4eAgIgV08EnRfPFRksNo0mdChUtTyE4QwxzLn_oT82"
        "f9OOjBIBIQLkgu5WnFHV_CZlytQwngjp8i-XFQXbCsb9Vslo19yOKf____8K7Sr9VMKN5QyX"
        "VQm4e-cfq2sRlvBQDaj7WcGS_NS0iwAAAABrSDBFAiEArwGDd-xWpd8deCs6mBpS5eTQVzdj"
        "NHPDtVQhVocQxV4CIDdUIhUUkMD1ZHQbocpnmqpbFyh0MMQfah4zt6LhhvwQASEC5ILuVpxR"
        "1fwmZcrUMJ4I6fIvlxUF2wrG_VbJaNfcjin_____AqS233gBAAAAGXapFF2FkmTAr2JEU-rn"
        "gy3m043xoe-xiKwA5AtUAgAAAI21CkBJR05vbkxCUllMZAgBEAIiXggBEAMiWDBWMBAGByqG"
        "SM49AgEGBSuBBAAKA0IABMc-Qz4foAteUsCdEPWiNinxI5dsj-Ecvg8hvQr7FVliA887PHNG"
        "qP_QBYtxg-XHWA2mRVW2qvEO108ga5UvGIBtdXapFLr1XuJL0Z3aS1pRJAIXKIQPkWQfiKwA"
        "AAAA"
    >>).

v1_quicktime_channel_tx() ->
    hb_util:decode(<<
        "AQAAAAEiqjlxxL1np5sCWKxbfRvqP8eNAs2pakDUcODmf-WSAwAAAABqRzBEAiBBNiITLoE5"
        "2CrbNKPtMSzmcPI4AP3j3VliyphMNoiSNAIgT2Dtmo-y7Gs9wzZTDA-xj0hu7Ln3U68cpJPK"
        "fnxHLoYBIQJraZADgFA7kIUFeURsAFUvPBdUzCmXlSRyvNVizKDMav____8CAMqaOwAAAACO"
        "tQtAbWljaGFlbGJsdUxkCAEQAiJeCAEQAyJYMFYwEAYHKoZIzj0CAQYFK4EEAAoDQgAENX9G"
        "wvU5QtuoFbaKjJDSs-3vMP_Xhl9lLo6XPh-_WAr6TA5aHl6FwF6Tf47nFXrqBU0K01ko8B9y"
        "_kuiHgelM211dqkUxQbWehOMHOwC8CSblgKAhBO3h02IrFBgTO4AAAAAGXapFJmwRRoGeYrZ"
        "AHdkcR5bLLcYWjhxiKwAAAAA"
    >>).

channel_output_message_normalizes_public_key_test() ->
    {Compressed, Uncompressed} = sample_channel_keys(),
    SPKIUncompressed =
        <<(binary:decode_hex(
            <<"3056301006072a8648ce3d020106052b8104000a034200">>
        ))/binary, Uncompressed/binary>>,
    lists:foreach(
        fun(StoredKey) ->
            Raw = channel_claim_tx(StoredKey),
            {ok, Msg} = channel_output_message(Raw, 0),
            [Commitment] = maps:values(maps:get(<<"commitments">>, Msg)),
            ?assertEqual(<<"channel">>, maps:get(<<"evidence">>, Commitment)),
            ?assertEqual(
                hb_util:to_hex(Compressed),
                maps:get(<<"public-key">>, Msg)
            ),
            ?assertEqual(
                maps:get(<<"claim-id">>, Msg),
                maps:get(<<"channel-id">>, Msg)
            ),
            ?assertEqual(
                true,
                hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
            )
        end,
        [Compressed, Uncompressed, SPKIUncompressed]
    ).

channel_output_message_rejects_tampered_public_key_test() ->
    {Compressed, _} = sample_channel_keys(),
    Raw = channel_claim_tx(Compressed),
    {ok, Msg} = channel_output_message(Raw, 0),
    OtherKey = ar_wallet:compress_ecdsa_pubkey(
        element(1, crypto:generate_key(ecdh, secp256k1, <<2:256>>))
    ),
    Tampered = Msg#{ <<"public-key">> => hb_util:to_hex(OtherKey) },
    ?assertEqual(
        false,
        hb_message:verify(Tampered, #{ <<"ids">> => <<"all">> }, #{})
    ).

channel_output_message_rejects_stream_claims_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    ?assertEqual({error, {missing_field, 2}}, channel_output_message(Raw, 0)).

evidence_tampering_fails_verification_test() ->
    % A commitment's `evidence' field selects its verification recipe; a
    % relabeled kind must dispatch to a recipe that fails closed, never one
    % that accepts.
    Bytes = <<"encrypted blob bytes">>,
    Hash = lib_lbry_stream_descriptor:blob_hash(Bytes),
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, TxMsg} = transaction_message(Raw),
    {ok, ClaimMsg} = claim_output_message(Raw, 0),
    {ok, StreamMsg} = stream_claim_message(Raw, 0),
    {Compressed, _} = sample_channel_keys(),
    {ok, ChannelMsg} = channel_output_message(channel_claim_tx(Compressed), 0),
    DescriptorRaw = hb_json:encode(sample_descriptor_json()),
    {ok, DescriptorMsg} =
        descriptor_message(
            DescriptorRaw,
            lib_lbry_stream_descriptor:descriptor_hash(DescriptorRaw)
        ),
    Tampered = [
        relabel_evidence(blob_message(Hash, Bytes), <<"claim">>),
        relabel_evidence(TxMsg, <<"blob">>),
        relabel_evidence(ClaimMsg, <<"blob">>),
        relabel_evidence(StreamMsg, <<"claim">>),
        relabel_evidence(ChannelMsg, <<"claim">>),
        relabel_evidence(DescriptorMsg, <<"blob">>)
    ],
    lists:foreach(
        fun(Msg) ->
            ?assertEqual(
                false,
                hb_message:verify(
                    Msg,
                    #{ <<"ids">> => <<"all">> },
                    #{}
                )
            )
        end,
        Tampered
    ).

relabel_evidence(Msg, Evidence) ->
    Msg#{
        <<"commitments">> =>
            maps:map(
                fun(_ID, Commitment) ->
                    Commitment#{ <<"evidence">> => Evidence }
                end,
                maps:get(<<"commitments">>, Msg)
            )
    }.

v1_attestation_test() ->
    All = #{ <<"ids">> => <<"all">> },
    {ok, Stream} = stream_claim_message(v1_signed_tx(), 0),
    {ok, Channel} = channel_output_message(v1_channel_tx(), 1),
    ?assertNot(maps:is_key(<<"signing-channel-id">>, Stream)),
    {ok, Signed} = with_attestation_commitment(Stream, Channel),
    ID = maps:get(<<"channel-id">>, Channel),
    ?assertEqual(ID, maps:get(<<"signing-channel-id">>, Signed)),
    ?assert(verify_evidence(Signed, All, #{})),
    % A proof naming just the publisher ID must not confer attribution.
    [Claim] = [
        C || #{ <<"evidence">> := <<"claim">> } = C <-
            maps:values(maps:get(<<"commitments">>, Signed))
    ],
    Keys = lists:delete(<<"channel-evidence">>, maps:get(<<"committed">>, Claim)),
    ?assertMatch(
        {error, _},
        claim_output_verification(
            Stream#{ <<"signing-channel-id">> => ID },
            Claim#{ <<"committed">> => Keys },
            #{}
        )
    ),
    {ok, Other} = channel_output_message(v1_second_channel_tx(), 1),
    Swapped = Signed#{ <<"channel-evidence">> => Other },
    ?assertNot(verify_evidence(Swapped, All, #{})),
    {ok, Quicktime} = stream_claim_message(v1_quicktime_tx(), 0),
    {ok, Signer} = channel_output_message(v1_quicktime_channel_tx(), 0),
    {ok, Attested} = with_attestation_commitment(Quicktime, Signer),
    ?assert(verify_evidence(Attested, All, #{})).

v1_publisher_type_one_test() ->
    Raw = hb_util:decode(<<
        "AQAAAAG6H6dD2m9CmNT784dCSryFyR2tYCABG8dGrt-EB3lwqwEAAABrSDBFAiEA3X4PoKnv"
        "MCQWJNzC-BYzLf66_Kisbun8qlVS7DeXZGUCIFK-AWLMP1p4JjjEdfcN_RLV_SlTR3e110jY"
        "FxYcv574ASEDP4xkPKl6LAXr9E_Zt7bQ79E1TSoalaAKXDxESP_wqU3_____AkBCDwAAAAAA"
        "-LUJR2VvU2hhcGVzTNAIARABGmwIARIlCAQQARoJR2VvU2hhcGVzIgAqB1NwZWUuY2gyASA4"
        "AEoAUgBaABpBCAEQARowPkUUVP_RiJJMCWNHG3Xoj6iJNnCii6kETvMVmjS3gSMOTjDPPfnj"
        "MQ7aPnb6x52nIglpbWFnZS9wbmcqXAgBEAEaQCtTCnJmvGehH_LUPEDfu5OvSp_1QX1-82TL"
        "eqtc2YBj-MsasTJylCqIbzDncQDdGPS_qCh2cQdVzVjwUsJg_-giFBtXI-Uka_q2g5qbbInl"
        "yxwsuSHKbXV2qRQbo8mrjN2TZcH6G9mRBtNQyOl7gYiswJwCAAAAAAAZdqkUqb-51FU3EpVv"
        "yyazzuxT3Tg9RziIrAAAAAA"
    >>),
    ChannelTx = hb_util:decode(<<
        "AQAAAAGRybl6Azt_us2EF0BBXGK6bpiQvQbFufG_4SAhmZb_dQEAAABqRzBEAiBZqScJY2R-"
        "feYrGf_lEnejw_7XtbAE40l-UjbF_zN8yQIgKQksOOJt6scbVupOGiUMctYFKXv_yLWm_q47"
        "RHqfTMoBIQJbTzHiaakjCRUJy-51kHw9MXBUrzE0-DkMsORKPtRjQ_____8CgJaYAAAAAACM"
        "tQlAbGJyeXRlY2hMZAgBEAIiXggBEAMiWDBWMBAGByqGSM49AgEGBSuBBAAKA0IABMj9Z2_J"
        "NevEUFvt3wF2tDiauiTtntjYhf4d36kW7yB2WlTBsRjyrieXgswsBunj7E1PdCeE4K3xl9jF"
        "T3F_XQhtdXapFH4B2gDgkJbzZx1M75c1F3Qp2R-qiKyk9FwKAAAAABl2qRSXucRrk5boElkU"
        "hya-1n4FAsb6NIisAAAAAA"
    >>),
    {ok, Stream} = stream_claim_message(Raw, 0),
    {ok, Channel} = channel_output_message(ChannelTx, 0),
    {ok, Signed} = with_attestation_commitment(Stream, Channel),
    ?assert(verify_evidence(Signed, #{ <<"ids">> => <<"all">> }, #{})),
    Envelope = maps:get(<<"claim-envelope">>, Stream),
    <<Byte, Tail/binary>> = Sig = maps:get(<<"claim-signature">>, Envelope),
    {ok, Tx} = lib_lbry_tx:parse(Raw),
    {ok, Output} = claim_output(Tx, 0),
    [First | _] = maps:get(<<"inputs">>, Tx),
    {ok, Digest} = lib_lbry_attestation:signature_digest(First, Output),
    {OtherCurve, _} = crypto:generate_key(ecdh, secp256r1, <<1:256>>),
    ?assertEqual(
        {error, invalid_public_key},
        lib_lbry_attestation:verify_signature(Sig, Digest, OtherCurve)
    ),
    Bad = binary:replace(Raw, Sig, <<(Byte bxor 1), Tail/binary>>),
    {ok, Altered} = stream_claim_message(Bad, 0),
    ?assertEqual(
        {error, invalid_claim_signature},
        with_attestation_commitment(Altered, Channel)
    ).

v1_unusable_publisher_test() ->
    Raw = v1_signed_tx(),
    {ok, Stream} = stream_claim_message(Raw, 0),
    Envelope = maps:get(<<"claim-envelope">>, Stream),
    Claim = maps:get(<<"raw">>, Envelope),
    lists:foreach(
        fun({Replacement, Reason}) ->
            Bad = binary:replace(Claim, <<8, 1, 16, 3, 26, 64>>, Replacement),
            {ok, Parsed} = lib_lbry_tx:parse_claim_envelope(Bad),
            ?assert(maps:get(<<"signed">>, Parsed)),
            Tx = binary:replace(Raw, Claim, Bad),
            ?assertEqual({error, Reason}, stream_claim_message(Tx, 0)),
            ?assertEqual({error, Reason}, claim_output_message(Tx, 0))
        end,
        [
            {<<8, 1, 16, 2, 26, 64>>, unsupported_signature_type_2},
            {<<8, 1, 16, 4, 26, 64>>, unsupported_signature_type},
            {<<8, 1, 16, 3, 26, 63>>, invalid_claim_signature}
        ]
    ),
    Message = maps:get(<<"message">>, Envelope),
    Extra = <<Claim/binary, 42, 0>>,
    ?assertEqual({error, invalid_claim_signature}, lib_lbry_claim_proto:v1_signature(Extra)),
    {ok, Unsigned} = lib_lbry_tx:parse_claim_envelope(Message),
    ?assertNot(maps:get(<<"signed">>, Unsigned)),
    lists:foreach(
        fun(Tail) ->
            {ok, Signed} =
                lib_lbry_tx:parse_claim_envelope(<<Message/binary, Tail/binary>>),
            ?assert(maps:get(<<"signed">>, Signed)),
            ?assert(maps:is_key(<<"signature-error">>, Signed))
        end,
        [<<42, 0>>, <<42, 92, 8>>, <<40, 1>>, <<42, 0, 42, 0>>]
    ).

v1_payment_script_test() ->
    Raw = v1_signed_tx(),
    {ok, Tx} = lib_lbry_tx:parse(Raw),
    {ok, Output} = claim_output(Tx, 0),
    Script = maps:get(<<"payment-script">>, Output),
    Bad = binary:replace(Raw, Script, <<0:200>>),
    {ok, Stream} = stream_claim_message(Bad, 0),
    {ok, Channel} = channel_output_message(v1_channel_tx(), 1),
    ?assertEqual(
        {error, unsupported_payment_script},
        with_attestation_commitment(Stream, Channel)
    ).

v1_signature_tamper_test() ->
    Raw = v1_signed_tx(),
    {ok, Tx} = lib_lbry_tx:parse(Raw),
    {ok, Output} = claim_output(Tx, 0),
    Envelope = maps:get(<<"claim-envelope">>, Output),
    [First | _] = maps:get(<<"inputs">>, Tx),
    {ok, Digest} = lib_lbry_attestation:signature_digest(First, Output),
    ?assertEqual(
        <<"399b1fd29106a154e8f7fbe173abc9cf563fabe9f170c10babc4a955bf7b402d">>,
        hb_util:to_hex(Digest)
    ),
    {ok, Channel} = channel_output_message(v1_channel_tx(), 1),
    ID = binary:decode_hex(maps:get(<<"signing-channel-id">>, Envelope)),
    <<Head, Rest/binary>> = ID,
    Changed = binary:replace(Raw, ID, <<(Head bxor 1), Rest/binary>>),
    {ok, Other} = stream_claim_message(Changed, 0),
    ?assertMatch(
        {error, {channel_binding_mismatch, _, _}},
        with_attestation_commitment(Other, Channel)
    ),
    {ok, ChangedTx} = lib_lbry_tx:parse(Changed),
    {ok, ChangedOutput} = claim_output(ChangedTx, 0),
    {ok, ChangedDigest} = lib_lbry_attestation:signature_digest(First, ChangedOutput),
    Sig = maps:get(<<"claim-signature">>, Envelope),
    <<Parity, X/binary>> = Key = binary:decode_hex(maps:get(<<"public-key">>, Channel)),
    ?assertEqual(
        {ok, false},
        lib_lbry_attestation:verify_signature(Sig, ChangedDigest, Key)
    ),
    % The opposite point is another valid key on the same curve.
    {ok, OtherKey} = lib_lbry_attestation:normalize_public_key(<<(Parity bxor 1), X/binary>>),
    ?assertEqual(
        {ok, false},
        lib_lbry_attestation:verify_signature(Sig, Digest, OtherKey)
    ),
    % Rebuild the transaction and every commitment after each one-bit edit.
    % The outpoint and stream still verify. Only attribution must fail.
    lists:foreach(
        fun(<<Byte, Tail/binary>> = Field) ->
            Bad = binary:replace(Raw, Field, <<(Byte bxor 1), Tail/binary>>),
            {ok, Msg} = stream_claim_message(Bad, 0),
            ?assert(verify_evidence(Msg, #{ <<"ids">> => <<"all">> }, #{})),
            ?assertNot(maps:is_key(<<"signing-channel-id">>, Msg)),
            ?assertEqual(
                {error, invalid_claim_signature},
                with_attestation_commitment(Msg, Channel)
            )
        end,
        [
            maps:get(<<"claim-signature">>, Envelope),
            binary:part(maps:get(<<"payment-script">>, Output), 3, 20),
            <<"I may have switched">>
        ]
    ).

v1_stream_test() ->
    {ok, Msg} = stream_claim_message(v1_quicktime_tx(), 0),
    ?assertEqual(
        <<"442b00e39c7d0f91a7aadb974146c5b3fb1d7b24">>,
        maps:get(<<"claim-id">>, Msg)
    ),
    ?assertMatch(#{
        <<"title">> := <<"Dear Superstar - My Ted Talk Fantasy">>,
        <<"languages">> := [<<"en">>],
        <<"stream_type">> := <<"video">>,
        <<"source">> := #{ <<"media_type">> := <<"video/quicktime">> }
    }, maps:get(<<"value">>, Msg)),
    {ok, Signed} = stream_claim_message(v1_signed_tx(), 0),
    Value = maps:get(<<"value">>, Signed),
    ?assertMatch(#{
        <<"description">> := <<"I may have switched", _/binary>>,
        <<"license">> := <<"Copyright 2017", _/binary>>,
        <<"thumbnail">> := #{ <<"url">> := <<"https://", _/binary>> }
    }, Value),
    Hash = maps:get(<<"sd-hash">>, Signed),
    ?assertEqual(
        <<"8d20e99a127c90c7b67641fefbe23609346058ab55ed878c"
          "4f3b66555c120ba65dcfdaf648410d171be6d027d53bc4b1">>,
        Hash
    ),
    ?assertEqual(Hash, maps:get(<<"sd_hash">>, maps:get(<<"source">>, Value))),
    {ok, Unsigned} = stream_claim_message(v1_unsigned_tx(), 1),
    ?assertNot(maps:is_key(<<"signing-channel-id">>, Unsigned)),
    ?assertNot(maps:is_key(<<"channel-evidence">>, Unsigned)),
    {ok, V2} = stream_claim_message(v2_stream_tx(), 0),
    ?assertEqual(
        <<"fb364ef587872515f545a5b4b3182b58073f230f">>,
        maps:get(<<"signing-channel-id">>, V2)
    ),
    All = #{ <<"ids">> => <<"all">> },
    lists:foreach(
        fun(Stream) -> ?assert(verify_evidence(Stream, All, #{})) end,
        [Msg, Signed, Unsigned, V2]
    ),
    ?assertNot(verify_evidence(Signed#{ <<"value">> => #{} }, All, #{})),
    Swapped = Signed#{ <<"sd-hash">> => maps:get(<<"sd-hash">>, V2) },
    ?assertNot(verify_evidence(Swapped, All, #{})).

v1_quicktime_tx() ->
    hb_util:decode(<<
        "AQAAAAF6HXs9EC__tB1iiIQoHYlsA24EsvGig4ndW8JBabPSWwEAAABrSDBFAiEAkLRC3mHn"
        "_kDJNwCjleqIGj0HOEmTUtQqEqxzY6s8FfcCID_yXvZCdzA_G35jL3ZqpASoQ-K7t0mu7xlv"
        "9T5bOVJBASECxPpHIjbNXbCBenH8Sf-YnbIuvD5T4JZNQEcQFAsG9SX_____AgDKmjsAAAAA"
        "_VMBtQptaWNoYWVsYmx1TSkBCAEQARrEAQgBEncIBBABGiREZWFyIFN1cGVyc3RhciAtIE15"
        "IFRlZCBUYWxrIEZhbnRhc3kiP1N1cGVyc3RhcnMgTGVhZCBIdW1hbml0eSBUbyBBd2FyZW5l"
        "c3MgVmlhIFRoZWlyIFNlbGYtQXdhcmVuZXNzLioAMgA4AEoAUgBaABpHCAEQARowo65rSmlm"
        "tlLlHXTUK-PuRR2SHkZ0X6VRhJPk0dc3pLKYhT4SUyhP1zw_nTVSNNKuIg92aWRlby9xdWlj"
        "a3RpbWUqXAgBEAMaQMIyeKKkPQqmyFWtZs9Xqfa0JEIo8SzOpQrkX74gaY2VVwpFT55ZYClH"
        "XET_W4v8QYF9QNH1gAYucqSNfFRgUEUiFKBElngE_AJoYO-WokA-B6yDojEIbXV2qRT7IgdV"
        "fMXi_m59AukdMBHAr8BwlIisdCyxsgAAAAAZdqkUHRN26PzaoQoI1ndcksWIx7RiCpaIrAAA"
        "AAA"
    >>).

v1_signed_tx() ->
    hb_util:decode(<<
        "AQAAAAFfqPBzcnYAbmrogtoR7lHtBiF2QHOEeZOPtNRsl8z5gAIAAABrSDBFAiEA8rXrhtAP"
        "G6JNXnb_qO3MJdFZCOJHmjZDgQ1homCZ4UYCIAYVsZnHC8KgTyGka0rTSLvP_wtfS8lxvQsi"
        "0sUjhNvJASEC5ILuVpxR1fwmZcrUMJ4I6fIvlxUF2wrG_VbJaNfcjin_____AgDh9QUAAAAA"
        "_SQCtRNjYXN1YWxseS1zdWNjZXNzZnVsTfEBCAEQARqMAwgBEsQCCAQQARpyQ2FzdWFsbHkg"
        "RXhwbGFpbmVkOiBIb3cgdG8gTWFrZSBhIFPMtsy3zLZ1zLbMt8y2Y8y2zLfMtmPMtsy3zLZl"
        "zLbMt8y2c8y2zLfMtnPMtsy3zLZmzLbMt8y2dcy2zLfMtmwgWW91VHViZSBDaGFubmVsIj1J"
        "IG1heSBoYXZlIHN3aXRjaGVkIHRoZSBjaGFyYWN0ZXJzIGluIHRoYXQgZW1haWwgaW50ZXJh"
        "Y3Rpb24uKhJDYXN1YWxseSBFeHBsYWluZWQyIUNvcHlyaWdodCAyMDE3IENhc3VhbGx5IEV4"
        "cGxhaW5lZDgASk5odHRwczovL3MzLmFtYXpvbmF3cy5jb20vZmlsZXMubGJyeS5pby90aHVt"
        "Ym5haWxzL2Nhc3VhbGx5LXlvdXR1YmUtY2hhbm5lbC5qcGdSAFoAGkEIARABGjCNIOmaEnyQ"
        "x7Z2Qf774jYJNGBYq1Xth4xPO2ZVXBILpl3P2vZIQQ0XG-bQJ9U7xLEiCXZpZGVvL21wNCpc"
        "CAEQAxpAY1C_CBS1s8dUXp5qSb4iV32Lz58aMsBdyvsq8ZqBIFeYRn6o4kukA5wxWrd2hYgq"
        "iOI_MCIxFvbwJFzc1ZSaHCIUHzAmdDglcCDwir9FJ0akjlOnGtVtdXapFD7oh-a5tVFL__qG"
        "Nd8PNYh5GnKPiKxM1_85AgAAABl2qRSfQhsGpsQ3wpz78zUkzL2PfG56woisAAAAAA"
    >>).

v1_unsigned_tx() ->
    hb_util:decode(<<
        "AQAAAAEUMQeFrXkvcJFCg51tLmBfGFsRqYJp8_HbdJT7x_4q-QEAAABrSDBFAiEAwXarPjoy"
        "3-mrYES6z901yPAr-_hCuMd3eR0s9pWtVVwCIEN2Ky1ARIFtFLwQAY5hr8SXNOEnopOFukwF"
        "feyGJuJUASEDN4RGT-Ceyof-f8J8eAadmOTAO3CZyPe6gbgQYyoy_Wn_____AhCL9QUAAAAA"
        "GXapFDkUOBbO3TOM-673dGRhZJY7UIuyiKwA4fUFAAAAAO-1DmJyeWNlc2Nvcml2ZXIxTMII"
        "ARABGrsBCAESdAgEEAEaFVBsYXlpbmcgd2l0aCBNYXZpY1BybyJHUGxheWluZyB3aXRoIHRo"
        "ZSBtYXZpYyBwcm8gb3ZlciB0aGUgQ08gcml2ZXIgaW4gdGhlIGJhc3Ryb3AgdGV4YXMgYXJl"
        "YS4qADIETm9uZTgASgBSAFoAGkEIARABGjA_6Oc_IYw9-WDFoDA1nwUqEIWK7hKiM5-STIG7"
        "ZngC-0i5uNq6Xw55LEgYPKr-cHkiCXZpZGVvL21wNG11dqkUlxksDHg-nrSDkd0U0xPvjHhO"
        "B8yIrAAAAAA"
    >>).

v2_stream_tx() ->
    hb_util:decode(<<
        "AQAAAAFDdq3P7KUQVlssXBBE3m3X5CfNIqahCpYpZzhVgO-73wEAAABrSDBFAiEAqY4M1KrU"
        "T1kbvH8hO9y7vO8x_YUd97s9-12EBcJvsUECIE5fU39AWWJi_UCmsIleaYNj0I-mX783zUv3"
        "7LPR-TgGASED7CoUNGqCtklvmm32aqTCMkbaB9vqmp-Lf12cQtowezD_____AkANAwAAAAAA"
        "_agDtSdkb2VzLWFkZGluZy1oZWxpdW0tcmVkdWNlLWEtYmFsbG9vbuKAmXNNYQMBDyM_B1gr"
        "GLO0pUX1FSWHh_VONvslbLJ-K_0VxKd-isv9OLwfzyBNa4BqaRII0tSa5LFMSgMc2Denohb8"
        "DB8UeOX_oNs754_VQn0qFsPhGmp7_GFTCskBCpUBCjAg7NGJ5jd_fA4BrlhUmHa9NZVoSyfu"
        "pLjqiTkZV1vmj4zb6GF8xNwMJYEaFo-Th_YSH2RvZXMtYWRkaW5nLWhlbGl1bS1yZWR1Y2Ut"
        "YS5tcDQYmP_DAyIJdmlkZW8vbXA0MjA8L6rKS_-r4IeNHTUIy5r-A34N_vtLO8MdgxHG8yTX"
        "6-qMy7oG5AjGQCGtcNPIpQUaH0NvcHlyaWdodGVkIChjb250YWN0IHB1Ymxpc2hlcikogJv-"
        "1wZaCAjgAxDWBhhcQi1Eb2VzIGFkZGluZyBoZWxpdW0gcmVkdWNlIGEgYmFsbG9vbuKAmXMg"
        "bWFzcz9KrAJUaGVzZSBxdWVzdGlvbnMgYXJlIGZyb20gb3VyIHVwY29taW5nIHRhYmxlIHRv"
        "cCBnYW1lIEVsZW1lbnRzIG9mIFRydXRoLgoKT3JkZXIgeW91cnMgdG9kYXkgaGVyZSAtIGh0"
        "dHBzOi8vdmU0Mi5jby9lbGVtZW50c29mdHJ1dGhfeXRzcXMKCklmIHlvdSB3YW50IHRvIHRy"
        "eSBhIGRpZ2l0YWwgdmVyc2lvbiBvZiB0aGUgZ2FtZSB5b3UgY2FuIHBsYXkgaXQgaGVyZSBv"
        "biBZb3VUdWJlIC0gaHR0cHM6Ly92ZTQyLmNvL1lvdVR1YmVQbGF5YWJsZXMKLi4uCmh0dHBz"
        "Oi8vd3d3LnlvdXR1YmUuY29tL3dhdGNoP3Y9SFpqUm9LZ0Rub3dSKSonaHR0cHM6Ly90aHVt"
        "Ym5haWxzLmxicnkuY29tL0haalJvS2dEbm93WghsZWFybmluZ1oHc2NpZW5jZVoHYmFsbG9v"
        "bloRZWxlbWVudHMgb2YgdHJ1dGhaFmVsZW1lbnRzIG9mIHRydXRoIGdhbWVaBmhlbGl1bVoO"
        "aGVsaXVtIGJhbGxvb25aAmtnWghraWxvZ3JhbVoEbWFzc1oHcGh5c2ljc1oGcG90YXRvWghx"
        "dWVzdGlvbloJcXVpY2tzYW5kWgRzYW5kWgp2ZXJpdGFzaXVtWgZ3ZWlnaHRiAggBbXV2qRRs"
        "I86ML40LjNl1qz6qZ3FpeKpraYisSFqHAAAAAAAZdqkUCS_ctcwdQraaGFGpMoJmTtL_AGuI"
        "rAAAAAA"
    >>).

stream_claim_message_carries_both_commitments_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = stream_claim_message(Raw, 0),
    Envelope = maps:get(<<"claim-envelope">>, Msg),
    ?assertEqual(
        <<"3da16b833f169c21caeb62ca66111227413f30f63c9d2f52f2a787643e086c334ee6949e05875cfe94a816aba02e492e">>,
        maps:get(<<"sd-hash">>, Msg)
    ),
    ?assertEqual(
        maps:get(<<"signing-channel-id">>, Envelope),
        maps:get(<<"signing-channel-id">>, Msg)
    ),
    Commitments = maps:get(<<"commitments">>, Msg),
    ?assertEqual(2, map_size(Commitments)),
    lists:foreach(
        fun(Commitment) ->
            ?assertEqual(
                <<"lbry@1.0">>,
                maps:get(<<"commitment-device">>, Commitment)
            )
        end,
        maps:values(Commitments)
    ),
    Kinds =
        lists:sort(
            [
                maps:get(<<"evidence">>, Commitment)
             ||
                Commitment <- maps:values(Commitments)
            ]
        ),
    ?assertEqual([<<"claim">>, <<"stream">>], Kinds),
    ?assertEqual(
        true,
        hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
    ).

stream_claim_message_rejects_tampered_sd_hash_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = stream_claim_message(Raw, 0),
    Tampered = Msg#{
        <<"sd-hash">> => hb_util:to_hex(crypto:hash(sha384, <<"other">>))
    },
    ?assertEqual(
        false,
        hb_message:verify(Tampered, #{ <<"ids">> => <<"all">> }, #{})
    ).

stream_claim_message_rejects_non_stream_claims_test() ->
    {Compressed, _} = sample_channel_keys(),
    Raw = channel_claim_tx(Compressed),
    ?assertEqual({error, {missing_field, 1}}, stream_claim_message(Raw, 0)).

stream_claim_message_shares_committed_keys_test() ->
    % Cache writes narrow a message to the intersection of its commitments'
    % committed keys: co-resident commitments must share one list, or keys
    % bound by only one of them (like `sd-hash') get stripped.
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = stream_claim_message(Raw, 0),
    [KeysA, KeysB] =
        [
            maps:get(<<"committed">>, Commitment)
         ||
            Commitment <- maps:values(maps:get(<<"commitments">>, Msg))
        ],
    ?assertEqual(KeysA, KeysB),
    ?assert(lists:member(<<"sd-hash">>, KeysA)).

stream_claim_message_rejects_tampered_signing_channel_id_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = stream_claim_message(Raw, 0),
    Tampered = Msg#{
        <<"signing-channel-id">> =>
            <<"0000000000000000000000000000000000000000">>
    },
    ?assertEqual(
        false,
        hb_message:verify(Tampered, #{ <<"ids">> => <<"all">> }, #{})
    ).

committed_key_stuffing_fails_verification_test() ->
    % The committed list is not bound by the commitment ID, so a forged list
    % must not be able to smuggle extra keys through the committed view.
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = claim_output_message(Raw, 0),
    [{ID, Commitment}] = maps:to_list(maps:get(<<"commitments">>, Msg)),
    Stuffed = Msg#{
        <<"forged-extra">> => <<"unverified value">>,
        <<"commitments">> => #{
            ID =>
                Commitment#{
                    <<"committed">> =>
                        [
                            <<"forged-extra">>
                         |
                            maps:get(<<"committed">>, Commitment)
                        ]
                }
        }
    },
    ?assertEqual(
        false,
        hb_message:verify(Stuffed, #{ <<"ids">> => <<"all">> }, #{})
    ).

dropped_stream_commitment_fails_claim_verification_test() ->
    % The claim re-derives the hash, but the evidence must also carry
    % the commitment addressed by that hash.
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = stream_claim_message(Raw, 0),
    ?assertEqual(true, verify_evidence(Msg, #{ <<"ids">> => <<"all">> }, #{})),
    Commitments = maps:get(<<"commitments">>, Msg),
    [{ClaimID, _}] =
        [
            {ID, Commitment}
         ||
            {ID, Commitment} <- maps:to_list(Commitments),
            maps:get(<<"evidence">>, Commitment) == <<"claim">>
        ],
    Dropped = Msg#{
        <<"commitments">> => maps:with([ClaimID], Commitments)
    },
    ?assertEqual(
        false,
        verify_evidence(Dropped, #{ <<"ids">> => <<"all">> }, #{})
    ),
    Tampered = Dropped#{
        <<"sd-hash">> => hb_util:to_hex(crypto:hash(sha384, <<"other">>))
    },
    ?assertEqual(false, hb_message:verify(Tampered, #{ <<"ids">> => <<"all">> }, #{})).

single_commitment_verification_vouches_co_evidence_test() ->
    % A caller verifying only the claim commitment must not accept
    % co-evidence keys on the strength of an unverified sibling commitment:
    % the claim commitment itself re-derives `sd-hash' and verifies the
    % channel signature for `channel-evidence'.
    {Compressed, _} = sample_channel_keys(),
    ChannelRaw = channel_claim_tx(Compressed),
    {ok, ChannelMsg} = channel_output_message(ChannelRaw, 0),
    StreamMsg = signed_stream_claim_for_channel(ChannelMsg, <<1:256>>),
    {ok, Committed} = with_attestation_commitment(StreamMsg, ChannelMsg),
    [ClaimCommitmentID] =
        [
            ID
         ||
            {ID, Commitment} <-
                maps:to_list(maps:get(<<"commitments">>, Committed)),
            maps:get(<<"evidence">>, Commitment) == <<"claim">>
        ],
    OnlyClaim = #{ <<"ids">> => [ClaimCommitmentID] },
    ?assertEqual(true, hb_message:verify(Committed, OnlyClaim, #{})),
    ForgedSDHash = Committed#{
        <<"sd-hash">> => hb_util:to_hex(crypto:hash(sha384, <<"forged">>))
    },
    ?assertEqual(false, hb_message:verify(ForgedSDHash, OnlyClaim, #{})),
    OtherKey =
        hb_util:to_hex(
            ar_wallet:compress_ecdsa_pubkey(
                element(1, crypto:generate_key(ecdh, secp256k1, <<2:256>>))
            )
        ),
    ForgedChannel = Committed#{
        <<"channel-evidence">> => ChannelMsg#{ <<"public-key">> => OtherKey }
    },
    ?assertEqual(false, hb_message:verify(ForgedChannel, OnlyClaim, #{})).

each_commitment_vouches_every_committed_key_test() ->
    % HyperBEAM verifies each commitment as the only commitment of its base,
    % so none can lean on a sibling: selected alone, every commitment must
    % re-derive each kind of key that the shared committed list names.
    {Compressed, _} = sample_channel_keys(),
    ChannelRaw = channel_claim_tx(Compressed),
    {ok, ChannelMsg} = channel_output_message(ChannelRaw, 0),
    StreamMsg = signed_stream_claim_for_channel(ChannelMsg, <<1:256>>),
    {ok, Committed} = with_attestation_commitment(StreamMsg, ChannelMsg),
    Commitments = maps:get(<<"commitments">>, Committed),
    ?assertEqual(
        [<<"attestation">>, <<"claim">>, <<"stream">>],
        lists:sort(
            [
                maps:get(<<"evidence">>, Commitment)
             ||
                Commitment <- maps:values(Commitments)
            ]
        )
    ),
    OtherKey =
        hb_util:to_hex(
            ar_wallet:compress_ecdsa_pubkey(
                element(1, crypto:generate_key(ecdh, secp256k1, <<2:256>>))
            )
        ),
    ForgedChannel = ChannelMsg#{ <<"public-key">> => OtherKey },
    Tampers = [
        Committed#{ <<"claim-name">> => <<"forged-name">> },
        Committed#{ <<"claim-proof-strength">> => <<"asserted">> },
        Committed#{
            <<"sd-hash">> => hb_util:to_hex(crypto:hash(sha384, <<"forged">>))
        },
        Committed#{
            <<"signing-channel-id">> =>
                <<"0000000000000000000000000000000000000000">>
        },
        Committed#{ <<"channel-evidence">> => ForgedChannel }
    ],
    lists:foreach(
        fun(ID) ->
            Only = #{ <<"ids">> => [ID] },
            ?assertEqual(true, hb_message:verify(Committed, Only, #{})),
            lists:foreach(
                fun(Tampered) ->
                    ?assertEqual(false, hb_message:verify(Tampered, Only, #{}))
                end,
                Tampers
            )
        end,
        maps:keys(Commitments)
    ).

attestation_embeds_committed_channel_view_test() ->
    % The embedded channel evidence must be exactly its committed view: our
    % commitments carry no committer, so the id a nested committed message
    % is linked under during HTTP encoding is recalculated from its full
    % key set, while the cache write registers ids for the committed view
    % only. An uncommitted key (such as the derived `claim-envelope') makes
    % the two diverge, leaving a dangling link when the message is served.
    {Compressed, _} = sample_channel_keys(),
    ChannelRaw = channel_claim_tx(Compressed),
    {ok, ChannelMsg} = channel_output_message(ChannelRaw, 0),
    StreamMsg = signed_stream_claim_for_channel(ChannelMsg, <<1:256>>),
    {ok, Committed} = with_attestation_commitment(StreamMsg, ChannelMsg),
    ChanEv = maps:get(<<"channel-evidence">>, Committed),
    ?assertEqual(false, maps:is_key(<<"claim-envelope">>, ChanEv)),
    {ok, ChanEvView} = hb_message:with_only_committed(ChanEv, #{}),
    ?assertEqual(ChanEvView, ChanEv),
    ?assertEqual(
        true,
        hb_message:verify(Committed, #{ <<"ids">> => <<"all">> }, #{})
    ).

attestation_commitment_requires_channel_evidence_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, StreamMsg} = stream_claim_message(Raw, 0),
    ChannelMsg = #{
        <<"claim-id">> => <<"585d54c7b82fd92043ed583c5aea18a9547028aa">>,
        <<"public-key">> =>
            <<"03fa4e5fe9f02f2f1a8c34ec150b91f762d8b07b7be942f26aa80c40902d5dbd11">>,
        <<"txid">> =>
            <<"0000000000000000000000000000000000000000000000000000000000000001">>,
        <<"nout">> => 0
    },
    ?assertEqual({error, invalid_channel_evidence}, with_attestation_commitment(StreamMsg, ChannelMsg)).

attestation_commitment_rejects_tampered_channel_params_test() ->
    {Compressed, _} = sample_channel_keys(),
    ChannelRaw = channel_claim_tx(Compressed),
    {ok, ChannelMsg} = channel_output_message(ChannelRaw, 0),
    StreamMsg = signed_stream_claim_for_channel(ChannelMsg, <<1:256>>),
    {ok, Committed} = with_attestation_commitment(StreamMsg, ChannelMsg),
    Commitments = maps:get(<<"commitments">>, Committed),
    [{AttID, Attestation}] =
        [
            {ID, Commitment}
         ||
            {ID, Commitment} <- maps:to_list(Commitments),
            maps:get(<<"evidence">>, Commitment) == <<"attestation">>
        ],
    ?assertEqual(
        true,
        hb_message:verify(Committed, #{ <<"ids">> => <<"all">> }, #{})
    ),
    OtherKey =
        hb_util:to_hex(
            ar_wallet:compress_ecdsa_pubkey(
                element(1, crypto:generate_key(ecdh, secp256k1, <<2:256>>))
            )
        ),
    Forgeries = [
        Attestation#{ <<"channel-public-key">> => OtherKey },
        Attestation#{
            <<"channel-id">> =>
                <<"0000000000000000000000000000000000000000">>
        },
        Attestation#{
            <<"channel-txid">> =>
                <<"0000000000000000000000000000000000000000000000000000000000000000">>
        },
        Attestation#{ <<"channel-nout">> => <<"1">> }
    ],
    lists:foreach(
        fun(Forged) ->
            Tampered =
                Committed#{
                    <<"commitments">> => Commitments#{ AttID => Forged }
                },
            ?assertEqual(
                false,
                hb_message:verify(
                    Tampered,
                    #{ <<"ids">> => <<"all">> },
                    #{}
                )
            )
        end,
        Forgeries
    ),
    % Select only the attestation so the relabelled sibling cannot fail
    % through its own verification.
    ?assertEqual(true, verify_evidence(Committed, #{ <<"ids">> => [AttID] }, #{})),
    [{StreamID, StreamCommitment}] =
        [
            {ID, Commitment}
         ||
            {ID, Commitment} <- maps:to_list(Commitments),
            maps:get(<<"evidence">>, Commitment) == <<"stream">>
        ],
    ?assertEqual(
        false,
        verify_evidence(
            Committed#{
                <<"commitments">> =>
                    Commitments#{
                        StreamID =>
                            StreamCommitment#{ <<"evidence">> => <<"claim">> }
                    }
            },
            #{ <<"ids">> => [AttID] },
            #{}
        )
    ).

attestation_commitment_requires_stream_claim_test() ->
    % The attestation recipe pins its base to stream evidence. It sees no
    % sibling commitment, so the pin is on the claim it re-parses: a signed
    % claim that names no stream source must not verify under the
    % attestation commitment, though its claim commitment still holds.
    {Compressed, _} = sample_channel_keys(),
    ChannelRaw = channel_claim_tx(Compressed),
    {ok, ChannelMsg} = channel_output_message(ChannelRaw, 0),
    Repost = proto_field(3, proto_field(1, <<0:160>>)),
    {ok, ClaimMsg} =
        claim_output_message(
            signed_claim_tx_for_channel(ChannelMsg, <<1:256>>, Repost),
            0
        ),
    {ok, Committed} = with_attestation_commitment(ClaimMsg, ChannelMsg),
    [{ClaimID, AttID}] =
        [
            {ID1, ID2}
         ||
            {ID1, #{ <<"evidence">> := <<"claim">> }} <-
                maps:to_list(maps:get(<<"commitments">>, Committed)),
            {ID2, #{ <<"evidence">> := <<"attestation">> }} <-
                maps:to_list(maps:get(<<"commitments">>, Committed))
        ],
    ?assertEqual(
        true,
        hb_message:verify(Committed, #{ <<"ids">> => [ClaimID] }, #{})
    ),
    ?assertEqual(
        false,
        hb_message:verify(Committed, #{ <<"ids">> => [AttID] }, #{})
    ),
    ?assertEqual(
        false,
        hb_message:verify(Committed, #{ <<"ids">> => <<"all">> }, #{})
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

signed_stream_claim_for_channel(ChannelMsg, PrivKey) ->
    SDHash = crypto:hash(sha384, <<"signed stream">>),
    StreamProto = proto_field(1, proto_field(1, proto_field(6, SDHash))),
    Raw = signed_claim_tx_for_channel(ChannelMsg, PrivKey, StreamProto),
    {ok, StreamMsg} = stream_claim_message(Raw, 0),
    StreamMsg.

signed_claim_tx_for_channel(ChannelMsg, PrivKey, Proto) ->
    ChannelHash = reverse(binary:decode_hex(maps:get(<<"claim-id">>, ChannelMsg))),
    Digest = crypto:hash(sha256, <<0:256, 0:32/little, ChannelHash/binary, Proto/binary>>),
    Signature =
        der_to_compact(
            crypto:sign(ecdsa, sha256, {digest, Digest}, [PrivKey, secp256k1])
        ),
    Envelope = <<1, ChannelHash/binary, Signature/binary, Proto/binary>>,
    create_claim_tx(<<"video">>, Envelope).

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

der_to_compact(
    <<16#30, _TotalLen, 16#02, RLen, R0:RLen/binary, 16#02, SLen, S0:SLen/binary>>
) ->
    <<(fixed_int(R0))/binary, (fixed_int(S0))/binary>>.

fixed_int(Int) ->
    Trimmed = trim_zeroes(Int),
    Padding = 32 - byte_size(Trimmed),
    <<0:(Padding * 8), Trimmed/binary>>.

trim_zeroes(<<0, Rest/binary>> = Int) when byte_size(Int) > 32 ->
    trim_zeroes(Rest);
trim_zeroes(Int) ->
    Int.

-endif.
