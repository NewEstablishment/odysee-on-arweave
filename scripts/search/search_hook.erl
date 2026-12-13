%%% @doc Measure the incremental cache-write cost of a packaged search
%%% hook. Run prepare once and share the same signed items between runs.
-module(search_hook).
-export([prepare/0, run/0]).

%% @doc Generate a fresh key and sign outside the measured intervals.
%% The transaction fixture is exported when lib_lbry_tx is built for tests.
prepare() ->
    {ok, _} = application:ensure_all_started(prometheus),
    hb:init(),
    Wallet = ar_wallet:new(),
    Raw = binary:decode_hex(lib_lbry_tx:task0_tx_hex()),
    {ok, Claim} = lib_lbry_commitment:claim_output_message(Raw, 0),
    Items = [item(Wallet, I) || I <- lists:seq(1, 1088)],
    file:write_file(search_corpus:path("hook-input"), term_to_binary({Items, Claim}), [exclusive]).

item(Wallet, I) ->
    Msg = #{
        <<"schema">> => <<"odysee-upload@1.0">>, <<"type">> => <<"video">>,
        <<"name">> => <<"periwinkle">>, <<"title">> => <<"A garden in spring">>,
        <<"data-id">> => hb_util:encode(crypto:strong_rand_bytes(32)),
        <<"channel-id">> => hb_util:encode(crypto:strong_rand_bytes(32)),
        <<"media">> => <<"video">>, <<"content-type">> => <<"video/mp4">>,
        <<"nsfw">> => <<"0">>, <<"timestamp">> => integer_to_binary(1700000000 + I),
        <<"tags">> => <<"[\"garden\",\"flowers\"]">>, <<"languages">> => <<"[\"en\"]">>
    },
    hb_message:commit(Msg, #{<<"priv-wallet">> => Wallet}, <<"ans104@1.0">>).

%% @doc Run in a fresh VM with the matching Forge preload and policy.
run() ->
    {ok, _} = application:ensure_all_started(prometheus),
    hb:init(),
    {ok, Bin} = file:read_file(search_corpus:path("hook-input")),
    {Items, Claim} = binary_to_term(Bin, [safe]),
    {ok, JSON} = file:read_file(os:getenv("POLICY", "scripts/search/odysee.json")),
    Policy = json:decode(JSON),
    io:format("start ~s", [os:cmd("uptime")]),
    measure("native", Items, Policy, <<"periwinkle">>, 20),
    measure("legacy", lists:duplicate(length(Items), Claim), Policy, <<"direct">>, 1).

%% @doc Separate cache and tail per arm. Warm both arms, then alternate
%% which arm goes first for each batch of sixteen writes.
measure(Kind, Items, Policy, Word, Hits) ->
    Name = os:getenv("RUN_NAME") ++ "-" ++ Kind,
    Off = options(Name ++ "-off", Policy, #{}),
    Hook = #{<<"device">> => <<"search-index@1.0">>, <<"path">> => <<"index">>},
    On = options(Name ++ "-on", Policy, #{<<"cache-write">> => [Hook]}),
    {Warm, Timed} = lists:split(64, Items),
    write(Off, Warm),
    write(On, Warm),
    {A, B} = pairs(Timed, Off, On),
    check(Off, Word, 0),
    check(On, Word, Hits),
    io:format("~s off ~.2f on ~.2f added ~.2f us ~s", [
        Name, A / length(Timed), B / length(Timed), (B - A) / length(Timed), os:cmd("uptime")
    ]),
    [ok = hb_store:stop(S) || O <- [Off, On],
        K <- [<<"store">>, <<"search-index-store">>], S <- maps:get(K, O)].

options(Name, Policy, Hooks) ->
    Open = fun(Suffix) ->
        Store = (search_build:store(Name ++ Suffix))#{<<"capacity">> := 536870912},
        false = filelib:is_dir(maps:get(<<"name">>, Store)),
        ok = hb_store:start(Store),
        [Store]
    end,
    Policy#{<<"store">> => Open("-cache"), <<"search-index-store">> => Open("-tail"),
        <<"on">> => Hooks}.

pairs([], _, _) -> {0, 0};
pairs(Items, First, Second) ->
    {Batch, Tail} = lists:split(16, Items),
    {A, ok} = timer:tc(fun() -> write(First, Batch) end),
    {B, ok} = timer:tc(fun() -> write(Second, Batch) end),
    {Y, X} = pairs(Tail, Second, First),
    {A + X, B + Y}.

write(Opts, Items) ->
    lists:foreach(fun(Msg) -> {ok, _} = hb_cache:write(Msg, Opts) end, Items).

check(Opts, Word, Count) ->
    {ok, #{<<"ids">> := IDs}} = hb_ao:resolve(
        #{<<"device">> => <<"search-index@1.0">>},
        #{<<"path">> => <<"query">>, <<"q">> => Word},
        Opts
    ),
    Count = length(IDs).
