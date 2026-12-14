#!/usr/bin/env bash
# Run after rebar3 compile. Build both source trees as Forge devices in
# separate VMs and stores. Compare complete replies before HTTP signing.
set -euo pipefail
cd "$(dirname "$0")/.."
export ERL_LIBS="$PWD/_build/default/lib" HB_PRELOADED_STORE=devices
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/d2e5524" "$work/tip"
git archive d2e5524 src | tar -xf - -C "$work/d2e5524"
cp -R src "$work/tip/"

for build in d2e5524 tip; do
    cd "$work/$build"
    echo "Reading $build"
    erl -noshell -eval '
    Core = [filename:join(code:lib_dir(hb), "src/preloaded")],
    {ok, _} =
        hb_preload:build_groups(
            hb_packager:scan(Core ++ [<<"src">>], #{}),
            ar_wallet:new(),
            <<"devices">>,
            #{ <<"bootstrap-device-src">> => Core }
        ),
    ok = hb:init(),
    {ok, _} = application:ensure_all_started([prometheus, hackney]),
    {ok, _} = hb_sup:start_link(),
    {ok, Store} = hb_device_load:reference(<<"odysee-store@1.0">>, #{}),
    Local = #{ <<"store-module">> => hb_store_fs, <<"name">> => <<"cache">> },
    Opts = #{ <<"store">> => [Local] },
    Read = fun({Kind, ID}) ->
        io:format("~s ~s~n", [Kind, ID]),
        Req = #{ <<"read">> => <<"odysee/claim-id/", ID/binary>> },
        {ok, Msg} = Store:read(#{}, Req, Opts),
        #{ <<"claim-id">> := ID, <<"claim">> := Claim } = Msg,
        case {Kind, hb_util:decode(Claim)} of
            {signed, <<1, _:84/binary, 10, _/binary>>} ->
                #{ <<"channel-evidence">> := _, <<"sd-hash">> := _ } = Msg,
                #{ <<"stream_type">> := <<"video">> } = maps:get(<<"value">>, Msg);
            {unsigned, <<0, 10, _/binary>>} ->
                false = maps:is_key(<<"channel-evidence">>, Msg),
                #{ <<"stream_type">> := <<"video">> } = maps:get(<<"value">>, Msg);
            {channel, <<0, 18, _/binary>>} -> #{ <<"public-key">> := _ } = Msg;
            {repost, <<1, _:84/binary, 34, _/binary>>} -> ok
        end,
        Msg
    end,
    Claims = [
        {signed, <<"1aa5fe0164b4f60d713bccbdf0ed073e2e675bde">>},
        {signed, <<"5bc63c93766109ba5c932726c7608d0fc4e8b03f">>},
        {signed, <<"26d9ab4f469ac5f57d05ce3878a7bd68c45cc22c">>},
        {signed, <<"81a3a7dd0195729707a41be3d9b8df46515be23d">>},
        {signed, <<"71f9f77d1f452cba1aa6d1aff242fee781b74b91">>},
        {signed, <<"df3c22e13d81b8bb0a6eebe4f6d5595ad338e003">>},
        {signed, <<"8fdd331a883ceaa3b82bc3408ac2c01a96b0b387">>},
        {signed, <<"24fef4083fd40945d94a241bf4ae13c4a7873905">>},
        {signed, <<"7e1de2cde510c261c90bcbfa43246ab2cb45b14d">>},
        {signed, <<"d4a97580614ccabb3bce9fb8aedd9fea0e2f0275">>},
        {signed, <<"06162261383fab9740e7a1a5f39b7de85f59693e">>},
        {unsigned, <<"3938e3a94665f7c79c16d4076fd7e84be8100a3d">>},
        {unsigned, <<"81241e71100a58f75f5f16cd4eb640adb8881209">>},
        {unsigned, <<"92b5e504012334458af5da3ea09c8c83d5d2c510">>},
        {channel, <<"fb364ef587872515f545a5b4b3182b58073f230f">>},
        {channel, <<"c4c9a33aebc85ed06eed717cb60dff6539b6a547">>},
        {channel, <<"076d64a8dbccf27c6c790b388e595ab4481b1483">>},
        {channel, <<"a076da002c5d2e5641c24ff307f967e954001ad1">>},
        {repost, <<"9284f7e2ffc1cc682aa78c2a176a883e772e7da3">>},
        {repost, <<"9fb581eafdbeac39c76cd8241dc9f6f77cb23b24">>}
    ],
    Bytes = term_to_binary(lists:map(Read, Claims), [deterministic]),
    Hash = hb_util:encode(crypto:hash(sha256, Bytes)),
    io:format("~b bytes, SHA-256 ~s~n", [byte_size(Bytes), Hash]),
    ok = file:write_file("records", Bytes),
    halt().'
done

cmp "$work/d2e5524/records" "$work/tip/records"
echo "20 byte-identical v2 records"

for reader in d2e5524 tip; do
    cd "$work/$reader"
    writer=tip
    if [[ $reader == tip ]]; then writer=d2e5524; fi
    CACHE="$work/$writer/cache" erl -noshell -eval '
    ok = hb:init(),
    Local = #{
        <<"store-module">> => hb_store_fs,
        <<"name">> => list_to_binary(os:getenv("CACHE"))
    },
    Opts = #{ <<"store">> => [Local] },
    {ok, Bytes} = file:read_file("records"),
    [Signed | _] = binary_to_term(Bytes),
    [Key] = [
        ID || {ID, #{ <<"evidence">> := <<"claim">> }} <-
            maps:to_list(maps:get(<<"commitments">>, Signed))
    ],
    {ok, Cached} = hb_cache:read(Key, Opts),
    Loaded = hb_cache:ensure_all_loaded(Cached, Opts),
    Full = hb_cache:read_all_commitments(Loaded, Opts),
    Channel = maps:get(<<"channel-evidence">>, Full),
    Proof = hb_cache:read_all_commitments(Channel, Opts),
    Signed = Full#{ <<"channel-evidence">> => Proof },
    true = hb_message:verify(Signed, #{ <<"ids">> => <<"all">> }, Opts),
    halt().'
    echo "$reader verified the signed record cached by $writer"
done
