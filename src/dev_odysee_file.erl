%%% @doc Public view totals combine the frozen legacy snapshot with qualified
%%% engagement from analytics@1.0. Native IDs are case sensitive.
-module(dev_odysee_file).
-implements(<<"odysee-file@1.0">>).
-device_libraries([lib_odysee_util]).

-export([info/1, 'view-count'/3, view_count/3]).

info(_Opts) ->
    #{ exports => [<<"view-count">>, <<"view_count">>] }.

'view-count'(Base, Req, Opts) ->
    view_count(Base, Req, Opts).

view_count(_Base, Req, Opts) ->
    case request_ids(Req, Opts) of
        [] ->
            error_response(400, <<"At least one claim ID is required.">>);
        IDs ->
            Default = hb_opts:get(<<"odysee-analytics-key">>, <<"odysee">>, Opts),
            Key = case string:trim(hb_maps:get(<<"key">>, Req, Default, Opts)) of
                <<>> -> Default;
                Value -> Value
            end,
            Query = (maps:with([<<"origin">>], Req))#{
                <<"key">> => Key, <<"subject-ids">> => IDs
            },
            {ok, Analytics} = hb_device_load:reference(<<"analytics@1.0">>, Opts),
            case Analytics:counts(#{}, Query, Opts) of
                {ok, #{ <<"status">> := 200, <<"body">> := Body }} ->
                    #{ <<"counts">> := Counts } = hb_json:decode(Body),
                    totals(Counts, [], Opts);
                Other -> Other
            end
    end.

totals([], Acc, _Opts) ->
    Counts = lists:reverse(Acc),
    json_response(#{
        <<"counts">> => Counts,
        <<"view_counts">> => [maps:get(<<"total">>, Count) || Count <- Counts]
    });
totals([Count | Rest], Acc, Opts) ->
    #{ <<"subject-id">> := ID, <<"qualified">> := Qualified } = Count,
    case historical_count(ID, Opts) of
        {ok, Old} ->
            Total = Count#{ <<"baseline">> => Old, <<"total">> => Old + Qualified },
            totals(Rest, [Total | Acc], Opts);
        _ ->
            error_response(502, <<"Historical view count unavailable.">>)
    end.

historical_count(ID, Opts) ->
    case lib_odysee_util:valid_hex(ID, 20) of
        false -> {ok, 0};
        true ->
            case hb_store:read(<<"~odysee-file@1.0/views/", ID/binary>>, Opts) of
                {ok, Value} when is_binary(Value) ->
                    case string:to_integer(Value) of
                        {N, <<>>} when N >= 0 -> {ok, N};
                        _ -> {error, invalid_count}
                    end;
                {error, not_found} -> {ok, 0};
                Error -> Error
            end
    end.

request_ids(Req, Opts) ->
    Value = hb_ao:get_first(
        [
            {Req, <<"claim-ids">>},
            {Req, <<"claim_ids">>},
            {Req, <<"claim-id">>},
            {Req, <<"claim_id">>},
            {Req, <<"subject-ids">>}
        ],
        [],
        Opts
    ),
    IDs = case Value of
        List when is_list(List) -> List;
        Bin when is_binary(Bin) -> binary:split(Bin, <<",">>, [global]);
        _ -> []
    end,
    lists:sublist(lists:uniq([normalize_id(ID) || V <- IDs, (ID = to_binary(V)) =/= <<>>]), 100).

normalize_id(ID) ->
    case lib_odysee_util:valid_hex(ID, 20) of
        true -> hb_util:to_lower(ID);
        false -> ID
    end.

to_binary(Value) when is_binary(Value) -> string:trim(Value);
to_binary(Value) when is_list(Value) -> string:trim(unicode:characters_to_binary(Value));
to_binary(_) -> <<>>.

json_response(Body) ->
    {ok, #{
        <<"status">> => 200,
        <<"content-type">> => <<"application/json">>,
        <<"cache-control">> => <<"no-store">>,
        <<"body">> => hb_json:encode(Body)
    }}.

error_response(Status, Reason) ->
    {ok, #{
        <<"status">> => Status,
        <<"content-type">> => <<"application/json">>,
        <<"cache-control">> => <<"no-store">>,
        <<"body">> => hb_json:encode(#{ <<"error">> => Reason })
    }}.

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

request_ids_preserves_order_and_native_case_test() ->
    Claim = <<"0f462458e87ffccad6a93fa102eeaec1d51ab391">>,
    Native = <<"buyMM5krk81CNpKSWExfsKfe-ZuFuNwmwApjVIQtR_M">>,
    Req = #{ <<"claim-ids">> => [Native, string:uppercase(Claim), Claim, <<>>, Native] },
    ?assertEqual([Native, Claim], request_ids(Req, #{})).

view_count_test() ->
    Store = hb_test_utils:test_store(hb_store_lmdb),
    Opts = #{
        <<"store">> => Store,
        <<"analytics-sites">> => [#{ <<"key">> => <<"odysee">>, <<"owner">> => <<"owner">> }]
    },
    Claim = <<"0f462458e87ffccad6a93fa102eeaec1d51ab391">>,
    Missing = <<"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa">>,
    Native = <<"buyMM5krk81CNpKSWExfsKfe-ZuFuNwmwApjVIQtR_M">>,
    Path = <<"~odysee-file@1.0/views/", Claim/binary>>,
    ok = hb_store:write(#{
        Path => <<"42">>,
        <<"~odysee-file@1.0/views/", Native/binary>> => <<"99">>,
        <<"analytics/subjects/odysee/", Claim/binary>> =>
            hb_json:encode(#{ <<"subject-id">> => Claim, <<"qualified">> => 1, <<"baseline">> => 42 }),
        <<"analytics/subjects/odysee/", Native/binary>> =>
            hb_json:encode(#{ <<"subject-id">> => Native, <<"qualified">> => 1 })
    }, Opts),
    Req = #{ <<"claim-ids">> => [Claim, Native, Missing] },
    {ok, #{ <<"status">> := 200, <<"body">> := Body }} = view_count(#{}, Req, Opts),
    ?assertMatch(#{ <<"view_counts">> := [43, 1, 0] }, hb_json:decode(Body)),
    ok = hb_store:write(#{ Path => <<"bad">> }, Opts),
    ?assertMatch({ok, #{ <<"status">> := 502 }}, view_count(#{}, Req, Opts)).

-endif.
