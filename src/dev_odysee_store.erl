%%% @doc Read-only Odysee source device.
%%%
%%% `read' and `list' use the facade by default. `descriptor' and `blob'
%%% return complete verified bytes by SHA-384 hash. The facade serves
%%% `odysee/' paths, including uncommitted discovery and display metadata.
%%% Its evidence carries `lbry@1.0' commitments that are
%%% verified through `lib_lbry_commitment:verify_evidence/3' and narrowed
%%% to their committed keys. The SDK locates claims and supplies transaction bytes.
%%%
%%% Supported read paths (bare keys are classified onto them):
%%% <ul>
%%%   <li>`odysee/claim/(uri)': resolve a `lbry://' URI to claim evidence.</li>
%%%   <li>`odysee/claim-id/(id)': locate a claim by id (40 hex chars).</li>
%%%   <li>`odysee/channel/(uri-or-id)': channel evidence with the
%%%       normalized channel public key.</li>
%%%   <li>`odysee/stream/(uri)': stream evidence with a verified channel
%%%       attestation for signed media. A sourceless claim returns only
%%%       claim evidence.</li>
%%%   <li>`odysee/stream-id/(txid:nout)': stream evidence by outpoint.</li>
%%%   <li>`odysee/outpoint/(txid)/(nout)' and
%%%       `odysee/claim-output/(txid)/(nout)': immutable claim-output
%%%       evidence, trying the stream and channel kinds before the
%%%       default.</li>
%%%   <li>`odysee/transaction/(txid)': raw transaction evidence.</li>
%%%   <li>`odysee/descriptor/(sd-hash)': stream descriptor evidence.</li>
%%%   <li>`odysee/blob/(blob-hash)': encrypted blob evidence.</li>
%%%   <li>`odysee/source-claims/(encoded-query)': bounded legacy discovery
%%%       for server-side materializers. Results are locators only; callers
%%%       must hydrate the returned outpoints through immutable reads.</li>
%%% </ul>
-module(dev_odysee_store).
-implements(<<"odysee-store@1.0">>).
-device_libraries([
    lib_odysee_client, lib_odysee_util,
    lib_lbry_ancestry, lib_lbry_attestation, lib_lbry_claim_proto,
    lib_lbry_commitment, lib_lbry_stream_descriptor, lib_lbry_tx
]).
-export([read/3, list/3, outpoint/3, search_document/3, descriptor/3, blob/3]).

