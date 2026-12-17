#!/usr/bin/env bash
# Build and serve a checkout locally. Supply a closed image built by scripts/search/search_legacy.erl.
prefix=''
source "$(dirname "$0")/candidate-node.sh"

case $1 in
    stop) stop; exit ;;
    status)
        pid=$(owned node) && [[ $(listener) == "$pid" ]] || die "No candidate listening on $url"
        echo "Node $pid"
        cat "$dir/url"
        exit ;;
    start) ;;
    *) usage ;;
esac

bundler=${CANDIDATE_BUNDLER_URL:-}
[[ $bundler == default || $bundler =~ ^https?://[^/[:space:]]+$ ]] ||
    die "Set CANDIDATE_BUNDLER_URL to a bundler origin or 'default' for the public kernel default"
# The kernel is v0.11.1 with the hb_store_device commits, as in the hb-beta
# worktree, while rebar.config keeps the v0.11.1 pin: rebar3 builds the kernel
# that _checkouts/hb links to in its place (and drops hb from rebar.lock while
# the link is there; do not commit that). Forge reads the kernel's preloaded
# devices from _build/default/lib/hb, so that links to the same checkout. The
# kernel's post-compile hook expects a path under _build/, so the checkout is a
# worktree of CANDIDATE_KERNEL (default the hb-beta worktree) at _build/hb.
kernel=$PWD/_build/hb
if [[ ! -d $kernel ]]; then
    git -C "${CANDIDATE_KERNEL:-/Users/sam/src/odysee/worktrees/hb-beta}" worktree add --detach "$kernel" HEAD
    git -C "$kernel" submodule update --init
fi
[[ -f $kernel/src/core/store/hb_store_device.erl ]] || die "No hb_store_device in the kernel at $kernel"
mkdir -p _checkouts _build/default/lib
ln -sfn "$kernel" _checkouts/hb
if [[ $(readlink _build/default/lib/hb) != "$kernel" ]]; then
    rm -rf _build/default/lib/hb
    ln -s "$kernel" _build/default/lib/hb
fi
prepare_node
image=${CANDIDATE_SEARCH_IMAGE:?Set CANDIDATE_SEARCH_IMAGE to the frozen search store}
[[ $image = /* && -s $image/data.mdb ]] || die "Expected an absolute path to a populated image"
[[ ! $image -ef $dir/search-tail ]] || die "Image and tail must be separate stores"
claims=${CANDIDATE_CLAIM_TABLE:?Set CANDIDATE_CLAIM_TABLE to a claim table built by scripts/build-claim-table.escript}
[[ $claims = /* && -s $claims/data.mdb ]] || die "Expected an absolute path to a built claim table"
# For a loopback stand-in only, let the relay reach internal hosts and restrict it to that exact host.
loopback=''
if [[ $bundler =~ ^https?://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?$ ]]; then
    loopback=${BASH_REMATCH[1]}
    [[ $loopback != '[::1]' ]] || loopback=::1
fi
jq --arg bundler "$bundler" --arg image "$image" --arg claims "$claims" --arg loopback "$loopback" '
    def lmdb($path): {
        "store-module":"hb_store_lmdb", "ao-types":"atom=(\"store-module\")", name:$path
    };
    .store |= map(if .name == "claim-table" then .name = $claims else . end)
    | if env.CANDIDATE_LOCAL_STORES == "1" then
        .store |= map(select(.["store-module"] == "hb_store_lmdb"))
        | .["match-index"] = .store[0:1]
      else . end
    | .["search-index-segments"] = [(lmdb($image) + {"read-only":true})]
    | if $bundler == "default" then del(.["bundler-ans104"]) else .["bundler-ans104"] = $bundler end
    | if $loopback != "" then .["hosts-allowed"] = [$loopback] | .["hosts-block-internal"] = false end
' config.json > "$dir/options.json"

start_node src scripts odysee-frontend _checkouts
curl -fsS -H 'accept: application/json' -H 'accept-bundle: true' \
    -H 'cache-control: no-cache, no-store' "$url/~search-index@1.0/query?type=stream&limit=1" |
    jq -e '.ids | type == "array"' >/dev/null || die "Search image unavailable"
(
    ids=$(cd "$dir" && scripts/load-homepage.sh "$dir/stdin")
    read -r HOMEPAGE_SCRIPT_ID HOMEPAGE_PLAN_ID <<< "$ids"
    export HOMEPAGE_SCRIPT_ID HOMEPAGE_PLAN_ID
    cd odysee-frontend
    unset ODYSEE_AUTH_TOKEN LBRY_AUTH_TOKEN
    export HYPERBEAM_BASE_URL="$url" ODYSEE_HYPERBEAM_NODE_API="$url"
    pnpm install --frozen-lockfile
    pnpm run build:manifest
    node --input-type=module > "$dir/manifest.log" <<'JS'
import { publishStaticManifest } from './build/static-manifest.mjs';
const nodeUrl = process.env.HYPERBEAM_BASE_URL;
const { id } = await publishStaticManifest({ directory: 'web/dist/public', nodeUrl });
console.log('Manifest ID: ' + id);
JS
)
id=$(sed -n 's/^Manifest ID: //p' "$dir/manifest.log")
[[ $id =~ ^[a-zA-Z0-9_-]{43}$ ]] || die "Missing manifest ID"
curl -fsS "$url/$id/" | cmp - odysee-frontend/web/dist/public/index.html
echo "$url/$id/" > "$dir/url"
trap - EXIT
cat "$dir/url"
