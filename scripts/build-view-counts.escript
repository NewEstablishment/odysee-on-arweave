#!/usr/bin/env escript
%%! -pa _build/default/lib/elmdb/ebin
%%% Build a fresh hb_store_lmdb main database from claim_id,count rows.
-mode(compile).

main([Input, Output]) ->
    {ok, File} = file:open(Input, [read, raw, binary, read_ahead]),
    Stage = Output ++ ".building",
    false = filelib:is_file(Output),
    ok = file:make_dir(Stage),
    try
        {ok, Env} = elmdb:env_open(Stage, [{map_size, 16 bsl 30}, {batch_size, 5000}]),
        Count =
            try
                {ok, DB} = elmdb:db_open(Env, [create]),
                % Sort in bounded runs so successive commits touch nearby pages.
                {ok, Row} = re:compile(<<"^([a-fA-F0-9]{40}),([0-9]+)\\r?\\n?$">>),
                {ok, N} = file_sorter:sort(
                    input(File, Row, 1),
                    output(DB, undefined, 0),
                    [{format, binary}, {tmpdir, Stage}, {size, 8388608}]
                ),
                case N of 0 -> error(empty_export); _ -> ok end,
                ok = elmdb:flush(DB),
                ok = elmdb:env_sync(Env),
                ok = elmdb:db_close(DB),
                N
            after
                elmdb:env_close(Env)
            end,
        ok = file:rename(Stage, Output),
        io:format("~B counts in ~s/data.mdb~n", [Count, Output])
    catch
        Class:Reason:Stack ->
            file:del_dir_r(Stage),
            erlang:raise(Class, Reason, Stack)
    after
        file:close(File)
    end;
main(_) ->
    io:format(standard_error, "Usage: scripts/build-view-counts.escript INPUT.csv NEW_DIRECTORY~n", []),
    halt(1).

input(File, Row, N) ->
    fun
        (close) -> ok;
        (read) ->
            case file:read_line(File) of
                eof -> end_of_input;
                {error, Reason} -> error(Reason);
                {ok, Line} ->
                    case re:run(Line, Row, [{capture, all_but_first, binary}]) of
                        {match, [ID, Count]} ->
                            Key = string:lowercase(ID),
                            Value = integer_to_binary(binary_to_integer(Count)),
                            {[<<Key/binary, Value/binary>>], input(File, Row, N + 1)};
                        nomatch -> error({invalid_row, N})
                    end
            end
    end.

output(DB, Previous, N) ->
    fun
        (close) -> {ok, N};
        (Rows) ->
            Last = lists:foldl(
                fun(<<ID:40/binary, Count/binary>>, Prev) ->
                    case ID of
                        Prev -> error({duplicate_claim, ID});
                        _ ->
                            ok = elmdb:put(DB, <<"~odysee-file@1.0/views/", ID/binary>>, Count),
                            ID
                    end
                end,
                Previous,
                Rows
            ),
            output(DB, Last, N + length(Rows))
    end.
