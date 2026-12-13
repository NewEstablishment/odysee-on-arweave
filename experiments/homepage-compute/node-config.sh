#!/bin/sh
# Print a node config for the homepage-as-cached-computation experiment: the
# tracked config.json with no `on.start' hook, its own port and store
# directories, a search backend that refuses every write, and the options the
# experiment needs on top (the last argument, a JSON object, is merged in).
#
#   node-config.sh <port> <run-dir> [<extra options as JSON>]
#
# The options that make `GET /(<ScriptID>~lua@5.3a/homepage&...)' a stored,
# joined computation are:
#
#   {"http-extra-opts": {"force-message": true, "cache-control": []},
#    "await-inprogress": true}
#
# `http-extra-opts' is the kernel's default: the tracked config adds
# `no-store', which the node's options apply before the result's own
# `cache-control: store'. `await-inprogress: true' makes identical calls that
# arrive during an execution wait for it; the kernel's default (`named') only
# joins devices that name their own executions, which `lua@5.3a' does not.
# Both hold for every HTTP resolution of the node: without `no-store', a
# request that carries `cache-control: store' has its result stored too.
set -eu
PORT=$1
RUN=$2
EXTRA=${3:-{\}}
cd "$(dirname "$0")/../.."
jq --argjson port "$PORT" --arg run "$RUN" --argjson extra "$EXTRA" '
    def own: if (."store-module" | test("_(lmdb|fs)$")) then .name = $run + "/" + .name else . end;
    del(.on.start)
    | .port = $port
    | ."search-backend-url" = "http://127.0.0.1:19239"
    | .store |= map(own)
    | ."match-index" |= map(own)
    | . * $extra
' config.json
