%%% @doc Local read-only rehearsal of an unpublished LMDB image. Supply
%%% only the offset lookup over loopback. Fill the stock chunk store
%%% from the exact closed file, with offset zero as its first byte.
-module(search_arlmdb).
-export([run/0]).

run() ->
    search_bench:start(),
    Name = os:getenv("IMAGE", "real1"),
    {ok, Image} = file:read_file(search_corpus:path(Name ++ "/data.mdb")),
    Size = byte_size(Image),
    Root = hb_util:encode(crypto:hash(sha256, Image)),
    Chunks = #{ <<"store-module">> => hb_store_volatile, <<"name">> => <<"local-chunks">> },
    Opts = #{ <<"arweave-chunk-store">> => [Chunks] },
    ok = hb_store:start(Chunks),
    chunks(Image, 0, Opts),
    {ok, Listener} = gen_tcp:listen(
        19409, [binary, {active, false}, {ip, {127, 0, 0, 1}}, {reuseaddr, true}]
    ),
    Pid = spawn_link(fun() -> offset(Listener, Root, Size) end),
    Route = #{
        <<"template">> => <<"^/arweave/tx/">>,
        <<"node">> => #{ <<"prefix">> => <<"http://127.0.0.1:19409">> }
    },
    Remote = Opts#{
        <<"store-module">> => hb_store_arlmdb,
        <<"name">> => <<"local-image">>,
        <<"routes">> => [Route],
        <<"root">> => Root
    },
    try
        ok = hb_store:start(Remote),
        Empty = #{<<"store-module">> => hb_store_volatile, <<"name">> => <<"empty-tail">>},
        Local = (search_bench:stores(Name))#{<<"search-index-store">> => Empty},
        Across = Local#{<<"search-index-segments">> := [Remote]},
        ok = hb_store:start([Empty | maps:get(<<"search-index-segments">>, Local)]),
        lists:foreach(
            fun({Label, Q}) ->
                {ok, Expected} = search_bench:query(Q, Local),
                {ok, Actual} = search_bench:query(Q, Across),
                true = maps:with([<<"ids">>, <<"scores">>, <<"cursor">>], Expected)
                    =:= maps:with([<<"ids">>, <<"scores">>, <<"cursor">>], Actual),
                io:format("arlmdb|~p|~p|~p~n", [Size, Label, length(maps:get(<<"ids">>, Actual))])
            end,
            search_bench:cases() ++ [
                {phrase, #{<<"q">> => <<"music video">>, <<"mode">> => <<"phrase">>}},
                {broad, #{<<"q">> => <<"th">>, <<"mode">> => <<"prefix">>}},
                {prefix, #{<<"q">> => <<"photosynthesi">>, <<"mode">> => <<"prefix">>}}
            ]
        ),
        ok = hb_store:stop([Empty | maps:get(<<"search-index-segments">>, Local)])
    after
        unlink(Pid),
        gen_tcp:close(Listener),
        hb_store:stop([Remote, Chunks])
    end.

chunks(<<>>, _, _) -> ok;
chunks(Bin, Offset, Opts) ->
    N = min(262144, byte_size(Bin)),
    <<Chunk:N/binary, Tail/binary>> = Bin,
    ok = hb_store_arweave_chunk:write(Offset + N, Chunk, Opts),
    chunks(Tail, Offset + N, Opts).

%% @doc ARLMDB requires the one-indexed end offset and data length.
offset(Listener, Root, Size) ->
    {ok, Socket} = gen_tcp:accept(Listener, 30000),
    {ok, Request} = gen_tcp:recv(Socket, 0, 30000),
    Expected = <<"GET /arweave/tx/", Root/binary, "/offset ">>,
    {0, _} = binary:match(Request, Expected),
    Body = json:encode(#{ <<"offset">> => Size, <<"size">> => Size }),
    ok = gen_tcp:send(Socket, [
        "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/json\r\n",
        "Content-Length: ", integer_to_list(iolist_size(Body)), "\r\n\r\n", Body
    ]),
    gen_tcp:close(Socket).
