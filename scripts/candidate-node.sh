# Shared by candidate.sh and candidate-bundler.sh. Each owns its runtime directory.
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
dir="$PWD/_build/candidate/${prefix}$port"
url="http://127.0.0.1:$port"

listener() { lsof -nP -t -iTCP:"$port" -sTCP:LISTEN 2>/dev/null || true; }

# A terminal runner may tear down its process group on exit. Give each
# service its own session, preserving $! across exec (macOS lacks setsid).
detach() {
    exec python3 -c 'import os,sys; os.setsid(); os.execvp(sys.argv[1],sys.argv[1:])' "$@"
}

# A stale pid file, a reused port or another process in this checkout
# is insufficient. Both cwd and the process's open log must match.
owned() {
    local pid cwd="$PWD"
    [[ $1 != node ]] || cwd=$dir
    pid=$(cat "$dir/$1.pid" 2>/dev/null) || return 1
    [[ $pid =~ ^[1-9][0-9]*$ ]] || return 1
    [[ $(lsof -nP -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p') == "$cwd" ]] || return 1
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

prepare_node() {
    [[ -z $(listener) ]] || die "Port $port is in use"
    if owned node || owned worker; then die "Candidate processes already running"; fi
    mkdir -p "$dir"
    rm -f "$dir/url"
    export HB_CONFIG="$dir/config.json" HB_PORT="$port" HB_KEY="$dir/hyperbeam-key.json"
}

start_node() {
    # The app is not a bundler. The page never posts to ~bundler@1.0.
    # Hold that open stock queue to keep third-party submissions from spending
    # the node key's AR during a run. These are finite limits (about 46 days
    # for the timers). They do not affect ~arweave@2.9/tx forwarding.
    jq --argjson port "$port" '
        .port = $port
        | .["priv-key-location"] = env.HB_KEY
        | .["bundler-max-items"] = 100000000
        | .["bundler-max-size"] = 1000000000000000
        | .["bundler-max-idle-time"] = 4000000000
        | .["bundler-max-bundle-dispatch-delay"] = 4000000000
    ' "$dir/options.json" > "$HB_CONFIG"

    rebar3 compile
    # Hold the shell input open without a helper process (as in deploy/beta.sh).
    [[ -p $dir/stdin ]] || mkfifo "$dir/stdin"
    # Stock stores (including HTTP ingress) are relative to the node's cwd.
    # Share the compiled project, keeping each port's runtime data separate.
    mkdir -p "$dir/_build"
    ln -sfn "$PWD/_build/default" "$dir/_build/default"
    for path in rebar.config rebar.lock "$@"; do
        ln -sfn "$PWD/$path" "$dir/$path"
    done
    (
        cd "$dir"
        detach rebar3 device local --output-dir "$dir/devices"
    ) <>"$dir/stdin" >"$dir/node.log" 2>&1 &
    pid=$!
    echo "$pid" > "$dir/node.pid"
    trap 'stop' EXIT
    for ((i=0; i<600; i++)); do
        kill -0 "$pid" 2>/dev/null || die "Node exited, see $dir/node.log"
        if [[ $(listener) == "$pid" ]] && curl -fs --max-time 3 "$url/~meta@1.0/info" >/dev/null; then break; fi
        sleep 1
    done
    [[ $i -lt 600 ]] || die "Node failed to start, see $dir/node.log"
}
