%%% @doc The `lbry@1.0' codec: LBRY transactions, stream descriptors and blobs
%%% as messages, as `ans104@1.0' gives ANS-104 items.
%%%
%%% `from' turns the LBRY bytes of a unit into its message, with the one
%%% commitment that the bytes derive; the request's `type' names the kind of
%%% unit: `transaction', `stream-descriptor' or `blob'. `to' gives the bytes
%%% back. `commit' gives a message the commitment of its bytes, and `verify'
%%% derives the message again from its bytes and requires it to be the one
%%% given. The message shapes are in `lib_lbry_commitment' and
%%% `docs/lbry-units.md'.
%%%
%%% A commitment has no committer. Its fields are what the bytes give:
%%% <ul>
%%%   <li>`commitment-device': `lbry@1.0'.</li>
%%%   <li>`type': the kind of unit.</li>
%%%   <li>`signature': the native ID bytes, base64url: the display-order txid,
%%%       or the SHA-384 of a descriptor or blob. HTTP signatures derive the
%%%       commitment's key, the unit's ID, from it.</li>
%%%   <li>`committed': every key of the unit.</li>
%%% </ul>
-module(dev_lbry).
-implements(<<"lbry@1.0">>).
-device_libraries([
    lib_lbry_attestation, lib_lbry_claim_proto, lib_lbry_commitment,
    lib_lbry_stream_descriptor, lib_lbry_tx
]).
-export([from/3, to/3, commit/3, verify/3, to_hint/3, content_type/1]).
-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").
-endif.

-define(TYPES, [<<"transaction">>, <<"stream-descriptor">>, <<"blob">>]).

%% @doc Return the content type for the device.
content_type(_) ->
    {ok, <<"application/vnd.lbry">>}.

%% @doc A unit is encoded with its nested messages, a transaction's outputs
%% and their values, in place.
to_hint(_Msg, Req, _Opts) ->
    {ok, Req#{ <<"bundle">> => true }}.

%% @doc The TABM of the unit that LBRY bytes are, with its commitment.
from(Bytes, Req, Opts) when is_binary(Bytes) ->
    maybe
        {ok, Msg} ?=
            lib_lbry_commitment:message(
                hb_maps:get(<<"type">>, Req, undefined, Opts),
                Bytes
            ),
        {ok, tabm(Msg, Opts)}
    end.

%% @doc The LBRY bytes of a unit: a blob's `data', the `raw' of any other.
to(Bytes, _Req, _Opts) when is_binary(Bytes) ->
    {ok, Bytes};
to(Msg, Req, Opts) ->
    Key =
        case unit_type(Msg, Req, Opts) of
            <<"blob">> -> <<"data">>;
            _ -> <<"raw">>
        end,
    case hb_maps:get(Key, Msg, undefined, Opts) of
        Bytes when is_binary(Bytes) -> {ok, Bytes};
        _ -> {error, 'missing-lbry-bytes'}
    end.