%% @doc Return only the fields selected by this local outpoint commitment.
%% Carry the proof as data for lbry@1.0/verify-outpoint because AO-Core
%% removes unsigned commitments from device replies.
outpoint(_Base, Req, Opts) ->
    ID = hb_maps:get(<<"outpoint-id">>, Req, undefined, Opts),
    Local = local_opts(Opts),
    maybe
        true ?= hb_util:is_human_id(ID),
        {ok, Msg} ?= hb_cache:read(ID, Local),
        true ?= is_map(Msg),
        Commitments = hb_maps:get(<<"commitments">>, Msg, #{}, Local),
        #{
            <<"commitment-device">> := <<"lbry@1.0">>,
            <<"native-id-type">> := <<"outpoint">>,
            <<"evidence">> := Kind,
            <<"committed">> := Keys
        } = Proof ?= hb_maps:get(ID, Commitments, undefined, Local),
        % An attestation also names an outpoint, but its ID hashes the signature.
        true ?= Kind == <<"claim">> orelse Kind == <<"channel">>,
        Output = hb_cache:ensure_all_loaded(hb_maps:with(Keys, Msg, Local), Local),
        {ok, #{ <<"output">> => Output, <<"proof">> => Proof }}
    else
        {error, _} = Error -> Error;
        _ -> {error, not_found}
    end.

%% @doc Flatten a selected claim output for discovery. The caller admits
%% the proof. This key only maps local fields and grants no read authority.
search_document(_Base, #{ <<"body">> := #{
        <<"claim-name">> := Name, <<"claim-id">> := ClaimID
    } = Msg }, Opts) ->
    Local = local_opts(Opts),
    case claim_outpoint(Msg, Local) of
        not_found -> {error, not_found};
        ID ->
            Value = hb_maps:get(<<"value">>, Msg, #{}, Local),
            Type = case Name of <<"@", _/binary>> -> <<"channel">>; _ -> <<"stream">> end,
            Media = hb_maps:get(<<"stream_type">>, Value, <<>>, Local),
            Attrs = hb_maps:get(Media, Value, #{}, Local),
            Tags = hb_util:message_to_ordered_list(
                hb_maps:get(<<"tags">>, Value, [], Local), Local
            ),
            {ok, #{
                <<"locator">> => ID,
                <<"claim-id">> => ClaimID,
                <<"name">> => Name,
                <<"type">> => Type,
                <<"title">> => hb_maps:get(<<"title">>, Value, <<>>, Local),
                <<"description">> => hb_maps:get(<<"description">>, Value, <<>>, Local),
                <<"channel">> => hb_maps:get(<<"signing-channel-id">>, Msg, <<>>, Local),
                <<"media">> => Media,
                <<"timestamp">> => hb_maps:get(<<"release_time">>, Value, 0, Local),
                <<"duration">> => hb_maps:get(<<"duration">>, Attrs, undefined, Local),
                <<"tag">> => Tags,
                <<"nsfw">> => case lists:any(fun mature_tag/1, Tags) of
                    true -> 1;
                    false -> 0
                end
            }}
    end;
search_document(_Base, _Req, _Opts) ->
    {error, not_found}.

mature_tag(Tag) ->
    is_binary(Tag) andalso unicode:characters_to_binary(Tag) == Tag andalso
        lists:member(string:trim(string:casefold(Tag)), [<<"mature">>, <<"nsfw">>]).

%% @doc Return the whole verified source bytes for browser decryption.
descriptor(Base, Req, Opts) ->
    bytes(Base, Req, <<"odysee/descriptor/">>, <<"raw">>, Opts).

blob(Base, Req, Opts) ->
    bytes(Base, Req, <<"odysee/blob/">>, <<"data">>, Opts).

bytes(Base, Req, Prefix, Field, Opts) ->
    Hash = hb_maps:get(<<"hash">>, Req, undefined, Opts),
    maybe
        ok ?= require_hex_size(Hash, 96, invalid_odysee_store_path),
        Path = <<Prefix/binary, Hash/binary>>,
        {ok, Msg} ?= read(Base, #{ <<"read">> => Path }, Opts),
        {ok, #{
            <<"content-type">> => <<"application/octet-stream">>,
            <<"body">> => hb_maps:get(Field, Msg, Opts)
        }}
    else
        Error -> with_http_status(Error)
    end.

%% The node supplies source options for ordinary device requests.
source(Opts) ->
    (hb_opts:get(<<"odysee-store">>, #{}, Opts))#{ <<"source">> => <<"odysee">> }.

%% @doc Only the facade lists a channel's claims or outpoints.
list(Base, Req, Opts) when not is_map_key(<<"source">>, Base) ->
    list(source(Opts), Req, Opts);
list(StoreOpts = #{ <<"source">> := <<"odysee">> },
        #{ <<"list">> := Key } = Req, NodeOpts) ->
    Path = canonical_list_path(normalize_key(Key)),
    case fixture(Path, StoreOpts, NodeOpts) of
        {ok, Items} when is_list(Items) ->
            {ok, Items};
        {ok, Msg} ->
            {ok, list_search_ids(Path, Msg, NodeOpts)};
        not_found ->
            list_live(Path, Req, StoreOpts, NodeOpts)
    end;
list(_Store, _Req, _Opts) ->
    {error, not_found}.

%% @doc A plain device base uses the facade. Explicit bases select one reader.
read(Base, Req, Opts) when not is_map_key(<<"source">>, Base) ->
    read(source(Opts), Req, Opts);
read(Store = #{ <<"source">> := <<"claim-output">> }, Req, Opts) ->
    dev_odysee_store_claim_output:read(Store, Req, Opts);
read(Store = #{ <<"source">> := <<"transaction">> }, Req, Opts) ->
    dev_odysee_store_transaction:read(Store, Req, Opts);
read(Store = #{ <<"source">> := <<"descriptor">> }, Req, Opts) ->
    dev_odysee_store_descriptor:read(Store, Req, Opts);
read(Store = #{ <<"source">> := <<"blob">> }, Req, Opts) ->
    dev_odysee_store_blob:read(Store, Req, Opts);
read(Store = #{ <<"source">> := <<"odysee">> },
        Req = #{ <<"read">> := <<"lbry/blob/", _/binary>> }, Opts) ->
    dev_odysee_store_blob:read(Store, Req, Opts);
read(Store = #{ <<"source">> := <<"odysee">> },
        Req = #{ <<"read">> := <<"lbry/", _/binary>> }, Opts) ->
    dev_odysee_store_descriptor:read(Store, Req, Opts);
read(StoreOpts = #{ <<"source">> := <<"odysee">> },
        #{ <<"read">> := Key }, NodeOpts) ->
    BareKey = normalize_key(Key),
    Path = canonical_read_path(BareKey),
    Result =
        case fixture(Path, StoreOpts, NodeOpts) of
            {ok, Msg} ->
                fixture_result(Msg, NodeOpts);
            not_found ->
                case read_live(Path, StoreOpts, NodeOpts) of
                    {ok, LiveMsg} = OK when is_map(LiveMsg) ->
                        warm_addresses(BareKey, Path, LiveMsg, StoreOpts, NodeOpts),
                        OK;
                    Other ->
                        Other
                end
        end,
    with_http_status(Result);
read(_Store, _Req, _Opts) ->
    {error, not_found}.

%% HyperBEAM derives a response status through `dev_meta:message_to_status/2',
%% which recognises a fixed set of atoms and falls through to a `200'
%% catch-all for everything else. A bare `{error, invalid_outpoint}' is
%% therefore served as HTTP 200 with the reason as the body, and a caller
%% cannot tell a served object from a refused one. Carry the status
%% explicitly so the boundary reports what actually happened.
%%
%% `not_found' is left exactly as it is: it already maps to 404, and callers
%% (`dev_cache' among them) branch on that precise shape to fall back.
with_http_status({error, not_found} = NotFound) ->
    NotFound;
with_http_status({error, Reason}) when is_atom(Reason) ->
    {error, #{
        <<"status">> => error_status(Reason),
        <<"body">> => atom_to_binary(Reason, utf8)
    }};
%% Tuple reasons only arise after input validation (a malformed path yields
%% an atom via `require_hex_size'/`valid_hex_size'): they carry the detail of
%% something the legacy source returned that did not parse or verify, e.g.
%% `{txid_mismatch, _, _}', `{hash_mismatch, _, _}', `{http_status, 4xx, _}'.
%% That is an upstream fault, so 502, with the tag as the body.
with_http_status({error, Reason}) when is_tuple(Reason), is_atom(element(1, Reason)) ->
    {error, #{
        <<"status">> => 502,
        <<"body">> => atom_to_binary(element(1, Reason), utf8)
    }};
with_http_status(Other) ->
    Other.

%% The caller named something that cannot address an object.
error_status(invalid_claim_id) -> 400;
error_status(invalid_nout) -> 400;
error_status(invalid_odysee_store_path) -> 400;
error_status(invalid_outpoint) -> 400;
error_status(invalid_outpoint_path) -> 400;
error_status(invalid_txid) -> 400;
error_status(missing_nout) -> 400;
error_status(missing_txid) -> 400;
%% The legacy source answered, but what it returned does not verify. The
%% request was well formed, so this is an upstream fault rather than a
%% client one.
error_status(invalid_claim_signature) -> 502;
error_status(invalid_evidence) -> 502;
error_status(invalid_proxy_json) -> 502;
error_status(invalid_tx_hex) -> 502;
error_status(native_commitment_failure) -> 502;
error_status(unsigned_claim) -> 502;
error_status(protected) -> 403;
%% Anything else is an object we cannot produce: absent upstream, or a claim
%% whose kind did not match the one the path asked for.
error_status(_) -> 404.

read_live(<<"odysee/claim-meta/", Encoded/binary>>, StoreOpts, NodeOpts) ->
    claim_meta_read(Encoded, StoreOpts, NodeOpts);
read_live(<<"odysee/claim/", Encoded/binary>>, StoreOpts, NodeOpts) ->
    maybe
        {ok, URI} ?= decode_uri_component(Encoded),
        {ok, Claim} ?=
            lib_odysee_client:resolve(URI, store_node_opts(StoreOpts, NodeOpts)),
        claim_evidence(Claim, undefined, StoreOpts, NodeOpts)
    end;
read_live(<<"odysee/claim-id/", Encoded/binary>>, StoreOpts, NodeOpts) ->
    maybe
        {ok, Decoded} ?= decode_component(Encoded),
        ClaimID = normalize_hex(Decoded),
        ok ?= require_hex_size(ClaimID, 40, invalid_claim_id),
        {ok, Claim} ?=
            lib_odysee_client:claim_search(
                ClaimID,
                store_node_opts(StoreOpts, NodeOpts)
            ),
        claim_evidence(Claim, ClaimID, StoreOpts, NodeOpts)
    end;
read_live(<<"odysee/channel-id/", Encoded/binary>>, StoreOpts, NodeOpts) ->
    read_live(<<"odysee/channel/", Encoded/binary>>, StoreOpts, NodeOpts);
read_live(<<"odysee/source-claims/", Encoded/binary>>, StoreOpts, NodeOpts) ->
    source_claims_read(Encoded, StoreOpts, NodeOpts);
read_live(<<"odysee/channel/", Encoded/binary>>, StoreOpts, NodeOpts) ->
    maybe
        {ok, Decoded} ?= decode_component(Encoded),
        channel_read(Decoded, StoreOpts, NodeOpts)
    end;
read_live(<<"odysee/stream/", Encoded/binary>>, StoreOpts, NodeOpts) ->
    maybe
        {ok, URI} ?= decode_uri_component(Encoded),
        {ok, Claim} ?=
            lib_odysee_client:resolve(URI, store_node_opts(StoreOpts, NodeOpts)),
        {ok, TxID} ?= claim_txid(Claim),
        {ok, Nout} ?= claim_nout(Claim),
        {ok, Msg} ?= outpoint_evidence(<<"stream">>, TxID, Nout, StoreOpts, NodeOpts),
        evidence_result(Msg, NodeOpts)
    end;
read_live(<<"odysee/stream-id/", Encoded/binary>>, StoreOpts, NodeOpts) ->
    maybe
        {ok, Outpoint} ?= decode_component(Encoded),
        {ok, TxID, Nout} ?= parse_bare_outpoint(Outpoint),
        {ok, Msg} ?= outpoint_evidence(<<"stream">>, TxID, Nout, StoreOpts, NodeOpts),
        evidence_result(Msg, NodeOpts)
    end;
read_live(<<"odysee/outpoint/", Rest/binary>>, StoreOpts, NodeOpts) ->
    read_live(<<"odysee/claim-output/", Rest/binary>>, StoreOpts, NodeOpts);
read_live(<<"odysee/claim-output/", Rest/binary>>, StoreOpts, NodeOpts) ->
    maybe
        {ok, TxID, Nout} ?= outpoint_path(Rest),
        read_native_outpoint(TxID, Nout, StoreOpts, NodeOpts)
    end;
read_live(<<"odysee/transaction/", Encoded/binary>>, StoreOpts, NodeOpts) ->
    maybe
        {ok, Decoded} ?= decode_component(Encoded),
        TxID = normalize_hex(Decoded),
        ok ?= require_hex_size(TxID, 64, invalid_txid),
        {ok, Msg} ?=
            dev_odysee_store_transaction:read(
                StoreOpts,
                #{ <<"read">> => TxID },
                NodeOpts
            ),
        evidence_result(Msg, NodeOpts)
    end;
read_live(<<"odysee/descriptor/", Encoded/binary>>, StoreOpts, NodeOpts) ->
    maybe
        {ok, SDHash} ?= decode_component(Encoded),
        {ok, Msg} ?=
            dev_odysee_store_descriptor:read(
                StoreOpts,
                #{ <<"read">> => SDHash },
                NodeOpts
            ),
        evidence_result(Msg, NodeOpts)
    end;
read_live(<<"odysee/blob/", Encoded/binary>>, StoreOpts, NodeOpts) ->
    maybe
        {ok, Hash} ?= decode_component(Encoded),
        {ok, Msg} ?=
            dev_odysee_store_blob:read(
                StoreOpts,
                #{ <<"read">> => Hash },
                NodeOpts
            ),
        evidence_result(Msg, NodeOpts)
    end;
read_live(<<"odysee/", _/binary>> = Path, StoreOpts, NodeOpts) ->
    dev_odysee_store_descriptor:read(StoreOpts, #{ <<"read">> => Path }, NodeOpts);
read_live(_Path, _StoreOpts, _NodeOpts) ->
    {error, not_found}.

%% @doc Build claim-family evidence from an SDK-located claim. The claim map
%% only supplies the immutable outpoint locator and the kind routing hint;
%% the evidence message is constructed from the raw transaction through the
%% claim-output store, so every returned fact is re-derived from committed
%% bytes. When the locator was addressed by claim id, the id derived from
%% the raw output must match the request.
claim_evidence(Claim, RequiredClaimID, StoreOpts, NodeOpts) ->
    maybe
        {ok, TxID} ?= claim_txid(Claim),
        {ok, Nout} ?= claim_nout(Claim),
        {ok, Msg} ?=
            outpoint_evidence(claim_kind(Claim), TxID, Nout, StoreOpts, NodeOpts),
        ok ?= require_claim_id(RequiredClaimID, Msg),
        evidence_result(Msg, NodeOpts)
    end.

%% Display-only compatibility metadata that cannot be derived from claim
%% bytes. Keep it on a separate uncommitted path so it never becomes part of
%% verified claim evidence.
claim_meta_read(Encoded, StoreOpts, NodeOpts) ->
    maybe
        {ok, Decoded} ?= decode_component(Encoded),
        ClaimID = normalize_hex(Decoded),
        ok ?= require_hex_size(ClaimID, 40, invalid_claim_id),
        {ok, Claim} ?=
            lib_odysee_client:claim_search(
                ClaimID,
                store_node_opts(StoreOpts, NodeOpts)
            ),
        {ok,
            maps:filter(
                fun(_K, V) -> V =/= not_found end,
                #{
                    <<"claim-id">> => ClaimID,
                    <<"timestamp">> =>
                        first_found([<<"timestamp">>], Claim, not_found, NodeOpts),
                    <<"height">> =>
                        first_found([<<"height">>], Claim, not_found, NodeOpts),
                    <<"source">> => <<"legacy-compatibility">>
                }
            )}
    end.

%% @doc Read a channel by claim id or `lbry://' URI. The channel-output
%% constructor fails closed when the located output is not a channel claim.
channel_read(Decoded, StoreOpts, NodeOpts) ->
    ChannelID = normalize_hex(Decoded),
    case valid_hex_size(ChannelID, 20) of
        true ->
            maybe
                {ok, Claim} ?=
                    lib_odysee_client:claim_search(
                        ChannelID,
                        store_node_opts(StoreOpts, NodeOpts)
                    ),
                channel_evidence(Claim, ChannelID, StoreOpts, NodeOpts)
            end;
        false ->
            maybe
                {ok, Claim} ?=
                    lib_odysee_client:resolve(
                        restore_uri_scheme(Decoded),
                        store_node_opts(StoreOpts, NodeOpts)
                    ),
                channel_evidence(Claim, undefined, StoreOpts, NodeOpts)
            end
    end.

channel_evidence(Claim, RequiredClaimID, StoreOpts, NodeOpts) ->
    maybe
        {ok, TxID} ?= claim_txid(Claim),
        {ok, Nout} ?= claim_nout(Claim),
        {ok, Msg} ?= kind_output(<<"channel">>, TxID, Nout, StoreOpts, NodeOpts),
        ok ?= require_claim_id(RequiredClaimID, Msg),
        evidence_result(Msg, NodeOpts)
    end.

claim_kind(Claim) when is_map(Claim) ->
    case maps:get(<<"value_type">>, Claim, undefined) of
        <<"channel">> -> <<"channel">>;
        <<"stream">> -> <<"stream">>;
        _ -> <<"claim">>
    end;
claim_kind(_Claim) ->
    <<"claim">>.

%% @doc Construct evidence for one output through the claim-output store,
%% attaching the channel attestation commitment to signed stream claims.
outpoint_evidence(<<"stream">>, TxID, Nout, StoreOpts, NodeOpts) ->
    case kind_output(<<"stream">>, TxID, Nout, StoreOpts, NodeOpts) of
        {ok, StreamMsg} ->
            attach_attestation(StreamMsg, StoreOpts, NodeOpts);
        {error, not_a_stream_claim} ->
            %% The SDK labels livestream placeholders `stream', but their
            %% protobuf carries no source, so no sd-hash exists and the
            %% stream constructor fails closed. The claim itself is still
            %% valid and verifiable, it simply has no stream media, so serve
            %% generic claim evidence rather than failing the whole read.
            %% Only this label degrades: a transport failure must propagate,
            %% otherwise a transient proxy error loses the descriptor hash.
            kind_output(<<"claim">>, TxID, Nout, StoreOpts, NodeOpts);
        Error ->
            Error
    end;
outpoint_evidence(Kind, TxID, Nout, StoreOpts, NodeOpts) ->
    kind_output(Kind, TxID, Nout, StoreOpts, NodeOpts).

kind_output(Kind, TxID, Nout, StoreOpts, NodeOpts) ->
    Store =
        case Kind of
            <<"claim">> -> maps:remove(<<"kind">>, StoreOpts);
            _ -> maps:put(<<"kind">>, Kind, StoreOpts)
        end,
    dev_odysee_store_claim_output:read(
        Store,
        #{ <<"read">> => <<TxID/binary, ":", (integer_to_binary(Nout))/binary>> },
        NodeOpts
    ).

%% @doc Locate the channel by the id in the signed envelope. Verify its
%% output and the stream signature before attaching the attestation.
%% The channel's proof strength records whether its id is derived or
%% asserted. Any failure rejects the read. Unsigned streams pass through.
attach_attestation(StreamMsg, StoreOpts, NodeOpts) ->
    Envelope = maps:get(<<"claim-envelope">>, StreamMsg, #{}),
    case maps:get(<<"signed">>, Envelope, false) of
        false ->
            {ok, StreamMsg};
        true ->
            maybe
                ChannelID = maps:get(<<"signing-channel-id">>, Envelope),
                {ok, ChannelClaim} ?=
                    lib_odysee_client:claim_search(
                        ChannelID,
                        store_node_opts(StoreOpts, NodeOpts)
                    ),
                {ok, ChannelTxID} ?= claim_txid(ChannelClaim),
                {ok, ChannelNout} ?= claim_nout(ChannelClaim),
                {ok, ChannelMsg} ?=
                    kind_output(
                        <<"channel">>,
                        ChannelTxID,
                        ChannelNout,
                        StoreOpts,
                        NodeOpts
                    ),
                lib_lbry_commitment:with_attestation_commitment(StreamMsg, ChannelMsg)
            end
    end.

%% @doc Resolve a bare outpoint to native committed claim-output evidence,
%% trying the stream and channel kinds before the default claim kind.
%% A transport failure must propagate: otherwise a transient proxy error
%% walks the whole kind list and returns weaker evidence (or `not_found')
%% for a claim that is perfectly readable a moment later.
read_native_outpoint(TxID, Nout, StoreOpts, NodeOpts) ->
    maybe
        {ok, Output} ?=
            dev_odysee_store_claim_output:fetch_output(
                StoreOpts,
                TxID,
                Nout,
                NodeOpts
            ),
        Kinds = [<<"stream">>, <<"channel">>, <<"claim">>],
        try_outpoint_kinds(Output, Kinds, StoreOpts, NodeOpts)
    end.

%% Try all kinds against the same verified transaction.
try_outpoint_kinds(Output, [Kind | Rest], StoreOpts, NodeOpts) ->
    case dev_odysee_store_claim_output:construct(Kind, Output) of
        {ok, Msg} when Kind == <<"stream">> ->
            maybe
                {ok, Stream} ?= attach_attestation(Msg, StoreOpts, NodeOpts),
                evidence_result(Stream, NodeOpts)
            end;
        {ok, Msg} ->
            evidence_result(Msg, NodeOpts);
        {error, Label} when Label == not_a_stream_claim;
                            Label == not_a_channel_claim ->
            try_outpoint_kinds(Output, Rest, StoreOpts, NodeOpts);
        Error ->
            Error
    end;
try_outpoint_kinds(_Output, [], _StoreOpts, _NodeOpts) ->
    {error, not_found}.

%% @doc Fail closed and narrow: every message leaving the store must carry
%% verifying native commitments, and only its committed keys. The narrowed
%% message is written to the node's local stores before it is returned, so
%% its sub-messages are servable wherever the evidence itself is -- the
%% HTTP layer links nested maps against the local store when encoding
%% unbundled responses, and peers read the same copies through the cache.
evidence_result(Msg, Opts) ->
    case
        lib_lbry_commitment:verify_evidence(Msg, #{ <<"ids">> => <<"all">> }, Opts)
    of
        true ->
            case hb_message:with_only_committed(Msg, Opts) of
                {ok, Narrowed} ->
                    hb_cache:write(Narrowed, local_opts(Opts)),
                    {ok, Narrowed};
                Other -> Other
            end;
        false -> {error, invalid_evidence}
    end.

%% Keep evidence reads and write-back local. A miss must not query a gateway.
local_opts(Opts) ->
    Opts#{
        <<"store">> =>
            hb_store:scope(hb_opts:get(store, [], Opts), local)
    }.

require_claim_id(undefined, _Msg) ->
    ok;
require_claim_id(ClaimID, Msg) ->
    case maps:get(<<"claim-id">>, Msg, not_found) of
        ClaimID -> ok;
        Other -> {error, {claim_id_mismatch, Other, ClaimID}}
    end.

%% @doc Link a freshly-read message to its direct addresses: the bare outpoint
%% (immutable, so the shortcut cannot go stale) and, when the read used the
%% `ao:' form, that literal key as well. The message is written first to
%% obtain its cache id; `lbry@1.0' commitments carry no committer, so the id
%% cannot be recomputed independently of the write. Mutable locators are
%% never linked: they re-resolve through the store on every read. Warming
%% failure never breaks the read.
warm_addresses(BareKey, _Path, Msg, StoreOpts, NodeOpts) when is_map(Msg) ->
    Direct = strip_ao_prefix(BareKey),
    Keys =
        case is_bare_outpoint(Direct) of
            true -> lists:usort([BareKey, Direct]);
            false -> []
        end,
    catch link_local(Keys, Msg, local_stores(StoreOpts, NodeOpts), NodeOpts),
    ok;
warm_addresses(_BareKey, _Path, _Msg, _StoreOpts, _NodeOpts) ->
    ok.

strip_ao_prefix(<<"ao:", Rest/binary>>) -> Rest;
strip_ao_prefix(Key) -> Key.

link_local(_Keys, _Msg, [], _Opts) ->
    ok;
link_local(Keys, Msg, LocalStores, Opts) ->
    WriteOpts = Opts#{ <<"store">> => LocalStores },
    {ok, UncommittedID} = hb_cache:write(Msg, WriteOpts),
    %% Link to a COMMITMENT id, never to the uncommitted id `hb_cache:write'
    %% returns. `hb_cache' selects a message's commitment by the id the
    %% caller asked for, building `commitments/<Target>' from the requested
    %% path, so the uncommitted id names no commitment and serves the content
    %% with no proof at all.
    %%
    %% This makes the link target correct, not the link itself verifiable:
    %% these keys are locators (a path hash, a bare outpoint), and neither
    %% names a commitment either, so a read through one still arrives without
    %% proof. Callers that need proof address the object by its commitment id
    %% or by its canonical path. See `skeleton_blob_serves_and_addresses_test'
    %% in `hb_odysee_node' for both halves.
    Target = commitment_target(Msg, UncommittedID, WriteOpts),
    lists:foreach(
        fun(Key) -> hb_cache:link(Target, Key, WriteOpts) end,
        Keys
    ),
    ok.

commitment_target(Msg, UncommittedID, Opts) ->
    case hb_maps:keys(hb_maps:get(<<"commitments">>, Msg, #{}, Opts), Opts) of
        [] -> UncommittedID;
        [CommitmentID | _] -> CommitmentID
    end.

%% Follow `hb_store_gateway''s `local-store' convention when provided;
%% otherwise use the node's local stores.
local_stores(StoreOpts, NodeOpts) ->
    case hb_maps:get(<<"local-store">>, StoreOpts, not_found, NodeOpts) of
        not_found -> hb_store:scope(hb_opts:get(store, [], NodeOpts), local);
        false -> [];
        Stores when is_list(Stores) -> Stores;
        Store -> [Store]
    end.

is_bare_outpoint(<<TxID:64/binary, ":", Nout/binary>>) ->
    valid_hex_size(TxID, 32) andalso valid_uint(Nout);
is_bare_outpoint(_Key) ->
    false.

list_live(<<"odysee/channel-id/", Rest/binary>>, Req, StoreOpts, NodeOpts) ->
    case binary:split(Rest, <<"/">>) of
        [Encoded, <<"claim-outputs">>] ->
            list_channel_search(Encoded, Req, StoreOpts, NodeOpts, fun list_claim_outputs/2);
        [Encoded, <<"claims">>] ->
            list_channel_search(Encoded, Req, StoreOpts, NodeOpts, fun list_claim_ids/2);
        _ ->
            {error, not_found}
    end;
list_live(_Path, _Req, _StoreOpts, _NodeOpts) ->
    {error, not_found}.

%% Discovery is deliberately separate from evidence hydration. The SDK proxy
%% may locate current claims, but every selected outpoint is subsequently read
%% through the immutable store path and verified before it enters a snapshot.
source_claims_read(Encoded, StoreOpts, NodeOpts) ->
    maybe
        {ok, JSON} ?= decode_component(Encoded),
        Query = hb_json:decode(JSON),
        true ?= is_map(Query),
        source_claims_read_query(Query, StoreOpts, NodeOpts)
    else
        _ -> {error, invalid_odysee_store_path}
    end.

source_claims_read_query(Query, StoreOpts, NodeOpts) ->
    SearchReq = (maps:from_list(
        lists:filtermap(
            fun({RequestKey, SourceKey, Kind}) ->
                source_search_param(RequestKey, SourceKey, Kind, Query, NodeOpts)
            end,
            [
                {<<"channel_ids">>, <<"channel_ids">>, list},
                {<<"claim_ids">>, <<"claim_ids">>, list},
                {<<"not_channel_ids">>, <<"not_channel_ids">>, list},
                {<<"claim_type">>, <<"claim_type">>, list},
                {<<"stream_types">>, <<"stream_types">>, list},
                {<<"any_tags">>, <<"any_tags">>, list},
                {<<"all_tags">>, <<"all_tags">>, list},
                {<<"not_tags">>, <<"not_tags">>, list},
                {<<"order_by">>, <<"order_by">>, list},
                {<<"any_languages">>, <<"any_languages">>, list},
                {<<"page">>, <<"page">>, integer},
                {<<"page_size">>, <<"page_size">>, integer},
                {<<"limit_claims_per_channel">>, <<"limit_claims_per_channel">>, integer},
                {<<"duration">>, <<"duration">>, scalar_or_list},
                {<<"fee_amount">>, <<"fee_amount">>, scalar},
                {<<"has_source">>, <<"has_source">>, boolean},
                {<<"has_no_source">>, <<"has_no_source">>, boolean},
                {<<"has_channel_signature">>, <<"has_channel_signature">>, boolean},
                {<<"valid_channel_signature">>, <<"valid_channel_signature">>, boolean},
                {<<"reposted_claim_id">>, <<"reposted_claim_id">>, scalar},
                {<<"timestamp">>, <<"timestamp">>, scalar},
                {<<"release_time">>, <<"release_time">>, scalar},
                {<<"exclude_shorts">>, <<"exclude_shorts">>, boolean}
            ]
        )
    ))#{<<"no_totals">> => true},
    maybe
        {ok, Search} ?=
            lib_odysee_client:call(
                <<"claim_search">>,
                SearchReq,
                store_node_opts(StoreOpts, NodeOpts)
            ),
        Locators = list_claim_outputs(Search, NodeOpts),
        {ok, #{
            <<"content-type">> => <<"application/json">>,
            <<"cache-control">> => [<<"no-store">>, <<"no-cache">>],
            <<"body">> => hb_json:encode(Search),
            <<"locators">> => iolist_to_binary(lists:join(<<",">>, Locators)),
            <<"page">> => hb_maps:get(<<"page">>, SearchReq, 1, NodeOpts),
            <<"page-size">> => hb_maps:get(<<"page_size">>, SearchReq, length(Locators), NodeOpts)
        }}
    end.

source_search_param(RequestKey, SourceKey, Kind, Req, NodeOpts) ->
    case hb_maps:get(RequestKey, Req, not_found, NodeOpts) of
        not_found -> false;
        Value ->
            case source_search_value(Kind, Value) of
                not_found -> false;
                Parsed -> {true, {SourceKey, Parsed}}
            end
    end.

source_search_value(list, Value) when is_list(Value) -> Value;
source_search_value(list, Value) when is_binary(Value) ->
    [Item || Item <- binary:split(Value, <<",">>, [global]), Item =/= <<>>];
source_search_value(integer, Value) -> int_param(Value, 0);
source_search_value(boolean, true) -> true;
source_search_value(boolean, <<"true">>) -> true;
source_search_value(boolean, 1) -> true;
source_search_value(boolean, <<"1">>) -> true;
source_search_value(boolean, _Value) -> false;
source_search_value(scalar, Value) when is_binary(Value); is_integer(Value) -> Value;
source_search_value(scalar_or_list, Value) when is_list(Value) -> Value;
source_search_value(scalar_or_list, Value) when is_binary(Value); is_integer(Value) -> Value;
source_search_value(_Kind, _Value) -> not_found.

list_channel_search(Encoded, Req, StoreOpts, NodeOpts, Project) ->
    maybe
        {ok, ChannelID} ?= decode_component(Encoded),
        Page = int_param(hb_maps:get(<<"page">>, Req, 1, NodeOpts), 1),
        PageSize = int_param(
            hb_maps:get(<<"page-size">>, Req, 20, NodeOpts),
            20
        ),
        OrderBy = hb_maps:get(<<"order-by">>, Req, [<<"release_time">>], NodeOpts),
        {ok, Search} ?=
            lib_odysee_client:call(
                <<"claim_search">>,
                #{
                    <<"channel_ids">> => [normalize_hex(ChannelID)],
                    <<"claim_type">> => <<"stream">>,
                    <<"page">> => Page,
                    <<"page_size">> => PageSize,
                    <<"order_by">> => OrderBy,
                    <<"no_totals">> => true
                },
                store_node_opts(StoreOpts, NodeOpts)
            ),
        {ok, Project(Search, NodeOpts)}
    end.

fixture(Path, StoreOpts, Opts) ->
    Fixtures = hb_maps:get(<<"fixtures">>, StoreOpts, #{}, Opts),
    case hb_maps:get(Path, Fixtures, not_found, Opts) of
        not_found -> not_found;
        Msg when is_map(Msg) -> {ok, Msg};
        Msg -> {ok, hb_cache:ensure_all_loaded(Msg, Opts)}
    end.

%% Fixture messages carrying native commitments are held to the same bar as
%% live reads: verify, then narrow. Uncommitted fixtures (locator maps used
%% by the list surfaces) pass through untouched.
fixture_result(Msg, Opts) when is_map(Msg) ->
    case has_lbry_commitment(Msg, Opts) of
        true -> evidence_result(Msg, Opts);
        false -> {ok, Msg}
    end;
fixture_result(Bin, _Opts) ->
    {ok, Bin}.

has_lbry_commitment(Msg, Opts) ->
    Commitments = hb_maps:get(<<"commitments">>, Msg, #{}, Opts),
    lists:any(
        fun(Commitment) ->
            hb_maps:get(<<"commitment-device">>, Commitment, not_found, Opts)
                =:= <<"lbry@1.0">>
        end,
        hb_maps:values(Commitments, Opts)
    ).

claim_txid(Claim) when is_map(Claim) ->
    case maps:get(<<"txid">>, Claim, undefined) of
        TxID when is_binary(TxID) ->
            Normalized = normalize_hex(TxID),
            case valid_hex_size(Normalized, 32) of
                true -> {ok, Normalized};
                false -> {error, invalid_txid}
            end;
        _ ->
            {error, missing_txid}
    end;
claim_txid(_Claim) ->
    {error, missing_txid}.

claim_nout(Claim) when is_map(Claim) ->
    case maps:get(<<"nout">>, Claim, undefined) of
        Nout when is_integer(Nout), Nout >= 0 ->
            {ok, Nout};
        Nout when is_binary(Nout) ->
            non_negative_integer(Nout);
        _ ->
            {error, missing_nout}
    end;
claim_nout(_Claim) ->
    {error, missing_nout}.

first_found([], _Msg, Default, _Opts) ->
    Default;
first_found([Key | Rest], Msg, Default, Opts) ->
    case hb_maps:get(Key, Msg, not_found, Opts) of
        not_found -> first_found(Rest, Msg, Default, Opts);
        Value -> Value
    end.

list_claim_ids(Search, Opts) ->
    case first_found([<<"claim_ids">>], Search, not_found, Opts) of
        ClaimIDs when is_list(ClaimIDs) ->
            ClaimIDs;
        _ ->
            [
                ClaimID
            ||
                Claim <- first_found([<<"claims">>, <<"items">>], Search, [], Opts),
                ClaimID <- [first_found([<<"claim_id">>], Claim, not_found, Opts)],
                ClaimID =/= not_found
            ]
    end.

list_search_ids(Path, Search, Opts) ->
    case binary:match(Path, <<"/claim-outputs">>) of
        nomatch -> list_claim_ids(Search, Opts);
        _ -> list_claim_outputs(Search, Opts)
    end.

list_claim_outputs(Search, Opts) ->
    [
        Outpoint
    ||
        Claim <- first_found([<<"claims">>, <<"items">>], Search, [], Opts),
        Outpoint <- [claim_outpoint(Claim, Opts)],
        Outpoint =/= not_found
    ].

claim_outpoint(Claim, Opts) ->
    TxID = first_found([<<"txid">>], Claim, not_found, Opts),
    Nout = first_found([<<"nout">>], Claim, not_found, Opts),
    case {TxID, nout_binary(Nout)} of
        {TxID, NoutBin} when is_binary(TxID), is_binary(NoutBin) ->
            <<TxID/binary, ":", NoutBin/binary>>;
        _ ->
            not_found
    end.

nout_binary(Nout) when is_integer(Nout), Nout >= 0 ->
    integer_to_binary(Nout);
nout_binary(Nout) when is_binary(Nout) ->
    case valid_uint(Nout) of
        true -> Nout;
        false -> not_found
    end;
nout_binary(_Nout) ->
    not_found.

int_param(Value, _Default) when is_integer(Value) ->
    Value;
int_param(Value, Default) when is_binary(Value) ->
    try binary_to_integer(Value) of
        Int -> Int
    catch
        _:_ -> Default
    end;
int_param(_Value, Default) ->
    Default.

outpoint_path(Rest) ->
    case binary:split(Rest, <<"/">>) of
        [EncodedTxID, EncodedNout] ->
            maybe
                {ok, Decoded} ?= decode_component(EncodedTxID),
                TxID = normalize_hex(Decoded),
                ok ?= require_hex_size(TxID, 64, invalid_txid),
                {ok, NoutBin} ?= decode_component(EncodedNout),
                {ok, Nout} ?= non_negative_integer(NoutBin),
                {ok, TxID, Nout}
            end;
        _ ->
            {error, invalid_outpoint_path}
    end.

parse_bare_outpoint(<<TxID:64/binary, ":", NoutBin/binary>>) ->
    maybe
        Normalized = normalize_hex(TxID),
        true ?= valid_hex_size(Normalized, 32) orelse {error, invalid_outpoint},
        {ok, Nout} ?= non_negative_integer(NoutBin),
        {ok, Normalized, Nout}
    end;
parse_bare_outpoint(_Outpoint) ->
    {error, invalid_outpoint}.

require_hex_size(Hex, Size, _Error) when is_binary(Hex), byte_size(Hex) =:= Size ->
    ok;
require_hex_size(_Hex, _Size, Error) ->
    {error, Error}.

non_negative_integer(Bin) when is_binary(Bin) ->
    try
        Int = binary_to_integer(Bin),
        case Int >= 0 of
            true -> {ok, Int};
            false -> {error, invalid_nout}
        end
    catch _:_ ->
        {error, invalid_nout}
    end.

normalize_hex(Hex) when is_binary(Hex) ->
    hb_util:to_lower(Hex).

store_node_opts(StoreOpts, NodeOpts) ->
    hb_maps:merge(
        maps:without(
            [
                <<"fixtures">>,
                <<"store-module">>,
                <<"device">>,
                <<"trusted">>,
                <<"source">>,
                <<"name">>,
                <<"scope">>
            ],
            StoreOpts
        ),
        NodeOpts
    ).

normalize_key(Key) ->
    Path = hb_path:to_binary(Key),
    case Path of
        <<"/", Rest/binary>> -> Rest;
        _ -> Path
    end.

canonical_read_path(Path) ->
    case classify_native_path(Path) of
        {ok, NativePath} -> NativePath;
        _ -> Path
    end.

canonical_list_path(Path) ->
    case classify_channel_claims_list_path(Path) of
        {ok, NativePath} -> NativePath;
        _ -> Path
    end.

classify_channel_claims_list_path(<<ChannelID:40/binary, "/claim-outputs">>) ->
    case valid_hex_size(ChannelID, 20) of
        true -> {ok, <<"odysee/channel-id/", ChannelID/binary, "/claim-outputs">>};
        false -> not_found
    end;
classify_channel_claims_list_path(<<ChannelID:40/binary, "/claims">>) ->
    case valid_hex_size(ChannelID, 20) of
        true -> {ok, <<"odysee/channel-id/", ChannelID/binary, "/claims">>};
        false -> not_found
    end;
classify_channel_claims_list_path(_Path) ->
    not_found.

%% `ao:' ids are immutable only: outpoints, txids, and content hashes. A
%% claim id is a mutable locator (its current claim changes on update), so
%% it is never an `ao:' id; resolve it to an outpoint first.
classify_native_path(<<"ao:", Rest/binary>>) ->
    case classify_native_path(Rest) of
        {ok, <<"odysee/claim-id/", _/binary>>} -> not_found;
        Classified -> Classified
    end;
classify_native_path(<<TxID:64/binary, ":", Nout/binary>>) ->
    case valid_hex_size(TxID, 32) andalso valid_uint(Nout) of
        true -> {ok, <<"odysee/claim-output/", TxID/binary, "/", Nout/binary>>};
        false -> not_found
    end;
classify_native_path(Path) ->
    case {valid_hex_size(Path, 48), valid_hex_size(Path, 32), valid_hex_size(Path, 20)} of
        {true, _, _} -> {ok, <<"odysee/blob/", Path/binary>>};
        {_, true, _} -> {ok, <<"odysee/transaction/", Path/binary>>};
        {_, _, true} -> {ok, <<"odysee/claim-id/", Path/binary>>};
        _ -> not_found
    end.

valid_hex_size(Hex, Bytes) when is_binary(Hex), byte_size(Hex) =:= Bytes * 2 ->
    try binary:decode_hex(Hex) of
        Decoded -> byte_size(Decoded) =:= Bytes
    catch
        _:_ -> false
    end;
valid_hex_size(_Hex, _Bytes) ->
    false.

valid_uint(Bin) when is_binary(Bin), byte_size(Bin) > 0 ->
    try binary_to_integer(Bin) of
        Int -> Int >= 0
    catch
        _:_ -> false
    end;
valid_uint(_Bin) ->
    false.

decode_component(Encoded) ->
    try {ok, hb_util:bin(uri_string:percent_decode(Encoded))}
    catch _:_ -> {error, invalid_odysee_store_path}
    end.

decode_uri_component(Encoded) ->
    case decode_component(Encoded) of
        {ok, URI} -> {ok, restore_uri_scheme(URI)};
        Error -> Error
    end.

%% URI path components lose the double slash after the scheme when they pass
%% through path normalization; restore it so `lbry://' URIs survive a round
%% trip through a store key.
restore_uri_scheme(<<"lbry://", _/binary>> = URI) -> URI;
restore_uri_scheme(<<"http://", _/binary>> = URI) -> URI;
restore_uri_scheme(<<"https://", _/binary>> = URI) -> URI;
restore_uri_scheme(<<"lbry:/", Rest/binary>>) -> <<"lbry://", Rest/binary>>;
restore_uri_scheme(<<"http:/", Rest/binary>>) -> <<"http://", Rest/binary>>;
restore_uri_scheme(<<"https:/", Rest/binary>>) -> <<"https://", Rest/binary>>;
restore_uri_scheme(URI) -> URI.

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

%% An `ao:'-prefixed key resolves exactly like its bare form: the prefix is
%% stripped and the remainder classifies onto the same canonical path, so
%% outpoints, txids, and hashes need no alias or index scheme.
ao_prefixed_key_resolves_like_bare_test() ->
    Bytes = <<"ao addressed blob payload">>,
    Hash = lib_lbry_stream_descriptor:blob_hash(Bytes),
    Store = hb_test_utils:test_store(),
    Opts = #{ <<"store">> => [Store] },
    SourceStore = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
        <<"fixtures">> => #{ <<"lbry/blob/", Hash/binary>> => Bytes },
        <<"local-store">> => [Store]
    },
    {ok, Msg} = read(SourceStore, #{ <<"read">> => <<"ao:", Hash/binary>> }, Opts),
    Loaded = hb_cache:ensure_all_loaded(Msg, Opts),
    ?assertEqual(Hash, hb_maps:get(<<"blob-hash">>, Loaded, not_found, Opts)),
    ?assertEqual(
        true,
        hb_message:verify(Loaded, #{ <<"ids">> => <<"all">> }, Opts)
    ).

%% `ao:' ids are immutable: a claim id is a mutable locator, never an id.
ao_prefixed_claim_id_is_not_an_id_test() ->
    ClaimID = binary:copy(<<"c">>, 40),
    ?assertEqual(not_found, classify_native_path(<<"ao:", ClaimID/binary>>)),
    ?assertEqual(
        {ok, <<"odysee/claim-id/", ClaimID/binary>>},
        classify_native_path(ClaimID)
    ).

%% A transport failure must NOT be mistaken for "this claim is not a stream".
%% The stream-to-claim fallback exists for livestream placeholders whose
%% protobuf carries no source; if it also swallowed fetch errors, a transient
%% proxy failure would yield claim evidence with no `sd-hash'.
outpoint_evidence_propagates_transport_errors_test() ->
    Unreachable =
        (dev_odysee_store_fixtures:store(<<"odysee">>))#{
            %% Port 1 is reserved and refuses instantly, so this is a
            %% transport failure and never a claim-shape rejection.
            <<"lbry-proxy-node">> => <<"http://127.0.0.1:1">>,
            <<"http-client">> => httpc
        },
    TxID = binary:copy(<<"a">>, 64),
    Result = outpoint_evidence(<<"stream">>, TxID, 0, Unreachable, #{}),
    %% The property under test: it must not silently succeed with weaker
    %% evidence. `lib_odysee_client' reports transport and 5xx as
    %% `{failure, _}' and 4xx as `{error, _}'; either is acceptable here.
    ?assertNotMatch({ok, _}, Result),
    ?assert(element(1, Result) =:= failure orelse element(1, Result) =:= error).

bare_outpoint_propagates_transaction_failure_test() ->
    application:ensure_all_started(inets),
    TxID = binary:copy(<<"a">>, 64),
    {ok, Server, Handle} = hb_mock_server:start([
        {"/api/v1/proxy", proxy, {503, <<"unavailable">>}}
    ]),
    try
        Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
            <<"lbry-proxy-node">> => Server,
            <<"http-client">> => httpc
        },
        ?assertEqual(
            {failure, {http_status, 503, <<"unavailable">>}},
            read(Store, #{ <<"read">> => <<TxID/binary, ":0">> }, #{})
        ),
        % The transaction store retries once. No other kind may retry it.
        ?assertEqual(2, length(hb_mock_server:get_requests(Handle, proxy)))
    after
        hb_mock_server:stop(Handle)
    end.

decoded_store_uri_preserves_claim_id_test() ->
    URI = <<"lbry://@rave#5383026b8b74683313ad6ea5c72f27eedcae026c">>,
    ?assertEqual(
        {ok, URI},
        decode_uri_component(<<"lbry:/@rave#5383026b8b74683313ad6ea5c72f27eedcae026c">>)
    ).

search_document_test() ->
    Msg = #{
        <<"claim-id">> => <<"id">>, <<"claim-name">> => <<"film">>,
        <<"txid">> => <<"tx">>, <<"nout">> => 2,
        <<"value">> => #{
            <<"tags">> => [<<" Mature ">>], <<"stream_type">> => <<"video">>,
            <<"release_time">> => 123, <<"video">> => #{ <<"duration">> => 45 }
        }
    },
    Req = #{ <<"path">> => <<"search-document">>, <<"body">> => Msg },
    {ok, Doc} = hb_ao:resolve(#{ <<"device">> => <<"odysee-store@1.0">> }, Req, #{}),
    ?assertMatch(#{
        <<"locator">> := <<"tx:2">>, <<"type">> := <<"stream">>,
        <<"tag">> := [<<" Mature ">>], <<"nsfw">> := 1,
        <<"media">> := <<"video">>, <<"timestamp">> := 123, <<"duration">> := 45
    }, Doc),
    ?assertMatch({ok, #{ <<"type">> := <<"channel">>, <<"nsfw">> := 0 }},
        search_document(#{}, #{ <<"body">> => maps:remove(<<"value">>,
            Msg#{ <<"claim-name">> := <<"@name">> }) }, #{})),
    ?assertEqual({error, not_found}, search_document(#{}, #{}, #{})).

local_outpoint_test() ->
    Opts = #{ <<"store">> => [hb_test_utils:test_store()] },
    #{ stream_tx_hex := Stream, channel_tx_hex := Channel } =
        dev_odysee_store_fixtures:signed_stream_fixture(<<1:256>>, <<1:256>>),
    {ok, Claim} = lib_lbry_commitment:stream_claim_message(binary:decode_hex(Stream), 0),
    {ok, Signer} = lib_lbry_commitment:channel_output_message(binary:decode_hex(Channel), 0),
    {ok, Msg} = lib_lbry_commitment:with_attestation_commitment(Claim, Signer),
    IDs = #{
        Kind => Key
     || Key := #{ <<"evidence">> := Kind } <- maps:get(<<"commitments">>, Msg)
    },
    #{ <<"claim">> := ID, <<"attestation">> := Attestation } = IDs,
    {ok, _} = hb_cache:write(Msg#{ <<"extra">> => <<"uncommitted">> }, Opts),
    Req = #{ <<"path">> => <<"outpoint">>, <<"outpoint-id">> => ID },
    {ok, Result} = hb_ao:resolve(#{ <<"device">> => <<"odysee-store@1.0">> }, Req, Opts),
    ?assertNot(maps:is_key(<<"extra">>, maps:get(<<"output">>, Result))),
    ?assertEqual({error, not_found}, outpoint(#{}, Req#{ <<"outpoint-id">> => Attestation }, Opts)),
    ?assertEqual(
        {ok, true},
        hb_ao:resolve(
            #{ <<"device">> => <<"lbry@1.0">> },
            Result#{ <<"path">> => <<"verify-outpoint">>, <<"outpoint-id">> => ID },
            Opts
        )
    ).

missing_outpoint_test() ->
    Opts = #{ <<"store">> => [hb_test_utils:test_store()] },
    Req = #{ <<"outpoint-id">> => hb_util:human_id(crypto:strong_rand_bytes(32)) },
    ?assertEqual({error, not_found}, outpoint(#{}, Req, Opts)).

non_legacy_outpoint_test() ->
    Opts = #{ <<"store">> => [hb_test_utils:test_store()] },
    {ok, ID} = hb_cache:write(#{ <<"body">> => <<"ordinary message">> }, Opts),
    ?assertEqual({error, not_found}, outpoint(#{}, #{ <<"outpoint-id">> => ID }, Opts)).

whole_source_bytes_test() ->
    {Raw, SDHash, BlobHash, Encrypted} = sample_descriptor(),
    Device = #{ <<"device">> => <<"odysee-store@1.0">> },
    Opts = #{ <<"odysee-store">> => #{
        <<"fixtures">> => #{ SDHash => Raw, BlobHash => Encrypted }
    }},
    lists:foreach(
        fun({Key, Hash, Bytes}) ->
            Req = #{ <<"path">> => Key, <<"hash">> => Hash },
            {ok, Result} = hb_ao:resolve(Device, Req, Opts),
            ?assertEqual(<<"application/octet-stream">>, maps:get(<<"content-type">>, Result)),
            ?assertEqual(Bytes, maps:get(<<"body">>, Result)),
            Bad = #{ <<"odysee-store">> => #{
                <<"fixtures">> => #{ Hash => <<"tampered">> }
            }},
            ?assertMatch({error, _}, hb_ao:resolve(Device, Req, Bad))
        end,
        [{<<"descriptor">>, SDHash, Raw}, {<<"blob">>, BlobHash, Encrypted}]
    ),
    ?assertMatch({error, #{ <<"status">> := 400 }}, blob(Device, #{}, Opts)).

bare_sha384_read_returns_native_blob_test() ->
    Bytes = <<"encrypted blob payload">>,
    Hash = lib_lbry_stream_descriptor:blob_hash(Bytes),
    Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
        <<"fixtures">> => #{ <<"lbry/blob/", Hash/binary>> => Bytes }
    },
    ?assertEqual(<<"odysee/blob/", Hash/binary>>, canonical_read_path(Hash)),
    {ok, Msg} = read(Store, #{ <<"read">> => Hash }, #{}),
    ?assertEqual(Hash, maps:get(<<"blob-hash">>, Msg)),
    ?assertEqual(Bytes, maps:get(<<"data">>, Msg)),
    ?assertEqual(
        lib_lbry_commitment:content_digest_sha384(Bytes),
        maps:get(<<"content-digest">>, Msg)
    ),
    [Commitment] = maps:values(maps:get(<<"commitments">>, Msg)),
    ?assertEqual(<<"lbry@1.0">>, maps:get(<<"commitment-device">>, Commitment)),
    ?assertEqual(<<"blob">>, maps:get(<<"evidence">>, Commitment)),
    ?assertEqual(
        true,
        hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
    ).

bare_sha384_descriptor_read_returns_native_descriptor_test() ->
    {Raw, SDHash, _BlobHash, _Ciphertext} = sample_descriptor(),
    Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
        <<"fixtures">> => #{ <<"lbry/descriptor/", SDHash/binary>> => Raw }
    },
    {ok, Msg} =
        read(Store, #{ <<"read">> => <<"odysee/descriptor/", SDHash/binary>> }, #{}),
    ?assertEqual(SDHash, maps:get(<<"sd-hash">>, Msg)),
    [Commitment] = maps:values(maps:get(<<"commitments">>, Msg)),
    ?assertEqual(<<"descriptor">>, maps:get(<<"evidence">>, Commitment)),
    ?assertEqual(
        true,
        hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
    ).

bare_txid_read_returns_native_transaction_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, TxMsg} = lib_lbry_commitment:transaction_message(Raw),
    TxID = maps:get(<<"txid">>, TxMsg),
    Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
        <<"fixtures">> => #{
            <<"odysee/transaction/", TxID/binary>> => TxMsg
        }
    },
    ?assertEqual(<<"odysee/transaction/", TxID/binary>>, canonical_read_path(TxID)),
    {ok, Msg} = read(Store, #{ <<"read">> => TxID }, #{}),
    ?assertEqual(TxID, maps:get(<<"txid">>, Msg)),
    ?assertEqual(hb_util:encode(Raw), maps:get(<<"raw">>, Msg)),
    [Commitment] = maps:values(maps:get(<<"commitments">>, Msg)),
    ?assertEqual(<<"transaction">>, maps:get(<<"evidence">>, Commitment)),
    ?assertEqual(
        true,
        hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
    ).

bare_claim_id_read_returns_committed_claim_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, ClaimOutput} = lib_lbry_commitment:claim_output_message(Raw, 0),
    ClaimID = maps:get(<<"claim-id">>, ClaimOutput),
    Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
        <<"fixtures">> => #{
            <<"odysee/claim-id/", ClaimID/binary>> => ClaimOutput
        }
    },
    ?assertEqual(
        <<"odysee/claim-id/", ClaimID/binary>>,
        canonical_read_path(ClaimID)
    ),
    {ok, Msg} = read(Store, #{ <<"read">> => ClaimID }, #{}),
    ?assertEqual(ClaimID, maps:get(<<"claim-id">>, Msg)),
    [Commitment] = maps:values(maps:get(<<"commitments">>, Msg)),
    ?assertEqual(<<"claim">>, maps:get(<<"evidence">>, Commitment)),
    ?assertEqual(
        true,
        hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
    ).

claim_output_path_aliases_return_native_claim_output_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    TxID = lib_lbry_tx:txid(Raw),
    {ok, ClaimOutput} = lib_lbry_commitment:claim_output_message(Raw, 0),
    Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
        <<"fixtures">> => #{
            <<"odysee/claim-output/", TxID/binary, "/0">> => ClaimOutput,
            <<"odysee/outpoint/", TxID/binary, "/0">> => ClaimOutput
        }
    },
    ?assertEqual(
        <<"odysee/claim-output/", TxID/binary, "/0">>,
        canonical_read_path(<<TxID/binary, ":0">>)
    ),
    {ok, ClaimOutputMsg} =
        read(Store, #{ <<"read">> => <<"odysee/claim-output/", TxID/binary, "/0">> }, #{}),
    {ok, OutpointMsg} =
        read(Store, #{ <<"read">> => <<"odysee/outpoint/", TxID/binary, "/0">> }, #{}),
    {ok, BareMsg} = read(Store, #{ <<"read">> => <<TxID/binary, ":0">> }, #{}),
    ?assertEqual(TxID, maps:get(<<"txid">>, ClaimOutputMsg)),
    ?assertEqual(0, maps:get(<<"nout">>, ClaimOutputMsg)),
    ?assertEqual(TxID, maps:get(<<"txid">>, OutpointMsg)),
    ?assertEqual(0, maps:get(<<"nout">>, OutpointMsg)),
    ?assertEqual(TxID, maps:get(<<"txid">>, BareMsg)),
    ?assertEqual(0, maps:get(<<"nout">>, BareMsg)).

direct_txid_get_returns_native_transaction_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, TxMsg} = lib_lbry_commitment:transaction_message(Raw),
    TxID = maps:get(<<"txid">>, TxMsg),
    Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
        <<"fixtures">> => #{
            <<"odysee/transaction/", TxID/binary>> => TxMsg
        }
    },
    {ok, Msg} = hb_ao:resolve(
        Store,
        #{ <<"path">> => <<"read">>, <<"read">> => TxID },
        #{ <<"hashpath">> => ignore }
    ),
    ?assertEqual(TxID, maps:get(<<"txid">>, Msg)),
    ?assertEqual(hb_util:encode(Raw), maps:get(<<"raw">>, Msg)).

source_claim_search_forwards_product_filters_test() ->
    application:ensure_all_started(inets),
    Response = dev_odysee_store_fixtures:proxy_result(#{ <<"items">> => [] }),
    {ok, Server, Handle} = hb_mock_server:start([
        {"/api/v1/proxy", proxy, {200, Response}}
    ]),
    try
        Query = #{
            <<"claim_type">> => [<<"stream">>],
            <<"stream_types">> => [<<"audio">>],
            <<"any_tags">> => [<<"music">>],
            <<"all_tags">> => [<<"purchase">>],
            <<"not_tags">> => [<<"mature">>],
            <<"any_languages">> => [<<"en">>],
            <<"order_by">> => [<<"effective_amount">>],
            <<"duration">> => [<<">=60">>, <<"<=600">>],
            <<"fee_amount">> => <<">0">>,
            <<"has_source">> => true,
            <<"has_no_source">> => false,
            <<"has_channel_signature">> => true,
            <<"valid_channel_signature">> => true,
            <<"reposted_claim_id">> => <<"abc123">>,
            <<"page">> => 2,
            <<"page_size">> => 24
        },
        StoreOpts = #{
            <<"lbry-proxy-node">> => Server,
            <<"http-client">> => httpc
        },
        {ok, _} = source_claims_read_query(Query, StoreOpts, #{}),
        [Req] = hb_mock_server:get_requests(Handle, proxy),
        Sent = hb_json:decode(maps:get(<<"body">>, Req)),
        Params = maps:get(<<"params">>, Sent),
        maps:foreach(
            fun(Key, Expected) -> ?assertEqual(Expected, maps:get(Key, Params)) end,
            Query
        ),
        ?assertEqual(true, maps:get(<<"no_totals">>, Params))
    after
        hb_mock_server:stop(Handle)
    end.

direct_outpoint_get_returns_native_claim_output_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    TxID = lib_lbry_tx:txid(Raw),
    Outpoint = <<TxID/binary, ":0">>,
    {ok, ClaimOutput} = lib_lbry_commitment:claim_output_message(Raw, 0),
    Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
        <<"fixtures">> => #{
            <<"odysee/claim-output/", TxID/binary, "/0">> => ClaimOutput
        }
    },
    {ok, Msg} = hb_ao:resolve(
        Store,
        #{ <<"path">> => <<"read">>, <<"read">> => Outpoint },
        #{ <<"hashpath">> => ignore }
    ),
    ?assertEqual(TxID, maps:get(<<"txid">>, Msg)),
    ?assertEqual(0, maps:get(<<"nout">>, Msg)),
    ?assertEqual(
        true,
        hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
    ).

live_claim_id_read_builds_native_claim_evidence_test() ->
    application:ensure_all_started(inets),
    TxID = <<"51d3cd6a27420addb648347410233931b862ab52660c1dba58806b5b0f38a460">>,
    ClaimID = <<"9cc7f0e3de8db3b2ffd6dc0b4f1a0f0ca48a6b49">>,
    SearchResponse =
        hb_json:encode(#{
            <<"jsonrpc">> => <<"2.0">>,
            <<"result">> => #{
                <<"items">> => [
                    #{
                        <<"claim_id">> => ClaimID,
                        <<"txid">> => TxID,
                        <<"nout">> => 0
                    }
                ]
            },
            <<"id">> => 1
        }),
    TxResponse =
        hb_json:encode(#{
            <<"jsonrpc">> => <<"2.0">>,
            <<"result">> => #{ <<"hex">> => lib_lbry_tx:task0_tx_hex() },
            <<"id">> => 1
        }),
    {ok, Server, Handle} = hb_mock_server:start([
        {"/api/v1/proxy", proxy, fun(Req) ->
            case maps:get(<<"qs">>, Req) of
                <<"m=claim_search">> -> {200, SearchResponse};
                <<"m=transaction_show">> -> {200, TxResponse}
            end
        end}
    ]),
    try
        Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
            <<"lbry-proxy-node">> => Server,
            <<"http-client">> => httpc
        },
        {ok, Msg} = read(Store, #{ <<"read">> => ClaimID }, #{ <<"store">> => [] }),
        ?assertEqual(ClaimID, maps:get(<<"claim-id">>, Msg)),
        ?assertEqual(TxID, maps:get(<<"txid">>, Msg)),
        [Commitment] = maps:values(maps:get(<<"commitments">>, Msg)),
        ?assertEqual(<<"lbry@1.0">>, maps:get(<<"commitment-device">>, Commitment)),
        ?assertEqual(<<"claim">>, maps:get(<<"evidence">>, Commitment)),
        ?assertEqual(
            true,
            hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
        )
    after
        hb_mock_server:stop(Handle)
    end.

live_outpoint_read_returns_stream_evidence_test() ->
    application:ensure_all_started(inets),
    TxID = <<"51d3cd6a27420addb648347410233931b862ab52660c1dba58806b5b0f38a460">>,
    ChannelTx = hb_util:decode(<<
        "AQAAAAKtj3oYusjdBAGVbVLZoc0AkoLQBd1SBi_kxoiCiUuP_QAAAABqRzBEAiAcV5xmWl5O"
        "jHhkXj7oQgq4DB12RRJeyxGOX6IAViMJywIgf94tB3AnpzT12TjUUTJT7BrACD44tEg2_X_B"
        "OLvnuGcBIQN4_zRMwfilRR57jzSGcLIMRK5EcErAXFn7k2rBpPJnaf_____Bba9fs0AGU0lj"
        "BE1cUze1pU7O6YW_TvLjS7YctD1ENwAAAABrSDBFAiEAxq8k-Aa_P_qrIZDNMJy95Y8YidRh"
        "HN6RrK6KI-Ft--cCIBkhfyE3uuKbqrKt0d4xr_93mMCRz9IlXMURCSrbk7UgASEDeP80TMH4"
        "pUUee480hnCyDESuRHBKwFxZ-5NqwaTyZ2n_____AqCGAQAAAAAA_R8DtxNAU0VNSU5FUklP"
        "U2FsdmF0b3JlFKoocFSpGOpaPFjtQyDZL7jHVF1YTdcCABJlCiED-k5f6fAvLxqMNOwVC5H3"
        "Ytiwe3vpQvJqqAxAkC1dvREiQCo-aHR0cHM6Ly90aHVtYnMub2R5Y2RuLmNvbS84MDRmN2Zh"
        "NjZmNjZlZmIzNDJiOTNkZGMyZTFmMzVlMi5qcGdCGHd3dy5saWJyZWluZm9ybWF0aW9ucy5i"
        "ZUqPBEwnaW50w6lncmFsaXTDqSBkZXMgcHVibGljYXRpb25zIHN1ciA6ICAKMS4gU2l0ZSA6"
        "ICAgICBodHRwczovL3d3dy5saWJyZWluZm9ybWF0aW9ucy5iZS8KMi4gQ2hhaW5lIDogaHR0"
        "cHM6Ly9jcm93ZGJ1bmtlci5jb20vQGxpYnJlaW5mb3JtYXRpb25zCjMuIENoYWluZSA6IGh0"
        "dHBzOi8vb2R5c2VlLmNvbS9AU0VNSU5FUklPU2FsdmF0b3JlOjUKNC4gV2hhdHNBcHAgOiBo"
        "dHRwczovL2NoYXQud2hhdHNhcHAuY29tL0J0a0ppcmhwVEM3TG1vdGpQc2ZHWmoKNS4gVMOp"
        "bMOpZ3JhbSA6IGh0dHBzOi8vdC5tZS9saWJyZWluZm9zCgpEJ2F2YW5jZSBqZSB2b3VzIHJl"
        "bWVyY2llIGRlIHNvdXRlbmlyIG1vbiB0cmF2YWlsIGVuIG1lIGZhaXNhbnQgdW4gZG9uIHBh"
        "ciA6CiBWaXJlbWVudCBiYW5jYWlyZSBlbiBjb21tdW5pY2F0aW9uICIgTm9tL1Byw6lub20v"
        "QWRyZXNzZSBlLW1haWwiCi0gTsKwIEJFMTkgMDAxMyAyNTc4IDc1MTIKLSBOwrAgQkU0MiAw"
        "NjM3IDU0MjkgMzM1NApPdSB2aWEgUGF5UGFsLk1lL2xpYnJlaW5mbwogLS0gUkEqP2h0dHBz"
        "Oi8vdGh1bWJzLm9keWNkbi5jb20vMjU2YmViMjY1Yzk2MmVlNTJlNTM0NjFlNDFkMDhhZDQu"
        "d2VicG1tdqkUtGLfyo8gMyP5xDdeQWDiV_YayniIrOx3AAAAAAAAGXapFLRi38qPIDMj-cQ3"
        "XkFg4lf2Gsp4iKwAAAAA"
    >>),
    {ok, Channel} = lib_lbry_tx:parse(ChannelTx),
    Fixture =
        dev_odysee_store_fixtures:fixture_from_txs(
            sample_descriptor(),
            ChannelTx,
            Channel,
            binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
            <<"03fa4e5fe9f02f2f1a8c34ec150b91f762d8b07b7be942f26aa80c40902d5dbd11">>
        ),
    {ok, Server, Handle} = dev_odysee_store_fixtures:fixture_server(Fixture, #{}),
    try
        Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
            <<"lbry-proxy-node">> => Server,
            <<"http-client">> => httpc
        },
        Name = integer_to_binary(erlang:unique_integer([positive, monotonic])),
        Local = #{
            <<"store-module">> => hb_store_fs,
            <<"name">> => <<"cache-TEST/odysee-order-", Name/binary>>
        },
        Opts = #{ <<"store">> => [Local] },
        ID = lib_lbry_commitment:commitment_id(lib_lbry_commitment:outpoint_bytes(TxID, 0)),
        Read =
            fun(Path) ->
                {ok, Record} = read(Store, #{ <<"read">> => Path }, Opts),
                {ok, Exact} = outpoint(#{}, #{ <<"outpoint-id">> => ID }, Opts),
                {Record, Exact}
            end,
        ClaimID = maps:get(stream_claim_id, Fixture),
        Located = <<"odysee/claim-id/", ClaimID/binary>>,
        Plain = <<"odysee/claim-output/", TxID/binary, "/0">>,
        {Msg, Exact} = Read(Located),
        ?assertMatch(#{ <<"output">> := #{ <<"channel-evidence">> := _ } }, Exact),
        lists:foreach(
            fun(Path) -> ?assertEqual({Msg, Exact}, Read(Path)) end,
            [
                Plain,
                Located,
                <<"odysee/outpoint/", TxID/binary, "/0">>,
                <<TxID/binary, ":0">>,
                <<"ao:", TxID/binary, ":0">>,
                <<"odysee/stream-id/", TxID/binary, ":0">>
            ]
        ),
        ?assertEqual(TxID, maps:get(<<"txid">>, Msg)),
        ?assertEqual(0, maps:get(<<"nout">>, Msg)),
        ?assert(is_binary(maps:get(<<"sd-hash">>, Msg))),
        Kinds =
            lists:sort([
                maps:get(<<"evidence">>, Commitment)
             ||
                Commitment <- maps:values(maps:get(<<"commitments">>, Msg))
            ]),
        ?assertEqual([<<"attestation">>, <<"claim">>, <<"stream">>], Kinds),
        ?assertEqual(
            true,
            hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
        )
    after
        hb_mock_server:stop(Handle)
    end.

bare_channel_id_claims_list_returns_claim_ids_test() ->
    ChannelID = <<"fb364ef587872515f545a5b4b3182b58073f230f">>,
    ClaimID1 = <<"346c1fed0fbc2f0b3ecc8bf3915aa8aaa029c169">>,
    ClaimID2 = <<"3fda836a92faaceedfe398225fb9b2ee2ed1f01a">>,
    Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
        <<"fixtures">> => #{
            <<"odysee/channel-id/", ChannelID/binary, "/claims">> => #{
                <<"items">> => [
                    #{ <<"claim_id">> => ClaimID1 },
                    #{ <<"claim_id">> => ClaimID2 }
                ]
            }
        }
    },
    ?assertEqual(
        <<"odysee/channel-id/", ChannelID/binary, "/claims">>,
        canonical_list_path(<<ChannelID/binary, "/claims">>)
    ),
    {ok, ClaimIDs} = hb_ao:resolve(
        Store,
        #{ <<"path">> => <<"list">>, <<"list">> => <<ChannelID/binary, "/claims">> },
        #{}
    ),
    ?assertEqual([ClaimID1, ClaimID2], ClaimIDs).

bare_channel_id_claim_outputs_list_returns_immutable_outpoints_test() ->
    ChannelID = <<"fb364ef587872515f545a5b4b3182b58073f230f">>,
    ClaimID = <<"346c1fed0fbc2f0b3ecc8bf3915aa8aaa029c169">>,
    TxID1 = <<"6f4fc565d9f7b553c2b87b17f0e1821adc281b6331b926d72df44ee45d44f284">>,
    TxID2 = <<"8c2c68213df87840edcb0a5a2d2e093f5d2ecc4be82a4f86bfc320778ee8305d">>,
    Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
        <<"fixtures">> => #{
            <<"odysee/channel-id/", ChannelID/binary, "/claim-outputs">> => #{
                <<"items">> => [
                    #{ <<"claim_id">> => ClaimID, <<"txid">> => TxID1, <<"nout">> => 0 },
                    #{ <<"claim_id">> => ClaimID, <<"txid">> => TxID2, <<"nout">> => <<"2">> },
                    #{ <<"claim_id">> => ClaimID }
                ]
            }
        }
    },
    ?assertEqual(
        <<"odysee/channel-id/", ChannelID/binary, "/claim-outputs">>,
        canonical_list_path(<<ChannelID/binary, "/claim-outputs">>)
    ),
    {ok, Outpoints} = hb_ao:resolve(
        Store,
        #{ <<"path">> => <<"list">>, <<"list">> => <<ChannelID/binary, "/claim-outputs">> },
        #{}
    ),
    ?assertEqual([<<TxID1/binary, ":0">>, <<TxID2/binary, ":2">>], Outpoints).

%% Warming mechanics: a live-resolved native claim output must be readable
%% back from the local store by every address warming links, so a later
%% `GET /(id)' never re-hits the proxy. Two addresses are linked: the bare
%% outpoint key (immutable, so the shortcut stays correct) and the canonical
%% path's alias id (which is what makes the object addressable by a plain id
%% on any node).
bare_outpoint_warm_cache_links_local_store_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    TxID = lib_lbry_tx:txid(Raw),
    Outpoint = <<TxID/binary, ":0">>,
    {ok, ClaimOutput} = lib_lbry_commitment:claim_output_message(Raw, 0),
    Timestamp = integer_to_binary(erlang:unique_integer([positive, monotonic])),
    LocalStore = #{
        <<"store-module">> => hb_store_fs,
        <<"name">> => <<"cache-TEST/odysee-warm-", Timestamp/binary>>
    },
    hb_store:reset(LocalStore),
    Opts = #{ <<"store">> => [LocalStore] },
    Path = <<"odysee/outpoint/", TxID/binary, "/0">>,
    ?assert(is_bare_outpoint(Outpoint)),
    ok = warm_addresses(Outpoint, Path, ClaimOutput, #{}, Opts),
    {ok, Cached0} = hb_cache:read(Outpoint, Opts),
    Cached = hb_cache:ensure_all_loaded(Cached0, Opts),
    ?assertEqual(TxID, hb_maps:get(<<"txid">>, Cached, not_found, Opts)),
    ?assertEqual(
        maps:get(<<"claim-id">>, ClaimOutput),
        hb_maps:get(<<"claim-id">>, Cached, not_found, Opts)
    ),
    %% An `ao:'-form read warms both the literal `ao:' key and the bare
    %% outpoint, so either address hits the cache afterwards.
    AoKey = <<"ao:", Outpoint/binary>>,
    ok = warm_addresses(AoKey, Path, ClaimOutput, #{}, Opts),
    ?assertMatch({ok, _}, hb_cache:read(AoKey, Opts)),
    %% A mutable locator never becomes a direct address: nothing is linked.
    LocatorPath = <<"odysee/claim/x">>,
    ok = warm_addresses(LocatorPath, LocatorPath, ClaimOutput, #{}, Opts),
    ?assertMatch({error, not_found}, hb_cache:read(LocatorPath, Opts)),
    %% Warming without local stores is a harmless no-op.
    ?assertEqual(
        ok,
        warm_addresses(Outpoint, Path, ClaimOutput, #{}, #{ <<"store">> => [] })
    ).

sample_descriptor() ->
    dev_odysee_store_fixtures:sample_descriptor(<<"hello verified legacy stream">>).

v1_signed_output_read_test() ->
    application:ensure_all_started(inets),
    Raw = hb_util:decode(<<
        "AQAAAAKgdp8ZfCsMoFnneShV4xrB-lSL2hPhdNsPjA6IwXgqih4AAABqRzBEAiA1mDSEVFqf"
        "x718RehUSE_C-Sau54SWkMJQPKIOOhdpiAIgEGOwLmUSK8SwG5hUTjigWDHZRp-9yzMDjiVf"
        "nU_j2nkBIQO8IofnfeaQ1qcR6Wk5LwhYBvTGf1O3nJAPmKnzN3GiHv____-gdp8ZfCsMoFnn"
        "eShV4xrB-lSL2hPhdNsPjA6IwXgqih8AAABrSDBFAiEAogMJMwyh7MMFRGq6ot3tAinYQGgM"
        "NQXiUrPtVDhRFBACIEMOKK7_6gDRg3gNXj2taGXXdIgf2CF9qi681peDhK0RASEDrkgmu3bo"
        "e3hOnLIEUVb-__Wk4dGyJ--n8jBojY_Wpej_____AkB-BQAAAAAAGXapFOi8QA5pnH2jNmno"
        "x5dWF9iWUf0jiKxAQg8AAAAAAP2IAbUUeWEtbWFkcmU0NDg5NjM1OTQzNjlNVAEIARABGu8B"
        "CAESpwEIBBABGhRZYSBtYWRyZTQ0ODk2MzU5NDM2OSIsCmh0dHBzOi8vd3d3LnlvdXR1YmUu"
        "Y29tL3dhdGNoP3Y9WWdfYmpyQlBBTVkqDkNocnptYXh4IDIyMTU3MhxDb3B5cmlnaHRlZCAo"
        "Y29udGFjdCBhdXRob3IpOABKKWh0dHBzOi8vYmVyay5uaW5qYS90aHVtYm5haWxzL1lnX2Jq"
        "ckJQQU1ZUgBaABpBCAEQARow74FHLH8JinGX_chUj8pXmiPIoZTb64zMyomq6D2vLB1DoTMd"
        "Ff7NSzyWcA8PA3uCIgl2aWRlby9tcDQqXAgBEAMaQM877ss2GsZTPd3K8Fe-4RVY1gAIqmXN"
        "IEoguZLrMmfs23z69zoJ2Yi32zgTjR6HbKqIa6gSsQUCxtNW7VqM9LwiFDHr4n7DBlCFldmX"
        "bTwUk-c3d6XIbXV2qRTovEAOaZx9ozZp6MeXVhfYllH9I4isAAAAAA"
    >>),
    ChannelTx = hb_util:decode(<<
        "AQAAAAGlZiEnYa9wzf56yS4wlHXxfDYhJDRZ1ptlQUkP13CSkQAAAABrSDBFAiEAh5xb-oFk"
        "TviI-v4Ihk50oCUTIlDF7kWIPPcmfmjxPTMCIBNfUfqRVSOmeY2td_KlpoL0woVmpGQa1vSE"
        "su-Ly5PnASECJvnThHt5DhxqLJHgJ4e_1qWjLK3HFr2Y6AQwvXC9uJn_____AkBCDwAAAAAA"
        "kbUOQENocnptYXh4MjIxNTdMZAgBEAIiXggBEAMiWDBWMBAGByqGSM49AgEGBSuBBAAKA0IA"
        "BBptMIU1YUHB_P6BdJeABKoXyUy31ZkNbY9pVGHmuzBBCJfEw3uKjHKSmeYPGKsGg1XryOkx"
        "4o_2Kq1jHDQp4ultdXapFOxjBw3TIjf-xQo9h0edfq5Tct-diKwA3W0AAAAAABl2qRSr89MR"
        "Fs0WZkxCqLut3FCRRAzt0YisAAAAAA"
    >>),
    {ok, Tx} = lib_lbry_tx:parse(Raw),
    [_, Output | _] = maps:get(<<"outputs">>, Tx),
    [First | _] = maps:get(<<"inputs">>, Tx),
    {ok, Digest} = lib_lbry_attestation:signature_digest(First, Output),
    ?assertEqual(
        <<"776bb0f4af48d440a73720eb0e8d9a21b0ba8d1187349a62fb9f85162ae57cad">>,
        hb_util:to_hex(Digest)
    ),
    {ok, Channel} = lib_lbry_commitment:channel_output_message(ChannelTx, 0),
    Fixture = #{
        descriptor => sample_descriptor(),
        channel_txid => lib_lbry_tx:txid(ChannelTx),
        channel_tx_hex => hb_util:to_hex(ChannelTx),
        channel_claim_id => maps:get(<<"claim-id">>, Channel),
        channel_public_key => maps:get(<<"public-key">>, Channel),
        stream_nout => 1
    },
    {ok, Signed} = v1_store_read(Raw, Fixture),
    ?assertEqual(1, maps:get(<<"nout">>, Signed)),
    ?assertEqual(
        maps:get(channel_claim_id, Fixture),
        maps:get(<<"signing-channel-id">>, Signed)
    ),
    ?assert(hb_message:verify(Signed, #{ <<"ids">> => <<"all">> }, #{})),
    Missing = Fixture#{ channel_claim_id => <<"0000000000000000000000000000000000000000">> },
    ?assertEqual({error, not_found}, v1_store_read(Raw, Missing)),
    Curve = binary:replace(ChannelTx, <<8, 1, 16, 3, 34, 88>>, <<8, 1, 16, 1, 34, 88>>),
    Unsupported = Fixture#{
        channel_txid => lib_lbry_tx:txid(Curve),
        channel_tx_hex => hb_util:to_hex(Curve)
    },
    ?assertEqual(
        {error, #{ <<"status">> => 404, <<"body">> => <<"unsupported_channel_curve">> }},
        v1_store_read(Raw, Unsupported)
    ),
    % Both outputs pay the same address. Only the claim output is signed.
    Script = maps:get(<<"payment-script">>, Output),
    [Change, Payment] = binary:matches(Raw, Script),
    Other = binary:replace(Raw, Script, <<0:200>>, [{scope, Change}]),
    {ok, StillSigned} = v1_store_read(Other, Fixture),
    ?assert(maps:is_key(<<"channel-evidence">>, StillSigned)),
    BadPayment = binary:replace(Raw, Script, <<0:200>>, [{scope, Payment}]),
    ?assertEqual(
        {error, #{ <<"status">> => 404, <<"body">> => <<"unsupported_payment_script">> }},
        v1_store_read(BadPayment, Fixture)
    ),
    Envelope = maps:get(<<"claim-envelope">>, Output),
    <<Byte, Tail/binary>> = Sig = maps:get(<<"claim-signature">>, Envelope),
    Bad = binary:replace(Raw, Sig, <<(Byte bxor 1), Tail/binary>>),
    ?assertEqual(
        {error, #{ <<"status">> => 502, <<"body">> => <<"invalid_claim_signature">> }},
        v1_store_read(Bad, Fixture)
    ).

v1_store_read(Raw, Fixture) ->
    {ok, Tx} = lib_lbry_tx:parse(Raw),
    [_, Output | _] = maps:get(<<"outputs">>, Tx),
    ID = maps:get(<<"claim-id">>, Output),
    TxID = lib_lbry_tx:txid(Raw),
    Records = Fixture#{
        stream_claim_id => ID,
        stream_txid => TxID,
        stream_tx_hex => hb_util:to_hex(Raw)
    },
    {ok, Server, Handle} = dev_odysee_store_fixtures:fixture_server(Records, #{}),
    try
        Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
            <<"lbry-proxy-node">> => Server,
            <<"http-client">> => httpc
        },
        Read = fun(Path) -> read(Store, #{ <<"read">> => Path }, #{ <<"store">> => [] }) end,
        Result = Read(<<"odysee/claim-id/", ID/binary>>),
        ?assertEqual(Result, Read(<<"odysee/stream-id/", TxID/binary, ":1">>)),
        ?assertEqual(Result, Read(<<"odysee/claim-output/", TxID/binary, "/1">>)),
        Result
    after
        hb_mock_server:stop(Handle)
    end.

%% Adversarial coverage for the attestation-enforcing stream-id path,
%% The
%% live path must fail closed on forged or misbound signatures and serve
%% unsigned (anonymous) claims without an attestation commitment.
stream_id_read_rejects_forged_signature_test() ->
    application:ensure_all_started(inets),
    Fixture = dev_odysee_store_fixtures:signed_stream_fixture(<<1:256>>, <<2:256>>),
    {ok, Server, Handle} = dev_odysee_store_fixtures:fixture_server(Fixture, #{}),
    try
        Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
            <<"lbry-proxy-node">> => Server,
            <<"http-client">> => httpc
        },
        StreamTxID = maps:get(stream_txid, Fixture),
        ?assertEqual(
            {error, #{
                <<"status">> => 502,
                <<"body">> => <<"invalid_claim_signature">>
            }},
            read(
                Store,
                #{ <<"read">> => <<"odysee/stream-id/", StreamTxID/binary, ":0">> },
                #{ <<"store">> => [] }
            )
        )
    after
        hb_mock_server:stop(Handle)
    end.

stream_id_read_rejects_channel_binding_mismatch_test() ->
    application:ensure_all_started(inets),
    FixtureA = dev_odysee_store_fixtures:signed_stream_fixture(<<1:256>>, <<1:256>>),
    FixtureB = dev_odysee_store_fixtures:signed_stream_fixture(<<2:256>>, <<2:256>>),
    {ok, Server, Handle} =
        dev_odysee_store_fixtures:fixture_server(FixtureA, #{
            channel_txid => maps:get(channel_txid, FixtureB),
            channel_tx_hex => maps:get(channel_tx_hex, FixtureB)
        }),
    try
        Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
            <<"lbry-proxy-node">> => Server,
            <<"http-client">> => httpc
        },
        StreamTxID = maps:get(stream_txid, FixtureA),
        ?assertEqual(
            {error, #{
                <<"status">> => 502,
                <<"body">> => <<"channel_binding_mismatch">>
            }},
            read(
                Store,
                #{ <<"read">> => <<"odysee/stream-id/", StreamTxID/binary, ":0">> },
                #{ <<"store">> => [] }
            )
        )
    after
        hb_mock_server:stop(Handle)
    end.

stream_id_read_serves_unsigned_claim_without_attestation_test() ->
    application:ensure_all_started(inets),
    Fixture = dev_odysee_store_fixtures:unsigned_stream_fixture(),
    {ok, Server, Handle} = dev_odysee_store_fixtures:fixture_server(Fixture, #{}),
    try
        Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
            <<"lbry-proxy-node">> => Server,
            <<"http-client">> => httpc
        },
        StreamTxID = maps:get(stream_txid, Fixture),
        {ok, Msg} =
            read(
                Store,
                #{ <<"read">> => <<"odysee/stream-id/", StreamTxID/binary, ":0">> },
                #{ <<"store">> => [] }
            ),
        Kinds =
            lists:sort([
                maps:get(<<"evidence">>, Commitment)
             ||
                Commitment <- maps:values(maps:get(<<"commitments">>, Msg))
            ]),
        ?assertEqual([<<"claim">>, <<"stream">>], Kinds),
        ?assertEqual(
            true,
            hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, #{})
        )
    after
        hb_mock_server:stop(Handle)
    end.

claim_id_read_rejects_locator_claim_id_mismatch_test() ->
    application:ensure_all_started(inets),
    BadClaimID = <<"0000000000000000000000000000000000000000">>,
    Claim = #{
        <<"claim_id">> => BadClaimID,
        <<"txid">> => <<"51d3cd6a27420addb648347410233931b862ab52660c1dba58806b5b0f38a460">>,
        <<"nout">> => 0
    },
    ClaimResponse =
        dev_odysee_store_fixtures:proxy_result(#{ <<"items">> => [Claim] }),
    TxResponse =
        dev_odysee_store_fixtures:proxy_result(#{ <<"hex">> => lib_lbry_tx:task0_tx_hex() }),
    {ok, Server, Handle} = hb_mock_server:start([
        {"/api/v1/proxy", proxy, fun(Req) ->
            case maps:get(<<"qs">>, Req) of
                <<"m=claim_search">> -> {200, ClaimResponse};
                <<"m=transaction_show">> -> {200, TxResponse}
            end
        end}
    ]),
    try
        Store = (dev_odysee_store_fixtures:store(<<"odysee">>))#{
            <<"lbry-proxy-node">> => Server,
            <<"http-client">> => httpc
        },
        ?assertEqual(
            {error, #{
                <<"status">> => 502,
                <<"body">> => <<"claim_id_mismatch">>
            }},
            read(
                Store,
                #{ <<"read">> => <<"odysee/claim-id/", BadClaimID/binary>> },
                #{ <<"store">> => [] }
            )
        )
    after
        hb_mock_server:stop(Handle)
    end.

-endif.
