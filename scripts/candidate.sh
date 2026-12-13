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
prepare_node
image=${CANDIDATE_SEARCH_IMAGE:?Set CANDIDATE_SEARCH_IMAGE to the frozen search store}
[[ $image = /* && -s $image/data.mdb ]] || die "Expected an absolute path to a populated image"
[[ ! $image -ef $dir/search-tail ]] || die "Image and tail must be separate stores"
jq --arg bundler "$bundler" --arg image "$image" --slurpfile policy scripts/search/odysee.json '
    def lmdb($path): {
        "store-module":"hb_store_lmdb", "ao-types":"atom=(\"store-module\")", name:$path
    };
    # The launcher owns the complete search policy and its two stores.
    with_entries(select(.key | startswith("search-") | not))
    | if env.CANDIDATE_LOCAL_STORES == "1" then
        .store = [lmdb("cache-mainnet/lmdb")]
        | .["match-index"] = .store
      else . end
    | . + $policy[0]
    | .["search-index-segments"] = [(lmdb($image) + {"read-only":true})]
    | .["search-index-store"] = lmdb("search-tail")
    | .on["cache-write"] |= (map(select(.device == "match@1.0"))
        + [{device:"search-index@1.0", path:"index"}])
    | if $bundler == "default" then del(.["bundler-ans104"]) else .["bundler-ans104"] = $bundler end
' config.json > "$dir/options.json"

start_node src scripts odysee-frontend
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
