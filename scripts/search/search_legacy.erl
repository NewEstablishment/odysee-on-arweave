%%% @doc Offline import of the operator's frozen Chainquery export. Each
%%% legacy document becomes the message of the LBRY transaction that holds
%%% its claim, as the node's decoder gives it (`docs/lbry-units.md' on
%%% `feat/lbry-units'), with the claim under `outputs/<nout>'. The
%%% document ID is the transaction's ID and its time, the image's own
%%% order, is the claim's release time or else its transaction time. No
%%% two exported claims share a transaction. The export does not hold the
%%% transaction's `raw' bytes, the claim's `claim', `claim-signature',
%%% `sd-hash' and `public-key', nor the value's `license', `license_url',
%%% `author' and the source's `hash', `url', `size' and `sd_hash'. None of
%%% the first group is a word or a short value. A channel, repost or
%%% collection claim carries no value: its title and description are in
%%% `claim'.
-module(search_legacy).
-export([run/0, page/1, message/1]).

page(File) ->
    {ok, B} = file:read_file(File),
    rows(B).

%% @doc Pages of the full export are gzip-compressed.
rows(<<31, 139, _/binary>> = B) -> rows(zlib:gunzip(B));
rows(B) ->
    [row(D) || D = #{<<"source_system">> := <<"legacy-chainquery">>} <-
        maps:get(<<"results">>, json:decode(B))].

row(#{<<"legacy_outpoint">> := Outpoint} = D) ->
    {match, [Tx, _]} = re:run(Outpoint, <<"^([0-9a-f]{64}):([0-9]+)$">>,
        [{capture, all_but_first, binary}]),
    T = dev_search_index_text:time(maps:get(<<"sort_time">>, D, 0)),
    {-T, hb_util:human_id(binary:decode_hex(Tx)), message(D)}.

%% @doc The transaction message of one exported claim.
message(#{<<"legacy_outpoint">> := Outpoint, <<"claim_id">> := ClaimID} = D) ->
    [Tx, Nout] = binary:split(Outpoint, <<":">>),
    Value = case maps:get(<<"claim_type">>, D) of
        <<"stream">> -> present(value(D));
        _ -> #{}
    end,
    Output = present(#{
        <<"claim-id">> => ClaimID,
        <<"claim-op">> => operation(Tx, binary_to_integer(Nout), ClaimID),
        <<"claim-name">> => maps:get(<<"name">>, D),
        <<"signing-channel-id">> => maps:get(<<"channel_claim_id">>, D, null),
        <<"value">> => Value
    }),
    #{<<"outputs">> => #{Nout => Output}}.

%% @doc A create's claim ID is derived from its own outpoint.
operation(Tx, Nout, ClaimID) ->
    Internal = binary:decode_hex(Tx),
    Hash = crypto:hash(ripemd160, crypto:hash(sha256,
        <<(reverse(Internal))/binary, Nout:32/big>>)),
    case binary:encode_hex(reverse(Hash), lowercase) of
        ClaimID -> <<"create">>;
        _ -> <<"update">>
    end.

reverse(B) -> binary:list_to_bin(lists:reverse(binary:bin_to_list(B))).

%% @doc The keys `lib_lbry_claim_proto:decode_metadata/1' gives a stream.
value(D) ->
    Media = text(maps:get(<<"content_type">>, D, null)),
    Duration = maps:get(<<"duration">>, D, null),
    Dimensions = case Media of
        <<"audio/", _/binary>> -> #{<<"audio">> => present(#{<<"duration">> => Duration})};
        _ ->
            #{<<"video">> => present(#{
                <<"width">> => maps:get(<<"width">>, D, null),
                <<"height">> => maps:get(<<"height">>, D, null),
                <<"duration">> => Duration
            })}
    end,
    Dimensions#{
        <<"title">> => maps:get(<<"title">>, D, null),
        <<"description">> => maps:get(<<"description">>, D, null),
        <<"thumbnail">> => present(#{<<"url">> => text(maps:get(<<"thumbnail_url">>, D, null))}),
        <<"tags">> => maps:get(<<"tags">>, D, []),
        <<"languages">> => [L || L <- [text(maps:get(<<"language">>, D, null))], L =/= null],
        <<"release_time">> => maps:get(<<"release_time">>, D, null),
        <<"stream_type">> => stream_type(Media),
        <<"source">> => present(#{
            <<"name">> => maps:get(<<"source_name">>, D, null),
            <<"media_type">> => Media
        })
    }.

stream_type(null) -> null;
stream_type(Media) ->
    case binary:split(Media, <<"/">>) of
        [<<"video">> | _] -> <<"video">>;
        [<<"audio">> | _] -> <<"audio">>;
        [<<"image">> | _] -> <<"image">>;
        _ -> <<"document">>
    end.

text(<<>>) -> null;
text(V) -> V.

%% @doc The decoder omits absent fields, empty lists and empty maps.
present(M) ->
    maps:filter(fun(_, V) -> V =/= null andalso V =/= [] andalso V =/= #{} end, M).

%% @doc Sort the raw records once. The unregistered private build data
%% is discarded before opening the image in any serving node.
run() ->
    {ok, _} = application:ensure_all_started(prometheus),
    hb:init(),
    Name = os:getenv("IMAGE", "legacy"),
    false = filelib:is_dir(search_corpus:path(Name)),
    Store = (search_build:store(Name))#{<<"capacity">> := 6000000000},
    Files = search_corpus:files(),
    Raw = lists:sort(lists:append([pack(F) || F <- Files])),
    Keys = ets:new(rows, [set, protected, {read_concurrency, true}]),
    N = load(Raw, Keys, 0),
    Source = fun(Offset, Count) ->
        [analyze(ets:lookup_element(Keys, I, 2)) ||
            I <- lists:seq(Offset + 1, Offset + Count)]
    end,
    io:format("~p rows ~s", [N, os:cmd("uptime")]),
    ok = hb_store:start(Store),
    Stats = dev_search_index_build:build(
        Store, search_corpus:path(Name ++ "-runs"), N, Source, 6
    ),
    ets:delete(Keys),
    ok = hb_store:stop(Store),
    io:format("~p ~s", [Stats, os:cmd("uptime")]).

pack(F) -> [{T, binary:copy(ID), term_to_binary(D)} || {T, ID, D} <- page(F)].

load([], _, N) -> N;
load([Row | Rest], Tab, N) ->
    true = ets:insert(Tab, {N + 1, Row}),
    load(Rest, Tab, N + 1).

analyze({T, ID, B}) ->
    {Terms, Text} = dev_search_index_text:project(binary_to_term(B, [safe]), #{}),
    {T, ID, Terms, Text}.
