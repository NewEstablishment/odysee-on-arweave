%%% @doc JSON-RPC client for the legacy Odysee SDK proxy's
%%% `transaction_show' method. Successful calls return `{ok, Result}';
%%% definitive rejections (4xx, JSON-RPC errors) return `{error, Reason}';
%%% transport faults and 5xx responses return `{failure, Reason}' so callers
%%% can distinguish "not found" from "proxy unavailable".
-module(lib_odysee_client).
-export([call/3, transaction_show/2]).

-define(DEFAULT_PROXY_NODE, <<"https://api.na-backend.odysee.com">>).
-define(PROXY_PATH, <<"/api/v1/proxy">>).
-define(DEFAULT_PROXY_TIMEOUT, 10000).

transaction_show(TxID, Opts) ->
    call(<<"transaction_show">>, #{ <<"txid">> => hb_util:to_lower(TxID) }, Opts).

call(Method, Params, Opts) ->
    Body =
        hb_json:encode(#{
            <<"jsonrpc">> => <<"2.0">>,
            <<"method">> => Method,
            <<"params">> => Params,
            <<"id">> => 1
        }),
    Path = <<?PROXY_PATH/binary, "?m=", Method/binary>>,
    Node = hb_maps:get(<<"lbry-proxy-node">>, Opts, ?DEFAULT_PROXY_NODE, Opts),
    Timeout = hb_maps:get(
        <<"lbry-proxy-timeout">>,
        Opts,
        ?DEFAULT_PROXY_TIMEOUT,
        Opts
    ),
    HTTPOpts =
        Opts#{
            <<"http-client">> =>
                hb_maps:get(<<"http-client">>, Opts, hackney, Opts),
            <<"http-client-connect-timeout">> => min(Timeout, 5000),
            <<"http-client-hackney-recv-timeout">> => Timeout,
            <<"http-retry">> =>
                hb_maps:get(<<"lbry-proxy-retries">>, Opts, 0, Opts)
        },
    Request = #{
        peer => Node,
        path => Path,
        method => <<"POST">>,
        headers => #{ <<"content-type">> => <<"application/json-rpc">> },
        body => Body
    },
    case request_with_timeout(Request, HTTPOpts, Timeout) of
        {ok, 200, _Headers, RespBody} ->
            decode_proxy_response(RespBody);
        {ok, Status, _Headers, RespBody} when Status < 500 ->
            {error, {http_status, Status, RespBody}};
        {ok, Status, _Headers, RespBody} ->
            {failure, {http_status, Status, RespBody}};
        {error, Reason} ->
            {failure, Reason}
    end.

request_with_timeout(Request, Opts, Timeout) ->
    Caller = self(),
    Ref = make_ref(),
    {Pid, Monitor} = spawn_monitor(fun() ->
        Caller ! {Ref, hb_http_client:request(Request, Opts)}
    end),
    receive
        {Ref, Result} ->
            erlang:demonitor(Monitor, [flush]),
            Result;
        {'DOWN', Monitor, process, Pid, Reason} ->
            {error, {http_client_exit, Reason}}
    after Timeout ->
        exit(Pid, kill),
        receive
            {'DOWN', Monitor, process, Pid, _Reason} -> ok
        end,
        {error, timeout}
    end.

decode_proxy_response(RespBody) ->
    try hb_json:decode(RespBody) of
        #{ <<"result">> := Result } -> {ok, Result};
        #{ <<"error">> := Error } -> {error, Error};
        Other -> {error, {invalid_proxy_response, Other}}
    catch
        _:_ ->
            {error, invalid_proxy_json}
    end.

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

proxy_timeout_is_enforced_test() ->
    SlowResponse = fun(_Req) ->
        timer:sleep(250),
        {200, <<"{}">>}
    end,
    {ok, Server, Handle} = hb_mock_server:start([
        {"/api/v1/proxy", proxy, SlowResponse}
    ]),
    try
        Started = erlang:monotonic_time(millisecond),
        Result = call(
            <<"transaction_show">>,
            #{},
            #{
                <<"lbry-proxy-node">> => Server,
                <<"lbry-proxy-timeout">> => 50,
                <<"http-client">> => httpc
            }
        ),
        Elapsed = erlang:monotonic_time(millisecond) - Started,
        ?assertMatch({failure, _}, Result),
        ?assert(Elapsed < 200)
    after
        hb_mock_server:stop(Handle)
    end.

-endif.
