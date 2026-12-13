#!/usr/bin/env bash
# Run in the checkout of a local node whose Erlang shell reads from this FIFO.
# Return just the two build inputs, independent of the node's log destination.
set -euo pipefail
[[ $# == 1 && -p $1 ]] || { echo "usage: $0 <node shell FIFO>" >&2; exit 1; }
dir=$(mktemp -d _build/homepage.XXXXXXXX)
trap 'rm -f "$dir/ids"; rmdir "$dir"' EXIT

printf 'file:write_file("%s/ids", (fun
    ({ok, #{script := Script, plan := Plan}}) -> [Script, " ", Plan, 10];
    (_) -> <<"failed", 10>>
end)(file:script("scripts/publish-homepage.script"))).\n' "$dir" <>"$1" >&0
for ((i=0; i<60; i++)); do
    if [[ -s $dir/ids ]] && read -r script plan < "$dir/ids"; then
        [[ $script =~ ^[a-zA-Z0-9_-]{43}$ && $plan =~ ^[a-zA-Z0-9_-]{43}$ ]] || break
        echo "$script $plan"
        exit 0
    fi
    sleep 1
done
echo "Failed to store homepage inputs, see the node log" >&2
exit 1
