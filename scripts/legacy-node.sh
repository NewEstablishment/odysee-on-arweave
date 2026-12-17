#!/usr/bin/env bash
# A local node for the legacy migration's browser run: stock LMDB stores only,
# with the stand-in's channel claims in a claim table built by
# scripts/build-claim-table.escript and their transactions in the cache
# (scripts/legacy-claims.script). Test fixtures only.
#
#   LEGACY_FIXTURE=<fixture.json> scripts/legacy-node.sh start <worktree> <port>
#   scripts/legacy-node.sh stop <worktree> <port>
#
# The fixture comes from odysee-frontend/tests/scripts/legacy-standin.mjs.
prefix='legacy-'
source "$(dirname "$0")/candidate-node.sh"
[[ $port =~ ^196[0-9][0-9]$ ]] || die "Use a port in 19600-19699"

case $1 in
    stop) stop; exit ;;
    start) ;;
    *) usage ;;
esac

fixture=${LEGACY_FIXTURE:?Set LEGACY_FIXTURE to a fixture from legacy-standin.mjs}
[[ $fixture = /* && -s $fixture ]] || die "Expected an absolute path to the fixture"
prepare_node
rm -rf "$dir/claim-table" "$dir/claim-table.building" "$dir/tx-ids"
jq -c '.claims[] | { claim_id, outpoint: (.txid + ":0") }' "$fixture" | gzip > "$dir/claims.ndjson.gz"
escript scripts/build-claim-table.escript "$dir/claim-table" "$dir/claims.ndjson.gz" >/dev/null
jq --arg claims "$dir/claim-table" '
    .store |= map(
        select(.["store-module"] == "hb_store_lmdb")
        | if .name == "claim-table" then .name = $claims else . end
    )
    | .["match-index"] = .store[0:1]
' config.json > "$dir/options.json"

start_node src scripts odysee-frontend
printf 'file:write_file("%s/tx-ids", (fun({ok, {ok, IDs}}) -> lists:join(" ", IDs); (_) -> <<"failed">> end)(file:script("scripts/legacy-claims.script", [{%s, "%s"}]))).\n' \
    "$dir" "'Fixture'" "$fixture" <>"$dir/stdin" >&0
for ((i=0; i<60; i++)); do
    [[ -s $dir/tx-ids ]] && break
    sleep 1
done
[[ -s $dir/tx-ids && $(cat "$dir/tx-ids") != failed ]] || die "Failed to write the claims, see $dir/node.log"

# Each claim reads back from the node as its transaction's bytes.
while read -r id raw; do
    got=$(curl -fsS "$url/~cache@1.0/read/raw?read=~lbry@1.0%2Fclaims%2F$id" | od -An -v -tx1 | tr -d ' \n')
    [[ $got == "$raw" ]] || die "Claim $id does not read back from $url"
done < <(jq -r '.claims[] | "\(.claim_id) \(.raw)"' "$fixture")
trap - EXIT
echo "$url"
