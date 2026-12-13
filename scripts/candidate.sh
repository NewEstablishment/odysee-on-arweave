#!/usr/bin/env bash
# Build and serve a checkout locally. Requires the populated, shared Meilisearch.
set -euo pipefail
umask 077
export PATH=/Users/sam/src/otp-28.5/bin:$PATH

die() { echo "$*" >&2; exit 1; }
usage() { die "usage: $0 start|stop|status <worktree> <port>"; }
[[ $# == 3 ]] || usage
cd -P -- "$2"
[[ -f config.json && -f odysee-frontend/build/static-manifest.mjs ]] || die "Not an Odysee checkout: $PWD"
port=$3
[[ $port =~ ^[1-9][0-9]{0,4}$ && $port -le 65535 && $port != 8734 ]] || die "Invalid or reserved port: $port"
dir="$PWD/_build/candidate/$port"
url="http://127.0.0.1:$port"
meili=http://127.0.0.1:7700

listener() { lsof -nP -t -iTCP:"$port" -sTCP:LISTEN 2>/dev/null || true; }

# A terminal runner may tear down its process group on exit. Give each
# service its own session, preserving $! across exec (macOS lacks setsid).
detach() {
    exec python3 -c 'import os,sys; os.setsid(); os.execvp(sys.argv[1],sys.argv[1:])' "$@"
}

# A stale pid file, a reused port or another process in this checkout
# is insufficient. Both cwd and the process's open log must match.
owned() {
    local pid
    pid=$(cat "$dir/$1.pid" 2>/dev/null) || return 1
    [[ $pid =~ ^[1-9][0-9]*$ ]] || return 1
    [[ $(lsof -nP -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p') == "$PWD" ]] || return 1
    lsof -nP -a -p "$pid" -d 1 -t "$dir/$1.log" >/dev/null 2>&1 || return 1
    echo "$pid"
}

stop() {
    local name pid
    for name in worker node; do
        pid=$(owned "$name") || continue
        # Signal only this launcher's shell and worker. Cross-session
        # process signals are unavailable in the macOS sandbox.
        if [[ $name == node ]]; then
            [[ -p $dir/stdin ]] || die "Missing node input"
            printf 'init:stop().\n' <>"$dir/stdin" >&0
        else
            touch "$dir/worker.stop"
        fi
        for ((i=0; i<30; i++)); do
            owned "$name" >/dev/null || break
            sleep 1
        done
        if owned "$name" >/dev/null; then die "$name $pid still running"; fi
        rm -f "$dir/$name.pid"
    done
    [[ -z $(listener) ]] || die "Port $port has another listener, left untouched"
    echo "Stopped $url"
}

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
for (;;) {
  try {
    const docs = uploadSearchDocuments(await collectUploads(node)).filter(doc => !submitted.has(doc.id));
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

[[ -z $(listener) ]] || die "Port $port is in use"
if owned node || owned worker; then die "Candidate processes already running"; fi
index=$(jq -er --arg meili "$meili" 'select(.["search-backend-url"] == $meili) | .["search-index"]' config.json)
meili=${CANDIDATE_MEILI_URL:-$meili}
curl -fsS "$meili/indexes/$index" >/dev/null
mkdir -p "$dir"
rm -f "$dir/url"
export HB_CONFIG="$dir/config.json" HB_PORT="$port" HB_KEY="$dir/hyperbeam-key.json"
# Hold the stock bundler: an item a browser wallet posts is stored and queued,
# and no bundle is sent to Arweave. Remove the four limits once the node has a
# funded wallet and a budget.
jq --arg dir "$dir" --arg meili "$meili" --argjson port "$port" '
    .port = $port
    | .["search-backend-url"] = $meili
    | .["bundler-max-items"] = 100000000
    | .["bundler-max-size"] = 1000000000000000
    | .["bundler-max-idle-time"] = 4000000000
    | .["bundler-max-bundle-dispatch-delay"] = 4000000000
    | .["priv-key-location"] = env.HB_KEY
    | .["priv-store"] = [{"store-module":"hb_store_fs", "ao-types":"atom=(\"store-module\")", "name":($dir + "/priv")}]
    | .["attested-store"] = {"store-module":"hb_store_lmdb", "ao-types":"atom=(\"store-module\")", "name":($dir + "/attested")}
    | (.store[]?, .["match-index"][]?) |= (.name = ($dir + "/" + .name))
' config.json > "$HB_CONFIG"

rebar3 compile
# Hold the shell input open without a helper process (as in deploy/beta.sh).
[[ -p $dir/stdin ]] || mkfifo "$dir/stdin"
detach rebar3 device local --output-dir "$dir/devices" <>"$dir/stdin" >"$dir/node.log" 2>&1 &
pid=$!
echo "$pid" > "$dir/node.pid"
trap 'stop' EXIT
for ((i=0; i<600; i++)); do
    kill -0 "$pid" 2>/dev/null || die "Node exited, see $dir/node.log"
    if [[ $(listener) == "$pid" ]] && curl -fs --max-time 3 "$url/~meta@1.0/info" >/dev/null; then break; fi
    sleep 1
done
[[ $i -lt 600 ]] || die "Node failed to start, see $dir/node.log"
(
    ids=$(scripts/load-homepage.sh "$dir/stdin")
    read -r HOMEPAGE_SCRIPT_ID HOMEPAGE_PLAN_ID <<< "$ids"
    export HOMEPAGE_SCRIPT_ID HOMEPAGE_PLAN_ID
    cd odysee-frontend
    unset ODYSEE_AUTH_TOKEN LBRY_AUTH_TOKEN
    export HYPERBEAM_BASE_URL="$url" ODYSEE_HYPERBEAM_NODE_API="$url" HYPERBEAM_MANIFEST_NODE=''
    pnpm install --frozen-lockfile
    pnpm run build:manifest
    # One new local publisher identity for all assets. Without a cookie jar
    # the node generates a fresh RSA wallet for every file in the bundle.
    node --input-type=module > "$dir/manifest.log" <<'JS'
import { publishStaticManifest } from './build/static-manifest.mjs';
const nodeUrl = process.env.HYPERBEAM_BASE_URL;
let cookie;
const { id } = await publishStaticManifest({
  directory: 'web/dist/public', nodeUrl,
  async fetchImpl(url, options) {
    if (cookie) options.headers.cookie = cookie;
    const response = await fetch(url, { ...options, redirect: 'error' });
    cookie ||= response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    return response;
  },
});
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
