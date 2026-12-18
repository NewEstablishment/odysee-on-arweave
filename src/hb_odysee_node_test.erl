%%% @doc Tests of the checked-in node options (`config.json'): the store list,
%%% the hooks, the host policy, and the committed writes that the page makes
%%% through a node started from them.
-module(hb_odysee_node_test).

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

%% The node reads from its LMDB cache, the claim table, the legacy Odysee
%% store, which keeps its records in the cache and takes the SDK's timeout and
%% retries from its own entry, other nodes through `peer-store@1.0' once the
%% operator lists peers, and then Arweave as the kernel reads it by default.
%% The legacy store answers a miss in about a tenth of the time that Arweave
%% does (see `docs/lbry-units.md').
configured_stores_test() ->
    {ok, Config} = hb_opts:load("config.json", #{}),
    [Primary, _FS, Arweave] = hb_opts:get(store),
    ?assertMatch(
        [
            Primary,
            #{ <<"store-module">> := hb_store_lmdb, <<"read-only">> := true },
            #{
                <<"store-module">> := hb_store_device,
                <<"device">> := <<"odysee-store@1.0">>,
                <<"access">> := [<<"read">>],
                <<"index-store">> := [Primary],
                <<"lbry-proxy-timeout">> := 5000,
                <<"lbry-proxy-retries">> := 0
            },
            #{
                <<"store-module">> := hb_store_device,
                <<"device">> := <<"peer-store@1.0">>,
                <<"access">> := [<<"read">>],
                <<"peers">> := []
            },
            Arweave
        ],
        hb_opts:get(store, [], Config)
    ),
    ?assertEqual([], [K || <<"lbry-", _/binary>> = K <- maps:keys(Config)]),
    ?assertEqual(hb_opts:get(match_index), hb_opts:get(match_index, [], Config)).

%% `ids => all' selects every commitment, including those without a
%% committer. Assert the commitments are actually PRESENT first: verifying an
%% empty selection returns true vacuously, so a message that lost its
%% commitments in transit would otherwise pass this check while carrying no
%% proof at all.
assert_verifies(Msg, Opts) ->
    Loaded = hb_cache:ensure_all_loaded(Msg, Opts),
    Commitments = hb_maps:get(<<"commitments">>, Loaded, #{}, Opts),
    ?assert(map_size(hb_cache:ensure_all_loaded(Commitments, Opts)) > 0),
    ?assertEqual(
        true,
        hb_message:verify(Loaded, #{ <<"ids">> => <<"all">> }, Opts)
    ),
    Loaded.

%%% The write loop: a node started from the checked-in options on fresh
%%% stores, driven over HTTP the way a browser drives it. The user's wallet
%%% signs an ANS-104 item and the page stores it once under its signed ID.

upload_node() ->
    {ok, Config} = hb_opts:load("config.json", #{}),
    Store = hb_test_utils:test_store(),
    Node =
        hb_http_server:start_node(Config#{
            <<"port">> => 0,
            <<"store">> => [Store],
            <<"match-index">> => [Store],
            <<"search-index-store">> => hb_test_utils:test_store(),
            <<"priv-wallet">> => ar_wallet:new()
        }),
    {Node, #{ <<"store">> => [Store] }}.

%% @doc Sign the message's `data' and tags with the wallet (`none': a fresh
%% one) and post the item as the page posts video, answered by its ID.
commit_post(Node, Msg, none, Opts) ->
    commit_post(Node, Msg, ar_wallet:new(), Opts);
commit_post(Node, Msg, Wallet, Opts) ->
    Tags = maps:to_list(maps:remove(<<"data">>, Msg)),
    Item =
        ar_bundles:sign_item(
            ar_bundles:new_item(<<>>, <<>>, Tags, maps:get(<<"data">>, Msg, <<>>)),
            Wallet
        ),
    {ok, ID} =
        hb_http:post(
            Node,
            #{
                <<"path">> =>
                    <<"/~ans104@1.0/deserialize&cache-control=no-cache,store",
                      "/id&committers=all">>,
                <<"content-type">> => <<"application/octet-stream">>,
                <<"body">> => ar_bundles:serialize(Item)
            },
            Opts
        ),
    ?assertEqual(hb_util:encode(ar_bundles:id(Item, signed)), ID),
    {Wallet, ID}.

%% @doc The committers of the message as stored, without the transport
%% signature a served copy also carries.
stored_signers(ID, Opts) ->
    {ok, Msg} = hb_cache:read(ID, Opts),
    hb_message:signers(hb_cache:ensure_all_loaded(Msg, Opts), Opts).

%% Bytes and metadata in one signed item. The reply carries the signed
%% id; reading that id back returns the exact bytes with the uploader's
%% commitment attached and verifying. The same wallet signs as the same
%% identity.
upload_video_roundtrip_test() ->
    {Node, Opts} = upload_node(),
    Bytes = crypto:strong_rand_bytes(64 * 1024),
    {Wallet, ID} =
        commit_post(Node, #{
            <<"type">> => <<"stream">>,
            <<"title">> => <<"upload roundtrip probe">>,
            <<"content-type">> => <<"video/mp4">>,
            <<"data">> => Bytes
        }, none, Opts),
    {ok, ReadBack} = hb_http:get(Node, <<"/", ID/binary>>, Opts),
    Loaded = hb_cache:ensure_all_loaded(ReadBack, Opts),
    ?assertEqual(Bytes, hb_maps:get(<<"data">>, Loaded, not_found, Opts)),
    ?assertEqual(
        <<"video/mp4">>,
        hb_maps:get(<<"content-type">>, Loaded, not_found, Opts)
    ),
    assert_verifies(ReadBack, Opts),
    [Committer] = stored_signers(ID, Opts),
    {_, SameUserID} =
        commit_post(Node, #{
            <<"type">> => <<"stream">>,
            <<"title">> => <<"same user">>,
            <<"data">> => <<"second">>
        }, Wallet, Opts),
    ?assertEqual([Committer], stored_signers(SameUserID, Opts)),
    {_, FreshUserID} =
        commit_post(Node, #{
            <<"type">> => <<"stream">>,
            <<"title">> => <<"fresh user">>,
            <<"data">> => <<"third">>
        }, none, Opts),
    ?assertNotEqual([Committer], stored_signers(FreshUserID, Opts)).

%% @doc The values of a `~query@1.0' reply's numbered keys, ordered by their
%% integer value (so `"10"' follows `"9"', not `"1"').
match_paths(Reply, Opts) ->
    Loaded = hb_cache:ensure_all_loaded(Reply, Opts),
    Numbered =
        [
            {binary_to_integer(K), V}
        ||
            {K, V} <- hb_maps:to_list(Loaded, Opts),
            lists:all(fun(C) -> C >= $0 andalso C =< $9 end, binary_to_list(K))
        ],
    [V || {_, V} <- lists:sort(Numbered)].

%% @doc Read a query match the way a verifying client must, and return its
%% title only if the claimed channel genuinely signed this content.
%%
%% The check is membership, not sole authorship. Storage is content
%% addressed, so a message's commitments are grouped by its signer-independent
%% content id: anyone can upload byte-identical content and have their
%% commitment coalesced into the same group. Demanding the channel be the
%% ONLY signer would let an attacker censor a genuine upload by re-uploading
%% its public bytes, adding a second signer. Verify the channel's exact
%% commitments independently and require at least one valid commitment: a
%% resolver-stage duplicate that does not verify must not invalidate a valid
%% application commitment by the same signer, while a spoof has no valid
%% channel commitment at all.
verified_channel_entry(Path, Channel, Opts) ->
    {ok, Msg} = hb_cache:read(Path, Opts),
    Loaded =
        hb_cache:read_all_commitments(
            hb_cache:ensure_all_loaded(Msg, Opts),
            Opts
        ),
    Commitments = hb_maps:get(<<"commitments">>, Loaded, #{}, Opts),
    VerifiedByChannel =
        [
            ID
        ||
            {ID, C} <- hb_maps:to_list(Commitments, Opts),
            hb_maps:get(<<"committer">>, C, none, Opts) =:= Channel,
            hb_message:verify(
                Loaded,
                #{ <<"ids">> => [ID] },
                Opts
            )
        ],
    Genuine = VerifiedByChannel =/= [],
    case Genuine of
        true -> {true, hb_maps:get(<<"title">>, Loaded, not_found, Opts)};
        false -> false
    end.

%% A channel is its owner's address: the profile is a committed message and
%% uploads reference the address under `channel'. The channel page is a
%% `~query@1.0' match on that key. The query is convention; the proof is the
%% commitment: a listing reader keeps entries the claimed channel signed. A
%% spoof (another identity's content tagged with the channel) is rejected,
%% and a censorship attempt (an attacker re-uploading the genuine bytes to
%% co-sign the shared object) does not hide the real upload.
channel_profile_and_listing_test() ->
    {Node, Opts} = upload_node(),
    {ProfileWallet, ProfileID} =
        commit_post(Node, #{
            <<"type">> => <<"channel">>,
            <<"name">> => <<"probe channel">>
        }, none, Opts),
    [Channel] = stored_signers(ProfileID, Opts),
    {ok, Profile} = hb_http:get(Node, <<"/", ProfileID/binary>>, Opts),
    ?assertEqual(
        <<"probe channel">>,
        hb_maps:get(<<"name">>, hb_cache:ensure_all_loaded(Profile, Opts), not_found, Opts)
    ),
    Upload =
        fun(Title, Body) -> #{
            <<"type">> => <<"stream">>,
            <<"channel">> => Channel,
            <<"title">> => Title,
            <<"data">> => Body
        } end,
    Genuine = Upload(<<"first">>, <<"genuine video bytes">>),
    {_, _} = commit_post(Node, Genuine, ProfileWallet, Opts),
    {_, _} = commit_post(Node, Upload(<<"second">>, crypto:strong_rand_bytes(1024)), ProfileWallet, Opts),
    %% Same channel key, a different identity, distinct content: a spoof.
    {_, _} = commit_post(Node, Upload(<<"spoofed">>, crypto:strong_rand_bytes(1024)), none, Opts),
    %% The genuine video's exact bytes re-uploaded from a fresh identity:
    %% content-addressing coalesces it into the same object and co-signs it.
    {_, _} = commit_post(Node, Genuine, none, Opts),
    {ok, QueryReply} =
        hb_http:post(Node, #{
            <<"path">> => <<"/~query@1.0/only">>,
            <<"type">> => <<"stream">>,
            <<"channel">> => Channel,
            <<"only">> => [<<"type">>, <<"channel">>],
            <<"return">> => <<"paths">>
        }, Opts),
    %% Four uploads, but the poison coalesced with the genuine one: 3 objects.
    Paths = match_paths(QueryReply, Opts),
    ?assertEqual(3, length(Paths)),
    Verified =
        lists:sort(lists:filtermap(
            fun(P) -> verified_channel_entry(P, Channel, Opts) end,
            Paths
        )),
    %% Spoof rejected; the co-signed genuine upload still listed.
    ?assertEqual([<<"first">>, <<"second">>], Verified).

%% A comment is a committed message referencing its video under `parent';
%% listing is a `~query@1.0' match on parent and type. The commenter's
%% identity comes from the commitment, never from a claimed key, and a
%% different wallet is a different identity.
comment_flow_test() ->
    {Node, Opts} = upload_node(),
    {_, VideoID} =
        commit_post(Node, #{
            <<"type">> => <<"stream">>,
            <<"title">> => <<"commented video">>,
            <<"data">> => crypto:strong_rand_bytes(256)
        }, none, Opts),
    {_, CommentID} =
        commit_post(Node, #{
            <<"type">> => <<"comment">>,
            <<"parent">> => VideoID,
            <<"data">> => <<"first comment">>
        }, none, Opts),
    {ok, QueryReply} =
        hb_http:post(Node, #{
            <<"path">> => <<"/~query@1.0/only">>,
            <<"type">> => <<"comment">>,
            <<"parent">> => VideoID,
            <<"only">> => [<<"type">>, <<"parent">>],
            <<"return">> => <<"paths">>
        }, Opts),
    [CommentPath] = match_paths(QueryReply, Opts),
    {ok, Comment} = hb_cache:read(CommentPath, Opts),
    Loaded = hb_cache:ensure_all_loaded(Comment, Opts),
    ?assertEqual(
        <<"first comment">>,
        hb_maps:get(<<"data">>, Loaded, not_found, Opts)
    ),
    ?assertEqual(
        VideoID,
        hb_maps:get(<<"parent">>, Loaded, not_found, Opts)
    ),
    ?assertNotEqual(
        stored_signers(VideoID, Opts),
        stored_signers(CommentID, Opts)
    ).

%% Live sourcing against real Odysee infrastructure. Network dependent, so it
%% is opt-in: set ODYSEE_LIVE=1 to run. A node with the legacy store reads a
%% transaction by its ID from the LBRY SDK, and it verifies.
live_transaction_sourcing_test_() ->
    {timeout, 120, fun() ->
        case os:getenv("ODYSEE_LIVE") of
            false -> ok;
            _ -> run_live_transaction()
        end
    end}.

run_live_transaction() ->
    ID =
        hb_util:human_id(
            binary:decode_hex(
                <<"d22e243be78d4dd4b5fcbebf800dcebc066b1df1b042b363910e5f507d1d61f6">>
            )
        ),
    Opts =
        #{
            <<"store">> => [
                #{
                    <<"store-module">> => hb_store_device,
                    <<"device">> => <<"odysee-store@1.0">>,
                    <<"access">> => [<<"read">>]
                }
            ]
        },
    {ok, Msg} = hb_cache:read(ID, Opts),
    Loaded = hb_cache:ensure_all_loaded(Msg, Opts),
    ?assert(maps:is_key(ID, hb_maps:get(<<"commitments">>, Loaded, #{}, Opts))),
    ?assertEqual(
        true,
        hb_message:verify(Loaded, #{ <<"ids">> => <<"all">> }, Opts)
    ),
    ok.

%% The checked-in node configuration leaves the kernel's host policy closed:
%% a host that a request chooses, as a `~relay@1.0' call does, may not be the
%% node's own machine or a private network.
config_blocks_internal_hosts_test() ->
    {ok, Config} = hb_opts:load(<<"config.json">>),
    lists:foreach(
        fun(URL) -> ?assert(hb_hostname:is_blocked(URL, Config)) end,
        [
            <<"http://127.0.0.1:7700/">>,
            <<"http://10.0.0.1/">>,
            <<"http://169.254.169.254/">>
        ]
    ).

%% @doc Starting directly from the checked-in options must install the
%% same hook and typed writable store as the candidate launcher.
configured_search_test() ->
    {ok, Config} = hb_opts:load("config.json", #{}),
    Hooks = maps:get(<<"cache-write">>, maps:get(<<"on">>, Config)),
    ?assertMatch([
        #{<<"device">> := <<"match@1.0">>, <<"path">> := <<"index">>},
        #{<<"device">> := <<"search-index@1.0">>, <<"path">> := <<"index">>}
    ], Hooks),
    ?assertMatch(#{<<"store-module">> := hb_store_lmdb, <<"name">> := <<"search-tail">>},
        maps:get(<<"search-index-store">>, Config)),
    ?assertEqual([], [K || <<"search-index-", _/binary>> = K <- maps:keys(Config),
        K =/= <<"search-index-store">>]).

-endif.
