#!/usr/bin/env bash
# Build and serve a checkout locally. Requires the populated, shared Meilisearch.
prefix=''
source "$(dirname "$0")/candidate-node.sh"
meili=${CANDIDATE_MEILI_URL:-http://127.0.0.1:7700}

# Use the repository's verified upload projection. The standalone reindexer
# owns an entire index, so it can patch settings and delete other nodes' uploads.
# Here we may only submit documents from this node to the existing index.
start_worker() {
    rm -f "$dir/worker.stop"
    detach node --experimental-strip-types --input-type=module - "$url" "$meili/indexes/$index/documents" "$dir/worker.stop" \
        >"$dir/worker.log" 2>&1 <<'JS' &
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { collectUploads, uploadSearchDocuments } from './odysee-frontend/scripts/native-upload-search.mjs';
const [, , node, target, stop] = process.argv;
setInterval(() => { if (existsSync(stop)) process.exit(); }, 500);
const submitted = new Set();
const verifiedById = new Map();
for (;;) {
  try {
    const docs = uploadSearchDocuments(await collectUploads(node, fetch, verifiedById)).filter(doc => !submitted.has(doc.id));
    if (docs.length) {
      const response = await fetch(target, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(docs),
        signal: AbortSignal.timeout(30000), redirect: 'error',
      });
      if (!response.ok) throw new Error('Meilisearch HTTP ' + response.status);
      const { taskUid } = await response.json();
      for (;;) {
        const task = await fetch(new URL('/tasks/' + taskUid, target), { signal: AbortSignal.timeout(30000) });
        const { status, error } = await task.json();
        if (status === 'succeeded') break;
        if (!['enqueued', 'processing'].includes(status)) throw new Error(error?.message || status);
        await delay(250);
      }
      for (const doc of docs) submitted.add(doc.id);
      console.log(taskUid, docs.map(doc => doc.id));
    }
  } catch (error) {
    console.error(error.message);
  }
  await delay(5000);
}
JS
    echo $! > "$dir/worker.pid"
}

case $1 in
    stop) stop; exit ;;
    status)
        pid=$(owned node) && [[ $(listener) == "$pid" ]] || die "No candidate listening on $url"
        echo "Node $pid"
        worker=$(owned worker) || die "Upload search worker is down"
        echo "Upload search worker $worker"
        cat "$dir/url"
        exit ;;
    start) ;;
    *) usage ;;
esac

bundler=${CANDIDATE_BUNDLER_URL:-}
[[ $bundler == default || $bundler =~ ^https?://[^/[:space:]]+$ ]] ||
    die "Set CANDIDATE_BUNDLER_URL to a bundler origin or 'default' for the public kernel default"
prepare_node
[[ $meili =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || die "Expected local Meilisearch"
index=$(jq -er 'select(.["search-backend-url"] == "http://127.0.0.1:7700") | .["search-index"]' config.json)
curl -fsS "$meili/indexes/$index" >/dev/null
# For a loopback stand-in only, let the relay reach internal hosts and restrict it to that exact host.
loopback=''
if [[ $bundler =~ ^https?://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?$ ]]; then
    loopback=${BASH_REMATCH[1]}
    [[ $loopback != '[::1]' ]] || loopback=::1
fi
jq --arg bundler "$bundler" --arg meili "$meili" --arg loopback "$loopback" '
    .["search-backend-url"] = $meili
    | if $bundler == "default" then del(.["bundler-ans104"]) else .["bundler-ans104"] = $bundler end
    | if $loopback != "" then .["hosts-allowed"] = [$loopback] | .["hosts-block-internal"] = false end
' config.json > "$dir/options.json"

start_node src scripts odysee-frontend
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
start_worker
owned worker >/dev/null || die "Upload search worker failed, see $dir/worker.log"
trap - EXIT
cat "$dir/url"
