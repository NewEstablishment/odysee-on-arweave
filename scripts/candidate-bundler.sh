#!/usr/bin/env bash
# A separate stock bundler for local tests. No page, application devices or search.
prefix=bundler-
source "$(dirname "$0")/candidate-node.sh"

case $1 in
    stop) stop; exit ;;
    status)
        pid=$(owned node) && [[ $(listener) == "$pid" ]] || die "No bundler listening on $url"
        echo "$url"
        exit ;;
    start) ;;
    *) usage ;;
esac

sink_port=${BUNDLER_SINK_PORT:-1}
[[ $sink_port =~ ^[1-9][0-9]{0,4}$ && $sink_port -le 65535 ]] || die "Invalid loopback sink port"
prepare_node
mkdir -p "$dir/src"
# Keep cache misses local. Never forward from the stand-in to a public origin.
# Estimate zero so P4 checks the payer after the bundler has metered the item.
jq -n --arg sink "http://127.0.0.1:$sink_port" '
    {device:"p4@1.0", "ledger-device":"simple-pay@1.0", "pricing-device":"metering@1.0"} as $p4 |
{
    on: {request:$p4, response:$p4},
    "metering-default-estimate": 0,
    "metering-rates": {"arweave-bytes":4},
    "simple-pay-ledger": {},
    "bundler-ans104": $sink,
    gateway: $sink,
    "arweave-routes": [{template:{path:"^/arweave/"},node:{prefix:$sink}}],
    routes: [{template:{path:"^/(arweave|~arweave|raw|graphql)"},node:{prefix:$sink}}],
    store: [{"store-module":"hb_store_lmdb",name:"cache-mainnet/lmdb","ao-types":"atom=(\"store-module\")"}]
} | .["match-index"] = .store' > "$dir/options.json"
start_node
# Stock HTTP starts on all interfaces. Restrict this test listener to loopback.
printf '%s\n' '(fun() ->
    [Ref] = maps:keys(ranch:info()),
    T = ranch:get_transport_options(Ref),
    ok = ranch:suspend_listener(Ref),
    ok = ranch:set_transport_options(Ref, T#{socket_opts := [{ip,{127,0,0,1}} | maps:get(socket_opts,T)]}),
    ok = ranch:resume_listener(Ref)
end)().' <>"$dir/stdin" >&0
for ((i=0; i<15; i++)); do
    if lsof -nP -a -p "$pid" -iTCP:"$port" -sTCP:LISTEN | grep -q "127.0.0.1:$port "; then
        trap - EXIT
        echo "$url"
        exit
    fi
    sleep 1
done
die "Could not bind bundler on loopback"