%% @doc Add the commitment that the bytes of a unit derive to its others.
commit(Msg, Req, Opts) ->
    maybe
        Type = unit_type(Msg, Req, Opts),
        {ok, Bytes} ?= to(Msg, #{ <<"type">> => Type }, Opts),
        {ok, Unit} ?= from(Bytes, #{ <<"type">> => Type }, Opts),
        {ok,
            Msg#{
                <<"commitments">> =>
                    maps:merge(
                        hb_maps:get(<<"commitments">>, Msg, #{}, Opts),
                        maps:get(<<"commitments">>, Unit)
                    )
            }
        }
    end.

%% @doc Derive the unit again from the bytes of the message, with the type
%% that the commitment names. The commitment, which names no committer, and
%% every key of the message must be what the bytes give.
verify(Base, Req, Opts) ->
    Valid =
        maybe
            Type = hb_maps:get(<<"type">>, Req, undefined, Opts),
            {ok, Bytes} ?= to(Base, #{ <<"type">> => Type }, Opts),
            {ok, Unit} ?= lib_lbry_commitment:message(Type, Bytes),
            [Commitment] = maps:values(maps:get(<<"commitments">>, Unit)),
            Given = hb_maps:without([<<"priv">>], Req, Opts),
            true ?=
                Commitment ==
                    Given#{
                        <<"committed">> =>
                            lists:sort(
                                hb_util:message_to_ordered_list(
                                    hb_maps:get(<<"committed">>, Given, [], Opts),
                                    Opts
                                )
                            )
                    },
            tabm(maps:remove(<<"commitments">>, Unit), Opts) ==
                hb_maps:without([<<"commitments">>, <<"priv">>], Base, Opts)
        else
            _ -> false
        end,
    {ok, Valid}.

%% The kind of a unit: the type that the request names, else that of the
%% message's own `lbry@1.0' commitment.
unit_type(Msg, Req, Opts) ->
    Commitments = hb_maps:get(<<"commitments">>, Msg, #{}, Opts),
    Named =
        [hb_maps:get(<<"type">>, Req, undefined, Opts)] ++
            [
                hb_maps:get(<<"type">>, Commitment, undefined, Opts)
            ||
                Commitment <- hb_maps:values(Commitments, Opts),
                hb_maps:get(<<"commitment-device">>, Commitment, undefined, Opts)
                    == <<"lbry@1.0">>
            ],
    case [Type || Type <- Named, lists:member(Type, ?TYPES)] of
        [Type | _] -> Type;
        [] -> undefined
    end.

%% The TABM of a unit, with its nested messages in place.
tabm(Msg, Opts) ->
    hb_message:convert(
        Msg,
        tabm,
        #{ <<"device">> => <<"structured@1.0">>, <<"bundle">> => true },
        Opts
    ).

%%% Tests

-ifdef(TEST).

%% A transaction with a signed stream, a real stream descriptor and a blob.
units() ->
    [
        {<<"transaction">>, binary:decode_hex(lib_lbry_tx:task0_tx_hex())},
        {<<"stream-descriptor">>, lib_lbry_stream_descriptor:old_sort_descriptor()},
        {<<"blob">>, <<"encrypted blob bytes">>}
    ].

verifies(Msg, Opts) ->
    hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, Opts).

%% Each unit converts from its bytes to its message, which verifies, and
%% back to its bytes.
codec_round_trip_test() ->
    lists:foreach(
        fun({Type, Bytes}) ->
            {ok, Expected} = lib_lbry_commitment:message(Type, Bytes),
            Msg =
                hb_message:convert(
                    Bytes,
                    <<"structured@1.0">>,
                    #{ <<"device">> => <<"lbry@1.0">>, <<"type">> => Type },
                    #{}
                ),
            ?assertEqual(Expected, Msg),
            ?assert(verifies(Msg, #{})),
            ?assertEqual(Bytes, hb_message:convert(Msg, <<"lbry@1.0">>, #{}))
        end,
        units()
    ).

%% Committing to a unit's keys with `lbry@1.0' gives the commitment that
%% `from' gives.
codec_commit_test() ->
    Opts = #{ <<"priv-wallet">> => ar_wallet:new() },
    lists:foreach(
        fun({Type, Bytes}) ->
            {ok, Expected} = lib_lbry_commitment:message(Type, Bytes),
            ?assertEqual(
                Expected,
                hb_message:commit(
                    maps:remove(<<"commitments">>, Expected),
                    Opts,
                    #{ <<"commitment-device">> => <<"lbry@1.0">>, <<"type">> => Type }
                )
            )
        end,
        units()
    ).

%% Changing the bytes, or any key that they give, fails verification.
tampered_units_fail_test() ->
    lists:foreach(
        fun({Type, Bytes}) ->
            {ok, Msg} = lib_lbry_commitment:message(Type, Bytes),
            BytesKey = case Type of <<"blob">> -> <<"data">>; _ -> <<"raw">> end,
            <<First, Rest/binary>> = Bytes,
            Tampered = [
                Msg#{ BytesKey => <<(First bxor 1), Rest/binary>> }
            |
                [
                    Msg#{ Key => <<"forged">> }
                ||
                    Key <- maps:keys(Msg), Key =/= <<"commitments">>
                ]
            ],
            lists:foreach(fun(T) -> ?assertNot(verifies(T, #{})) end, Tampered)
        end,
        units()
    ),
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Tx} = lib_lbry_commitment:transaction_message(Raw),
    #{ <<"0">> := Output } = Outputs = maps:get(<<"outputs">>, Tx),
    Value = maps:get(<<"value">>, Output),
    lists:foreach(
        fun(T) -> ?assertNot(verifies(Tx#{ <<"outputs">> => T }, #{})) end,
        [
            Outputs#{ <<"0">> => Output#{ <<"claim-name">> => <<"forged">> } },
            Outputs#{ <<"0">> => Output#{ <<"claim-op">> => <<"update">> } },
            Outputs#{ <<"0">> => Output#{ <<"value">> => Value#{ <<"title">> => <<"forged">> } } },
            Outputs#{ <<"0">> => maps:remove(<<"signing-channel-id">>, Output) },
            Outputs#{ <<"0">> => Output#{ <<"public-key">> => <<"02">> } },
            Outputs#{ <<"1">> => Output },
            maps:remove(<<"0">>, Outputs)
        ]
    ),
    ?assertNot(verifies(maps:remove(<<"outputs">>, Tx), #{})).

%% A node serves each unit by its ID with its commitment, and the reply
%% verifies on the client. A changed reply does not.
units_by_id_over_http_test() ->
    Store = hb_test_utils:test_store(),
    Node =
        hb_http_server:start_node(#{
            <<"store">> => [Store],
            <<"priv-wallet">> => ar_wallet:new()
        }),
    ClientOpts = #{ <<"store">> => [hb_test_utils:test_store()] },
    lists:foreach(
        fun({Type, Bytes}) ->
            {ok, Msg} = lib_lbry_commitment:message(Type, Bytes),
            [ID] = maps:keys(maps:get(<<"commitments">>, Msg)),
            {ok, _} = hb_cache:write(Msg, #{ <<"store">> => [Store] }),
            {ok, Reply} = hb_http:get(Node, <<"/", ID/binary>>, ClientOpts),
            Loaded = hb_cache:ensure_all_loaded(Reply, ClientOpts),
            ?assert(maps:is_key(ID, maps:get(<<"commitments">>, Loaded))),
            ?assert(verifies(Loaded, ClientOpts)),
            {ok, Committed} = hb_message:with_only_committed(Loaded, ClientOpts),
            ?assertEqual(
                maps:remove(<<"commitments">>, Msg),
                maps:remove(<<"commitments">>, Committed)
            ),
            BytesKey = case Type of <<"blob">> -> <<"data">>; _ -> <<"raw">> end,
            <<First, Rest/binary>> = Bytes,
            ?assertNot(
                verifies(
                    Loaded#{ BytesKey => <<(First bxor 1), Rest/binary>> },
                    ClientOpts
                )
            )
        end,
        units()
    ).

%% A commitment verifies only with the type, signature and committed keys
%% that its bytes give.
commitment_fields_are_derived_test() ->
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Msg} = lib_lbry_commitment:transaction_message(Raw),
    [{ID, Commitment}] = maps:to_list(maps:get(<<"commitments">>, Msg)),
    lists:foreach(
        fun(Forged) ->
            ?assertNot(
                hb_message:verify(
                    Msg#{ <<"commitments">> => #{ ID => Forged } },
                    #{ <<"ids">> => <<"all">> },
                    #{}
                )
            )
        end,
        [
            Commitment#{ <<"type">> => <<"blob">> },
            Commitment#{ <<"type">> => <<"stream-descriptor">> },
            Commitment#{ <<"type">> => <<"mystery">> },
            maps:remove(<<"type">>, Commitment),
            Commitment#{ <<"signature">> => hb_util:encode(<<0:256>>) },
            Commitment#{ <<"committed">> => [<<"raw">>] },
            Commitment#{ <<"committer">> => hb_util:human_id(<<1:256>>) },
            Commitment#{ <<"keyid">> => <<"publickey:forged">> }
        ]
    ).

-endif.
