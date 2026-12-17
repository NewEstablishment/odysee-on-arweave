%%% @doc The full legacy export, sorted on disk for one offline build.
%%% `bucket' reads the gzip export pages into buckets of build order,
%%% `sort' writes every row in build order as one compressed block per
%%% build window, and `source' reads the windows back for search_build.
%%% Each pass checks the row count and an order-free sum of the IDs.
%%% The files hold actual source data. Keep them out of git.
-module(search_full).
-export([bucket/0, sort/0, source/0]).

-define(WINDOW, 16384).
-define(SPAN, 2592000).
-define(BLOCK, 512).

%% @doc Route each row to the bucket of its 30-day span. Rows without a
%% release time share the last span, so they split by the ID's first byte.
%% Both keys follow {T, ID} order, so sorting each bucket sorts all rows.
bucket() ->
    ok = file:make_dir(search_corpus:path("buckets")),
    Pages = filelib:wildcard(search_corpus:path("export/pages/odysee_claims-*.json.gz")),
    Workers = list_to_integer(os:getenv("WORKERS", "6")),
    Parent = self(),
    Pids = [
        spawn_link(fun() -> Parent ! {self(), bucket(W, Part)} end)
    ||
        {W, Part} <- lists:enumerate(deal(Pages, Workers))
    ],
    Total = lists:foldl(
        fun(Pid, Acc) -> receive {Pid, Sum} -> add(Sum, Acc) end end,
        {0, 0}, Pids
    ),
    ok = file:write_file(search_corpus:path("buckets/total"), term_to_binary(Total)),
    io:format("bucketed ~p from ~p pages ~s", [element(1, Total), length(Pages), os:cmd("uptime")]).

deal(Items, N) ->
    [[X || {I, X} <- lists:enumerate(0, Items), I rem N =:= W] || W <- lists:seq(0, N - 1)].

bucket(W, Pages) ->
    {Buffers, Sum} = lists:foldl(
        fun(F, Acc) -> lists:foldl(fun(Row, A) -> route(W, Row, A) end, Acc, search_legacy:page(F)) end,
        {#{}, {0, 0}}, Pages
    ),
    maps:foreach(fun(K, Rows) -> flush(W, K, Rows) end, Buffers),
    Sum.

route(W, {T, ID, Msg}, {Buffers, Sum}) ->
    K = key(T, ID),
    Rows = [{T, ID, term_to_binary(Msg)} | maps:get(K, Buffers, [])],
    case length(Rows) >= ?BLOCK of
        true ->
            flush(W, K, Rows),
            {maps:remove(K, Buffers), add(sum(ID), Sum)};
        false -> {Buffers#{K => Rows}, add(sum(ID), Sum)}
    end.

key(0, <<First, _/binary>>) -> {0, First};
key(T, _) -> {T div ?SPAN, 0}.

flush(W, {Span, Sub}, Rows) ->
    Name = lists:flatten(io_lib:format("buckets/~p.~p-~p", [-Span, Sub, W])),
    Blob = term_to_binary(Rows, [compressed]),
    ok = file:write_file(search_corpus:path(Name), [<<(byte_size(Blob)):32>>, Blob], [append, raw]).

sum(ID) -> {1, binary:decode_unsigned(crypto:hash(sha256, ID))}.

add({C1, S1}, {C2, S2}) -> {C1 + C2, (S1 + S2) rem (1 bsl 256)}.

%% @doc Write the buckets in key order as windows of the build. A bucket
%% is removed once its rows are written. Refuse any row that does not
%% strictly follow the previous one, which also refuses a repeated ID.
sort() ->
    ok = file:make_dir(search_corpus:path("sorted")),
    Groups = maps:groups_from_list(
        fun(F) ->
            {match, [Span, Sub]} = re:run(filename:basename(F), <<"^([0-9]+)\\.([0-9]+)-">>,
                [{capture, all_but_first, list}]),
            {-list_to_integer(Span), list_to_integer(Sub)}
        end,
        filelib:wildcard(search_corpus:path("buckets/*.*-*"))
    ),
    {ok, Out} = file:open(search_corpus:path("sorted/blocks"), [write, raw, binary]),
    {Carry, Offsets, Sum, _} = lists:foldl(
        fun({_, Files}, Acc) -> sorted(Files, Out, Acc) end,
        {[], [0], {0, 0}, none}, lists:sort(maps:to_list(Groups))
    ),
    {Final, Total} = case Carry of
        [] -> {Offsets, Sum};
        _ -> write(Carry, Out, Offsets, Sum)
    end,
    ok = file:close(Out),
    {ok, Expected} = file:read_file(search_corpus:path("buckets/total")),
    Total = binary_to_term(Expected),
    ok = file:write_file(search_corpus:path("sorted/index"),
        << <<O:64>> || O <- lists:reverse(Final) >>),
    ok = file:write_file(search_corpus:path("sorted/total"), term_to_binary(Total)),
    io:format("sorted ~p in ~p windows ~s", [element(1, Total), length(Final) - 1, os:cmd("uptime")]).

sorted(Files, Out, {Carry, Offsets, Sum, Previous}) ->
    Rows = lists:sort(lists:append([blocks(F) || F <- Files])),
    Last = check(Rows, Previous),
    {Rest, Offsets2, Sum2} = windows(Carry ++ Rows, Out, Offsets, Sum),
    lists:foreach(fun(F) -> ok = file:delete(F) end, Files),
    {Rest, Offsets2, Sum2, Last}.

blocks(F) ->
    {ok, B} = file:read_file(F),
    lists:append([binary_to_term(Blob) || <<Size:32, Blob:Size/binary>> <= B]).

check([], Previous) -> Previous;
check([{T, ID, _} | Rest], none) -> check(Rest, {T, ID});
check([{T, ID, _} | Rest], Previous) when {T, ID} > Previous -> check(Rest, {T, ID}).

windows(Rows, Out, Offsets, Sum) ->
    case length(Rows) >= ?WINDOW of
        true ->
            {Window, Rest} = lists:split(?WINDOW, Rows),
            {Offsets2, Sum2} = write(Window, Out, Offsets, Sum),
            windows(Rest, Out, Offsets2, Sum2);
        false -> {Rows, Offsets, Sum}
    end.

write(Window, Out, [At | _] = Offsets, Sum) ->
    Blob = term_to_binary(Window, [compressed]),
    ok = file:write(Out, Blob),
    {[At + byte_size(Blob) | Offsets],
        lists:foldl(fun({_, ID, _}, S) -> add(sum(ID), S) end, Sum, Window)}.

%% @doc Exactly the rows asked for, analyzed into distinct term pairs. The
%% build asks for whole windows. A sequential reader keeps its last window.
source() ->
    {ok, B} = file:read_file(search_corpus:path("sorted/total")),
    {N, _} = binary_to_term(B),
    {ok, I} = file:read_file(search_corpus:path("sorted/index")),
    Offsets = list_to_tuple([O || <<O:64>> <= I]),
    Policy = search_legacy:options(),
    {N, fun(Offset, Count) ->
        Rows = rows(Offset, Count, Offsets),
        Count = length(Rows),
        [
            begin
                {Terms, Details} = dev_search_index_text:project(binary_to_term(Msg), Policy),
                {T, ID, maps:to_list(Terms), Details}
            end
        ||
            {T, ID, Msg} <- Rows
        ]
    end}.

rows(_, 0, _) -> [];
rows(Offset, Count, Offsets) ->
    Window = lists:nthtail(Offset rem ?WINDOW, window(Offset div ?WINDOW, Offsets)),
    Take = min(Count, length(Window)),
    lists:sublist(Window, Take) ++ rows(Offset + Take, Count - Take, Offsets).

window(W, Offsets) ->
    case get(search_full_window) of
        {W, Rows} -> Rows;
        _ ->
            At = element(W + 1, Offsets),
            {ok, Fd} = file:open(search_corpus:path("sorted/blocks"), [read, raw, binary]),
            {ok, Blob} = file:pread(Fd, At, element(W + 2, Offsets) - At),
            ok = file:close(Fd),
            Rows = binary_to_term(Blob),
            put(search_full_window, {W, Rows}),
            Rows
    end.
