#!/usr/bin/env escript
%%! -noshell
%%% Check that every packaged device is self-contained.
%%%
%%% `rebar3 device package' copies a device's root, its `dev_<name>_*' helpers
%%% and the `lib_*' modules it declares into one archive, under generated
%%% names. A call that still names a module of this repository by its source
%%% name therefore leaves the archive: it works on a node started from this
%%% checkout and is `undef' on a node that loaded the device from Arweave.
%%%
%%% Usage: rebar3 device package && scripts/check-device-packages.escript

main(Args) ->
    Dir =
        case Args of
            [D] -> D;
            [] -> "_build/device-packages"
        end,
    Project =
        sets:from_list(
            [
                list_to_atom(filename:basename(F, ".erl"))
             ||
                F <- filelib:wildcard("src/**/*.erl")
            ]
        ),
    Archives = lists:sort(filelib:wildcard(filename:join(Dir, "*.beam-archive.zip"))),
    Escapes = lists:flatmap(fun(A) -> escapes(A, Project) end, Archives),
    lists:foreach(
        fun({Archive, From, To}) ->
            io:format("~s: ~s calls ~s~n", [Archive, From, To])
        end,
        Escapes
    ),
    case {Archives, Escapes} of
        {[], _} ->
            io:format("no archives in ~s; run `rebar3 device package' first~n", [Dir]),
            halt(2);
        {_, []} ->
            io:format("~b archives, each self-contained~n", [length(Archives)]);
        _ ->
            io:format(
                "~b calls leave their archive (~b archives checked)~n",
                [length(Escapes), length(Archives)]
            ),
            halt(1)
    end.

%% Return `{Archive, CallingModule, ProjectModule}' for each escaping call.
escapes(Archive, Project) ->
    {ok, Files} = zip:unzip(Archive, [memory]),
    Name = short_name(Archive),
    lists:usort(
        [
            {Name, short_module(Mod), Callee}
         ||
            {Path, Bin} <- Files,
            filename:extension(Path) =:= ".beam",
            {Mod, Callee} <- imports(Bin),
            sets:is_element(Callee, Project)
        ]
    ).

imports(Bin) ->
    {ok, {Mod, [{imports, Imports}]}} = beam_lib:chunks(Bin, [imports]),
    lists:usort([{Mod, Callee} || {Callee, _Fun, _Arity} <- Imports]).

%% `_hb_device_search_1_0_<hash>.beam-archive.zip' -> `search_1_0'.
short_name(Archive) ->
    Base = filename:basename(Archive, ".beam-archive.zip"),
    string:join(lists:droplast(string:split(Base -- "_hb_device_", "_", all)), "_").

%% `_hb_device_search_1_0_<hash>__engine' -> `engine'; the root -> `(root)'.
short_module(Mod) ->
    case string:split(atom_to_list(Mod), "__", trailing) of
        [_Root, Tail] -> Tail;
        [_Root] -> "(root)"
    end.
