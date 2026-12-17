#!/usr/bin/env escript
%%! -pa _build/default/lib/elmdb/ebin
%%% Build the claim table, a fresh hb_store_lmdb database, from the claim
%%% export (gzip NDJSON rows of claim_id and outpoint "txid:nout", the
%%% claim's current output). For each claim it writes one entry:
%%%
%%%   ~lbry@1.0/claims/<claim-id> -> ao:<TxID>
%%%
%%% where <TxID> is the ID of the transaction that holds the claim's current
%%% output: the base64url of its display-order txid bytes. A node that lists
%%% the table read-only among its stores reads the transaction of a claim at
%%% `~lbry@1.0/claims/<claim-id>'. Run from the repository root.
-mode(compile).

main([Output | Inputs]) when Inputs =/= [] ->
    Stage = Output ++ ".building",
    false = filelib:is_file(Output),
    ok = file:make_dir(Stage),
    try
        {ok, Env} =
            elmdb:env_open(Stage, [{map_size, 64 bsl 30}, {batch_size, 5000}]),
        {Count, Duplicates} =
            try
                {ok, DB} = elmdb:db_open(Env, [create]),
                {ok, Totals} = file_sorter:sort(
                    input(Inputs, []),
                    output(DB, undefined, {0, 0}),
                    [{format, binary}, {tmpdir, Stage}, {size, 67108864}]
                ),
                ok = elmdb:flush(DB),
                ok = elmdb:env_sync(Env),
                ok = elmdb:db_close(DB),
                Totals
            after
                elmdb:env_close(Env)
            end,
        case Count of 0 -> error(empty_export); _ -> ok end,
        ok = file:rename(Stage, Output),
        io:format(
            "~B claims, ~B duplicate claim IDs skipped, in ~s/data.mdb~n",
            [Count, Duplicates, Output]
        )
    catch
        Class:Reason:Stack ->
            file:del_dir_r(Stage),
            erlang:raise(Class, Reason, Stack)
    end;
main(_) ->
    io:format(
        standard_error,
        "Usage: build-claim-table.escript NEW_DIRECTORY RANGE.ndjson.gz...~n",
        []
    ),
    halt(1).

%% Each row gives one sort entry, <<Key, 0, Value>>; keys have no zero byte,
%% so entries sort by key.
input([], []) ->
    fun(close) -> ok; (read) -> end_of_input end;
input([File | Files], []) ->
    {ok, Bin} = file:read_file(File),
    input(Files, binary:split(zlib:gunzip(Bin), <<"\n">>, [global, trim_all]));
input(Files, Lines) ->
    fun
        (close) -> ok;
        (read) ->
            {Batch, Rest} = lists:split(min(10000, length(Lines)), Lines),
            {lists:map(fun entry/1, Batch), input(Files, Rest)}
    end.

entry(Line) ->
    #{ <<"claim_id">> := ClaimID, <<"outpoint">> := Outpoint } = json:decode(Line),
    <<ClaimHex:40/binary>> = string:lowercase(ClaimID),
    [TxIDHex, _Nout] = binary:split(Outpoint, <<":">>),
    <<TxID:32/binary>> = binary:decode_hex(TxIDHex),
    ID = base64:encode(TxID, #{ mode => urlsafe, padding => false }),
    <<"~lbry@1.0/claims/", ClaimHex/binary, 0, "ao:", ID/binary>>.

output(DB, Previous, Totals) ->
    fun
        (close) -> {ok, Totals};
        (Rows) ->
            {Last, NewTotals} = lists:foldl(
                fun(Row, {Prev, {Count, Dups}}) ->
                    [Key, Value] = binary:split(Row, <<0>>),
                    case Key of
                        Prev -> {Prev, {Count, Dups + 1}};
                        _ ->
                            ok = elmdb:put(DB, Key, Value),
                            {Key, {Count + 1, Dups}}
                    end
                end,
                {Previous, Totals},
                Rows
            ),
            output(DB, Last, NewTotals)
    end.
