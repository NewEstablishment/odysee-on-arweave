%%% @doc Read a frozen page over HTTP, append a signed live document via
%%% the ordinary cache, then follow the merged page's cursor over HTTP.
-module(search_http).
-export([run/0]).

run() ->
    search_bench:start(),
    Config = search_bench:stores(os:getenv("IMAGE", "real1")),
    [Frozen] = maps:get(<<"search-index-segments">>, Config),
    Local = #{ <<"store-module">> => hb_store_volatile, <<"name">> => <<"http-cache">> },
    Tail = Local#{ <<"name">> := <<"http-tail">> },
    Hook = #{ <<"device">> => <<"search-index@1.0">>, <<"path">> => <<"index">> },
    Opts = Config#{
        <<"port">> => 0,
        <<"priv-wallet">> => ar_wallet:new(),
        <<"store">> => [Local],
        <<"match-index">> => false,
        <<"on">> => #{ <<"cache-write">> => [Hook] },
        <<"search-index-store">> => Tail
    },
    ok = hb_store:start([Local, Tail, Frozen]),
    Node = hb_http_server:start_node(Opts),
    Path = <<"/~search-index@1.0/query?q=music&sort=newest&limit=3">>,
    {[A, B, C], _} = page(Node, Path),
    Msg = #{
        <<"title">> => <<"music">>, <<"timestamp">> => 1 bsl 45,
        <<"schema">> => <<"odysee-upload@1.0">>, <<"type">> => <<"video">>,
        <<"name">> => <<"test">>, <<"data-id">> => hb_util:encode(crypto:strong_rand_bytes(32))
    },
    Signed = hb_message:commit(Msg, Opts),
    ID = hb_message:id(Signed, signed, Opts),
    {ok, _} = hb_cache:write(Signed, Opts),
    {[ID, A, B], Cursor} = page(Node, Path),
    {[C | _], _} = page(Node, <<Path/binary, "&cursor=", Cursor/binary>>),
    io:format("mixed|~s|~s|~s|~s|~s~n", [Node, ID, A, B, C]),
    ok = hb_store:stop([Local, Tail, Frozen]).

page(Node, Path) ->
    {ok, Res} = hb_http:get(Node, Path, #{}),
    IDs = hb_util:message_to_ordered_list(hb_maps:get(<<"ids">>, Res)),
    {IDs, hb_maps:get(<<"cursor">>, Res)}.
