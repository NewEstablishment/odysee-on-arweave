#!/usr/bin/env bash
# Deploy the Odysee-on-HyperBEAM beta on one host: the node, Meilisearch and
# the upload search worker on loopback, Caddy in front with HTTPS.
# deploy/README.md is the runbook.
#
#   sudo deploy/beta.sh --name NAME --index-file FILE all
#   sudo deploy/beta.sh [options] STAGE...
#
# Stages, in the order `all` runs them. Each is safe to run again.
#   toolchain  install the pinned tools under PREFIX/toolchain
#   fetch      get --ref from --repo into PREFIX/app
#   build      fetch the dependencies, apply the kernel patches, compile
#   config     write the node's config for this host
#   index      load the search index from --index-file
#   services   start Meilisearch, the node and the upload search worker
#   ui         build the UI against the node and publish it to the node
#   caddy      put Caddy in front on ports 80 and 443 with HTTPS for --name
#   check      test the deployment with real requests
# Not part of `all`:
#   status     what is deployed and what is running
#   stop       stop the node and the worker
#   stop-all   stop everything this script started
#
# Options:
#   --name NAME        public DNS name of this host (see README.md, "HTTPS")
#   --index-file FILE  Meilisearch dump to load
#   --ref REF          branch, tag or commit to deploy (default: the commit
#                      checked out in --repo)
#   --repo PATH|URL    repository to deploy from (default: the one this script
#                      is in)
#   --prefix DIR       where everything goes (default /opt/odysee)
#   --node-port N      loopback port of the node (default 8734)
#   --meili-port N     loopback port of Meilisearch (default 7700)
#   --acme-email ADDR  contact address for the certificate authority
#   --republish        build and publish the UI again for the same commit
#   --local            run as the calling user, with no service user, systemd
#                      or Caddy: the tools come from PATH and the processes
#                      run in the background. For trying the script on a
#                      development machine. Needs --prefix and both ports.
#
# --name, the ports and --acme-email are remembered in PREFIX/state/settings.

set -euo pipefail

# Pinned tools. A SHA-256 is of the file at the URL above it.
OTP_VERSION=28.5
OTP_URL=https://github.com/erlang/otp/releases/download/OTP-28.5/otp_src_28.5.tar.gz
OTP_SHA256=2c7e8ca23e6864eb20eff5d44738bfa123aed8cd21ed6d98e533d751eee28d9c
REBAR3_VERSION=3.27.0
REBAR3_URL=https://github.com/erlang/rebar3/releases/download/3.27.0/rebar3
REBAR3_SHA256=af85aab41f9fd74bdd6341ebdf6fe9c88077aab9f8eac82371583fa02f2b0bdf
RUST_VERSION=1.95.0
RUST_URL=https://static.rust-lang.org/dist/rust-1.95.0-x86_64-unknown-linux-gnu.tar.xz
RUST_SHA256=2e0338f18ecbaa4a0f631b9e80e8b8e26bb6fe77dd5454fba8a70cf96c1e84a1
NODE_VERSION=22.22.3
NODE_DIST=https://nodejs.org/dist/v22.22.3
NODE_SHA256_LINUX_X64=2e5d13569282d016861fae7c8f935e741693c269101a5bebcf761a5376d1f99f
NODE_SHA256_DARWIN_ARM64=753c1629e168cc788ccc46ab61e0b35549fce08c07f82fcd3bb0d41f7fb01e7b
PNPM_VERSION=10.33.0
PNPM_URL=https://registry.npmjs.org/pnpm/-/pnpm-10.33.0.tgz
PNPM_SHA256=bfcc1bcbad279b13a516c446a75b3c58b6904b45d57a1951411015e50b751a80
MEILI_VERSION=1.60.1
MEILI_URL=https://github.com/meilisearch/meilisearch/releases/download/v1.60.1/meilisearch-linux-amd64
MEILI_SHA256=26c0be1309175050ce9b4d86b0f7653575af77595c1c4504a9892c1d1ecf7a27
CADDY_VERSION=2.11.9
CADDY_URL=https://github.com/caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_linux_amd64.tar.gz
CADDY_SHA256=5b8cb7faf8726a2028ad96a66e54e6e81e8f361bc6175e5d22bbd997cc5177fb

APT_PACKAGES="ca-certificates curl git jq xz-utils iproute2 build-essential cmake pkg-config libssl-dev libncurses-dev"

APP_USER=odysee
# Meilisearch API keys are HMAC-SHA256(master key, uid). The uids are not secret.
NODE_KEY_UID=bcc097e2-33f9-4cdd-b245-ae8aa3d3ebcd
NODE_KEY_ACTIONS='["search","documents.add"]'
WORKER_KEY_UID=451ab2ab-c752-42f5-8a2d-4877155f779d
WORKER_KEY_ACTIONS='["documents.add","documents.delete","documents.get","settings.get","settings.update","tasks.get"]'

log() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*"; }
warn() { printf '%s WARNING: %s\n' "$(date +%H:%M:%S)" "$*" >&2; }
die() { printf '%s ERROR: %s\n' "$(date +%H:%M:%S)" "$*" >&2; exit 1; }
usage() { sed -n '2,/^$/p' "$0" | sed -e 's/^# \{0,1\}//' -e '$d'; }

# --- options ---------------------------------------------------------------

LOCAL=0 REPUBLISH=0
PREFIX='' NAME='' REF='' REPO='' INDEX_FILE='' NODE_PORT='' MEILI_PORT='' ACME_EMAIL=''
STAGES=''
while [ $# -gt 0 ]; do
    case "$1" in
        --local) LOCAL=1 ;;
        --republish) REPUBLISH=1 ;;
        --prefix|--name|--ref|--repo|--index-file|--node-port|--meili-port|--acme-email)
            [ $# -ge 2 ] || die "$1 needs a value"
            case "$1" in
                --prefix) PREFIX=$2 ;;
                --name) NAME=$2 ;;
                --ref) REF=$2 ;;
                --repo) REPO=$2 ;;
                --index-file) INDEX_FILE=$2 ;;
                --node-port) NODE_PORT=$2 ;;
                --meili-port) MEILI_PORT=$2 ;;
                --acme-email) ACME_EMAIL=$2 ;;
            esac
            shift ;;
        -h|--help) usage; exit 0 ;;
        -*) die "unknown option $1 (see --help)" ;;
        all|toolchain|fetch|build|config|index|services|ui|caddy|check|status|stop|stop-all)
            STAGES="$STAGES $1" ;;
        *) die "unknown stage $1 (see --help)" ;;
    esac
    shift
done
[ -n "$STAGES" ] || { usage; exit 2; }

OS=$(uname -s)
ARCH=$(uname -m)
if [ "$LOCAL" = 1 ]; then
    [ -n "$PREFIX" ] || die "--local needs --prefix"
    [ "$(id -u)" != 0 ] || die "--local is for an ordinary user, not root"
else
    [ "$OS" = Linux ] && [ "$ARCH" = x86_64 ] ||
        die "a deployment needs Linux on x86_64 (this is $OS on $ARCH); --local runs the portable stages"
    command -v apt-get >/dev/null || die "a deployment needs Debian or Ubuntu (no apt-get here)"
    [ "$(id -u)" = 0 ] || die "run with sudo"
    [ -n "$PREFIX" ] || PREFIX=/opt/odysee
fi
# The prefix goes into launchers, units and the Caddyfile unquoted.
[[ $PREFIX =~ ^/[A-Za-z0-9._/-]+$ ]] || die "--prefix must be an absolute path of letters, digits, . _ - and /"
mkdir -p "$PREFIX"
PREFIX=$(cd "$PREFIX" && pwd -P)
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd -P)
# Keys are written under the prefix: never inside the repository.
case "$PREFIX/" in
    "${SCRIPT_DIR%/*}"/*)
        rmdir "$PREFIX" 2>/dev/null || true
        die "--prefix must be outside the repository"
        ;;
esac

# The service user may be unable to enter the directory this was started in:
# everything runs from /, so the paths given must not depend on it.
case "$INDEX_FILE" in ''|/*) ;; *) INDEX_FILE=$PWD/$INDEX_FILE ;; esac
if [ -d "$REPO" ]; then REPO=$(cd "$REPO" && pwd -P); fi
cd /

APP=$PREFIX/app
ETC=$PREFIX/etc
STATE=$PREFIX/state
TOOLS=$PREFIX/toolchain
WORK=$TOOLS/.work
DB=$PREFIX/data/meili/data.ms

# Settings from an earlier run are the defaults of this one.
saved() { if [ -f "$STATE/settings" ]; then sed -n "s/^$1=//p" "$STATE/settings" | tail -1; fi; }
[ -n "$NAME" ] || NAME=$(saved NAME)
[ -n "$NODE_PORT" ] || NODE_PORT=$(saved NODE_PORT)
[ -n "$MEILI_PORT" ] || MEILI_PORT=$(saved MEILI_PORT)
[ -n "$ACME_EMAIL" ] || ACME_EMAIL=$(saved ACME_EMAIL)
if [ "$LOCAL" = 1 ]; then
    [ -n "$NODE_PORT" ] && [ -n "$MEILI_PORT" ] || die "--local needs --node-port and --meili-port"
else
    [ -n "$NODE_PORT" ] || NODE_PORT=8734
    [ -n "$MEILI_PORT" ] || MEILI_PORT=7700
fi
is_port() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }
is_port "$NODE_PORT" || die "--node-port: not a port: $NODE_PORT"
is_port "$MEILI_PORT" || die "--meili-port: not a port: $MEILI_PORT"
[ "$NODE_PORT" != "$MEILI_PORT" ] || die "the node and Meilisearch need different ports"
if [ -n "$NAME" ]; then
    [[ $NAME =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "--name: not a host name: $NAME"
fi
if [ -n "$ACME_EMAIL" ]; then
    [[ $ACME_EMAIL =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]] || die "--acme-email: not an address: $ACME_EMAIL"
fi
name_is_ip() { [[ $NAME =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; }

NODE_URL=http://127.0.0.1:$NODE_PORT
MEILI_API=http://127.0.0.1:$MEILI_PORT
NODE_DIR=$TOOLS/node-v$NODE_VERSION

# --- the service user -------------------------------------------------------
#
# On a host, root runs this script and everything else runs as the service
# user. Root writes only where that user cannot (PREFIX/bin, etc, state,
# toolchain), and never runs git or anything else from the checkout itself.

if [ "$LOCAL" = 1 ]; then
    TOOL_PATH=$NODE_DIR/bin:$PATH
else
    TOOL_PATH=$TOOLS/otp-$OTP_VERSION/bin:$TOOLS/rust-$RUST_VERSION/bin:$NODE_DIR/bin:$TOOLS/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
fi
if [ "$OS" = Darwin ]; then UTF8=en_US.UTF-8; else UTF8=C.UTF-8; fi

# Run a command as the service user, with the deployment's environment only.
# "${AS_APP[@]}" COMMAND & starts COMMAND itself in the background, so $! is
# its pid.
AS_APP=(env -i HOME="$PREFIX/home" TMPDIR="$PREFIX/tmp" PATH="$TOOL_PATH" LANG="$UTF8")
[ "$LOCAL" = 1 ] || AS_APP=(setpriv --reuid="$APP_USER" --regid="$APP_USER" --init-groups -- "${AS_APP[@]}")
as_app() { "${AS_APP[@]}" "$@"; }
# The same, in a directory.
as_app_in() {
    local dir=$1
    shift
    as_app bash -c 'cd "$1" && shift && exec "$@"' bash "$dir" "$@"
}

sha256_of() { # FILE, or - for stdin
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
    else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
# Download a pinned file and refuse it unless its SHA-256 matches.
fetch_verified() {
    local url=$1 sha=$2 out=$3 got
    curl -fsSL --retry 3 -o "$out" "$url" || die "download failed: $url"
    got=$(sha256_of "$out")
    [ "$got" = "$sha" ] || { rm -f "$out"; die "checksum mismatch for $url: got $got, pinned $sha"; }
}

# Write stdin to a file the service user may read and nobody else.
install_private() {
    local path=$1 tmp
    tmp=$(mktemp "$path.XXXXXX")
    cat > "$tmp"
    if [ "$LOCAL" = 1 ]; then chmod 600 "$tmp"; else chown root:"$APP_USER" "$tmp"; chmod 640 "$tmp"; fi
    mv -f "$tmp" "$path"
}
# Write stdin to a file anyone may read.
install_public() {
    local path=$1 mode=$2 tmp
    tmp=$(mktemp "$path.XXXXXX")
    cat > "$tmp"
    chmod "$mode" "$tmp"
    mv -f "$tmp" "$path"
}

ensure_dirs() {
    local d
    if [ "$LOCAL" = 1 ]; then
        mkdir -p "$PREFIX"
        chmod 700 "$PREFIX"
        for d in app bin etc state toolchain toolchain/bin home tmp run log data data/meili; do
            mkdir -p "$PREFIX/$d"
        done
    else
        id -u "$APP_USER" >/dev/null 2>&1 ||
            useradd --system --user-group --home-dir "$PREFIX/home" --no-create-home \
                --shell /usr/sbin/nologin "$APP_USER"
        install -d -m 755 -o root -g root "$PREFIX" "$PREFIX/bin" "$STATE" "$TOOLS" "$TOOLS/bin"
        install -d -m 750 -o root -g "$APP_USER" "$ETC"
        install -d -m 750 -o "$APP_USER" -g "$APP_USER" "$APP"
        for d in home tmp run data data/meili data/caddy; do
            install -d -m 700 -o "$APP_USER" -g "$APP_USER" "$PREFIX/$d"
        done
    fi
}

save_settings() {
    {
        printf 'NAME=%s\n' "$NAME"
        printf 'NODE_PORT=%s\n' "$NODE_PORT"
        printf 'MEILI_PORT=%s\n' "$MEILI_PORT"
        printf 'ACME_EMAIL=%s\n' "$ACME_EMAIL"
    } | install_public "$STATE/settings" 644
}

# --- small helpers ---------------------------------------------------------

# The listeners on a TCP port, one per line; nothing when the port is free.
listeners() {
    if [ "$OS" = Linux ]; then ss -H -ltn "sport = :$1" 2>/dev/null || true
    else lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | tail -n +2 || true; fi
}
http_code() { curl -s -o /dev/null -m "${2:-20}" -w '%{http_code}' "$1" 2>/dev/null || true; }
wait_http() { # URL SECONDS WHAT
    local url=$1 limit=$2 what=$3 t=0
    until [ "$(http_code "$url" 5)" = 200 ]; do
        [ "$t" -lt "$limit" ] || die "$what did not answer at $url within ${limit}s"
        sleep 2
        t=$((t + 2))
    done
}

master_key() { sed -n 's/^MEILI_MASTER_KEY=//p' "$ETC/meilisearch.env"; }
ensure_master_key() {
    [ -s "$ETC/meilisearch.env" ] && return 0
    printf 'MEILI_MASTER_KEY=%s\n' "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')" |
        install_private "$ETC/meilisearch.env"
    log "generated a Meilisearch master key in $ETC/meilisearch.env"
}
# The API key Meilisearch derives for a key uid. The master key is passed in
# the environment, never on a command line.
derived_key() {
    MASTER=$(master_key) "$NODE_DIR/bin/node" -e '
        const { createHmac } = require("node:crypto");
        process.stdout.write(createHmac("sha256", process.env.MASTER).update(process.argv[1]).digest("hex"));
    ' "$1"
}
# A request to Meilisearch with the master key, which curl reads from its
# input. Prints the body, then the status on a line of its own.
meili() { # METHOD PATH [JSON]
    local method=$1 path=$2
    if [ $# -ge 3 ]; then
        printf 'header = "Authorization: Bearer %s"\n' "$(master_key)" |
            curl -s -m 60 -K - -X "$method" -H 'content-type: application/json' -d "$3" \
                -w '\n%{http_code}\n' "$MEILI_API$path"
    else
        printf 'header = "Authorization: Bearer %s"\n' "$(master_key)" |
            curl -s -m 60 -K - -X "$method" -w '\n%{http_code}\n' "$MEILI_API$path"
    fi
}
meili_json() { meili "$@" | sed '$d'; }
meili_wait_task() {
    local uid=$1 status t=0
    while :; do
        status=$(meili_json GET "/tasks/$uid" | jq -r '.status // empty')
        case "$status" in
            succeeded) return 0 ;;
            failed|canceled) return 1 ;;
        esac
        [ "$t" -lt 600 ] || return 1
        sleep 1
        t=$((t + 1))
    done
}
search_index() { jq -r '."search-index" // "hyperbeam_messages"' "$APP/config.json"; }

# Register one of the two API keys, or check that it is as it should be.
ensure_search_key() { # UID NAME ACTIONS
    local uid=$1 name=$2 actions=$3 index want body out code
    index=$(search_index)
    want=$(derived_key "$uid")
    body=$(jq -cn --arg uid "$uid" --arg name "$name" --arg index "$index" --argjson actions "$actions" \
        '{uid: $uid, name: $name, actions: $actions, indexes: [$index], expiresAt: null}')
    out=$(meili GET "/keys/$uid")
    code=$(printf '%s\n' "$out" | tail -1)
    if [ "$code" = 200 ]; then
        if printf '%s\n' "$out" | sed '$d' |
            jq -e --arg index "$index" --argjson actions "$actions" \
                '(.actions | sort) == ($actions | sort) and .indexes == [$index]' >/dev/null; then
            return 0
        fi
        meili DELETE "/keys/$uid" >/dev/null
    fi
    out=$(meili POST /keys "$body")
    code=$(printf '%s\n' "$out" | tail -1)
    [ "$code" = 201 ] || die "Meilisearch refused the API key $name ($code)"
    [ "$(printf '%s\n' "$out" | sed '$d' | jq -r .key)" = "$want" ] ||
        die "Meilisearch gave the key $name a value this script did not expect"
}
ensure_search_keys() {
    ensure_search_key "$NODE_KEY_UID" odysee-node "$NODE_KEY_ACTIONS"
    ensure_search_key "$WORKER_KEY_UID" odysee-search-worker "$WORKER_KEY_ACTIONS"
}

# --- processes: systemd on a host, background processes with --local --------

unit_of() {
    case "$1" in
        meilisearch) echo odysee-meilisearch ;;
        node) echo odysee-node ;;
        worker) echo odysee-search-worker ;;
        caddy) echo odysee-caddy ;;
    esac
}
unit_file() { echo "/etc/systemd/system/$(unit_of "$1").service"; }
# With --local a process is ours when its pid file names it and it runs in
# this prefix.
local_pid() {
    local pid cwd
    pid=$(cat "$PREFIX/run/$1.pid" 2>/dev/null) || return 1
    kill -0 "$pid" 2>/dev/null || return 1
    if [ -e "/proc/$pid/cwd" ]; then cwd=$(readlink "/proc/$pid/cwd")
    else cwd=$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'); fi
    case "$cwd" in "$PREFIX"/*) echo "$pid" ;; *) return 1 ;; esac
}
svc_active() {
    if [ "$LOCAL" = 1 ]; then local_pid "$1" >/dev/null
    else systemctl is-active --quiet "$(unit_of "$1")"; fi
}
svc_start() {
    if svc_active "$1"; then return 0; fi
    if [ "$LOCAL" = 1 ]; then
        "${AS_APP[@]}" nohup "$PREFIX/bin/run-$1" >> "$PREFIX/log/$1.log" 2>&1 < /dev/null &
        echo $! > "$PREFIX/run/$1.pid"
    else
        systemctl start "$(unit_of "$1")"
    fi
}
svc_stop() {
    local pid t=0
    if [ "$LOCAL" = 1 ]; then
        pid=$(local_pid "$1") || return 0
        kill "$pid" 2>/dev/null || true
        while kill -0 "$pid" 2>/dev/null; do
            [ "$t" -lt 30 ] || { kill -9 "$pid" 2>/dev/null || true; break; }
            sleep 1
            t=$((t + 1))
        done
        rm -f "$PREFIX/run/$1.pid"
    elif systemctl cat "$(unit_of "$1")" >/dev/null 2>&1; then
        systemctl stop "$(unit_of "$1")"
    fi
}

# A launcher is the one command that starts a service: systemd runs it on a
# host, and --local runs it in the background. Its body comes on stdin.
write_launcher() {
    {
        printf '#!/usr/bin/env bash\n# Written by deploy/beta.sh.\nset -euo pipefail\numask 077\n'
        printf 'export HOME=%q TMPDIR=%q PATH=%q LANG=%q\n' "$PREFIX/home" "$PREFIX/tmp" "$TOOL_PATH" "$UTF8"
        cat
    } | install_public "$PREFIX/bin/run-$1" 755
}
write_unit() { # SERVICE DESCRIPTION AFTER [EXTRA]
    {
        printf '# Written by deploy/beta.sh.\n[Unit]\nDescription=%s\n' "$2"
        printf 'After=network-online.target %s\nWants=network-online.target %s\n\n' "$3" "$3"
        printf '[Service]\nUser=%s\nGroup=%s\nExecStart=%s\n' "$APP_USER" "$APP_USER" "$PREFIX/bin/run-$1"
        printf 'Restart=always\nRestartSec=5\nNoNewPrivileges=yes\nLimitNOFILE=65536\n'
        [ -z "${4-}" ] || printf '%s\n' "$4"
        printf '\n[Install]\nWantedBy=multi-user.target\n'
    } | install_public "$(unit_file "$1")" 644
}

meili_launcher() {
    {
        printf 'set -a; . %q; set +a\n' "$ETC/meilisearch.env"
        printf 'cd %q\n' "$PREFIX/data/meili"
        printf 'exec meilisearch --http-addr 127.0.0.1:%s --db-path "${ODYSEE_MEILI_DB:-%s}" \\\n' "$MEILI_PORT" "$DB"
        printf '    --dump-dir %q --snapshot-dir %q \\\n' "$PREFIX/data/meili/dumps" "$PREFIX/data/meili/snapshots"
        printf '    --env production --no-analytics "$@"\n'
    } | write_launcher meilisearch
}
# The node is started as the reference stack starts it: `rebar3 device local`
# in the checkout, with HB_CONFIG naming the config. That command is a shell
# and stops when its input ends, so its input is a FIFO that the process
# itself holds open. The kernel has no option for the address it listens on;
# on Linux the listening socket is bound to the loopback device ("lo", as
# bytes), which takes connections from this host only.
node_launcher() {
    local fifo=$PREFIX/run/node.stdin
    {
        printf 'export HB_CONFIG=%q\n' "$ETC/node.json"
        [ "$OS" != Linux ] ||
            printf '%s\n' "export ERL_FLAGS='-kernel inet_default_listen_options [{bind_to_device,<<108,111>>}]'"
        printf 'cd %q\n' "$APP"
        printf '[ -p %q ] || mkfifo -m 600 %q\n' "$fifo" "$fifo"
        printf 'exec rebar3 device local <>%q\n' "$fifo"
    } | write_launcher node
}
worker_launcher() {
    {
        printf 'set -a; . %q; set +a\n' "$ETC/worker.env"
        printf 'cd %q\n' "$APP"
        printf 'exec node --experimental-strip-types scripts/reindex-node-uploads-to-search.mjs --node-url %s --watch\n' "$NODE_URL"
    } | write_launcher worker
}
caddy_launcher() {
    {
        printf 'cd %q\n' "$PREFIX/data/caddy"
        printf 'exec caddy run --config %q --adapter caddyfile\n' "$ETC/Caddyfile"
    } | write_launcher caddy
}

# --- stages ----------------------------------------------------------------

# The Meilisearch that loads the dump must not outlive a failed run.
LOADER=''
trap '[ -z "$LOADER" ] || kill "$LOADER" 2>/dev/null || true' EXIT

tool_version() {
    case "$1" in
        erl) erl -noshell -eval 'io:put_chars(string:trim(element(2, file:read_file(filename:join([code:root_dir(), "releases", erlang:system_info(otp_release), "OTP_VERSION"]))))), halt().' ;;
        rebar3) rebar3 --version | sed -n 's/^rebar \([0-9.]*\).*/\1/p' ;;
        cargo) cargo --version | cut -d' ' -f2 ;;
        rustc) rustc --version | cut -d' ' -f2 ;;
        node) node --version | sed 's/^v//' ;;
        pnpm) pnpm --version ;;
        meilisearch) meilisearch --version | cut -d' ' -f2 ;;
        caddy) caddy version | sed -n 's/^v\([0-9.]*\).*/\1/p' ;;
    esac 2>/dev/null || true
}
have_tool() { [ "$(PATH=$TOOL_PATH tool_version "$1")" = "$2" ]; }
check_tool() { # TOOL PINNED
    local got
    got=$(PATH=$TOOL_PATH tool_version "$1")
    [ "$got" = "$2" ] || die "$1 is ${got:-missing}; this deployment is pinned to $2"
    log "  $1 $got"
}

install_node() {
    local platform sha
    if [ ! -x "$NODE_DIR/bin/node" ]; then
        case "$OS-$ARCH" in
            Linux-x86_64) platform=linux-x64 sha=$NODE_SHA256_LINUX_X64 ;;
            Darwin-arm64) platform=darwin-arm64 sha=$NODE_SHA256_DARWIN_ARM64 ;;
            *) die "no pinned Node.js for $OS on $ARCH" ;;
        esac
        log "installing Node.js $NODE_VERSION"
        fetch_verified "$NODE_DIST/node-v$NODE_VERSION-$platform.tar.xz" "$sha" "$WORK/node.tar.xz"
        mkdir "$WORK/node"
        tar -xJf "$WORK/node.tar.xz" -C "$WORK/node" --strip-components 1
        rm -rf "$NODE_DIR"
        mv "$WORK/node" "$NODE_DIR"
    fi
    if ! have_tool pnpm "$PNPM_VERSION"; then
        log "installing pnpm $PNPM_VERSION"
        fetch_verified "$PNPM_URL" "$PNPM_SHA256" "$WORK/pnpm.tgz"
        env -i HOME="$WORK" PATH="$NODE_DIR/bin:/usr/bin:/bin" npm_config_cache="$WORK/npm-cache" \
            npm install --global --silent --offline "$WORK/pnpm.tgz"
    fi
}

stage_toolchain() {
    local t
    rm -rf "$WORK"
    mkdir -m 700 "$WORK"
    if [ "$LOCAL" = 1 ]; then
        log "--local: Erlang/OTP, rebar3, Rust and Meilisearch come from PATH; Caddy is not used"
    else
        # needrestart would restart services this script did not install.
        DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 apt-get update -q
        # shellcheck disable=SC2086
        DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 \
            apt-get install -y -q --no-install-recommends $APT_PACKAGES

        if ! have_tool erl "$OTP_VERSION"; then
            log "building Erlang/OTP $OTP_VERSION from source (logs in $WORK)"
            fetch_verified "$OTP_URL" "$OTP_SHA256" "$WORK/otp.tar.gz"
            mkdir "$WORK/otp"
            tar -xzf "$WORK/otp.tar.gz" -C "$WORK/otp" --strip-components 1
            rm -rf "$TOOLS/otp-$OTP_VERSION"
            (
                cd "$WORK/otp" &&
                    ./configure --prefix="$TOOLS/otp-$OTP_VERSION" --without-javac --without-wx --without-odbc \
                        > "$WORK/otp-configure.log" 2>&1 &&
                    make -j"$(nproc)" > "$WORK/otp-make.log" 2>&1 &&
                    make install > "$WORK/otp-install.log" 2>&1
            ) || die "the Erlang/OTP build failed: see $WORK/otp-*.log"
        fi
        if ! have_tool cargo "$RUST_VERSION"; then
            log "installing Rust $RUST_VERSION"
            fetch_verified "$RUST_URL" "$RUST_SHA256" "$WORK/rust.tar.xz"
            mkdir "$WORK/rust"
            tar -xJf "$WORK/rust.tar.xz" -C "$WORK/rust" --strip-components 1
            rm -rf "$TOOLS/rust-$RUST_VERSION"
            "$WORK/rust/install.sh" --prefix="$TOOLS/rust-$RUST_VERSION" --disable-ldconfig \
                --components=rustc,cargo,rust-std-x86_64-unknown-linux-gnu > "$WORK/rust-install.log" 2>&1 ||
                die "the Rust install failed: see $WORK/rust-install.log"
        fi
        if ! have_tool rebar3 "$REBAR3_VERSION"; then
            log "installing rebar3 $REBAR3_VERSION"
            fetch_verified "$REBAR3_URL" "$REBAR3_SHA256" "$WORK/rebar3"
            install -m 755 "$WORK/rebar3" "$TOOLS/bin/rebar3"
        fi
        if ! have_tool meilisearch "$MEILI_VERSION"; then
            log "installing Meilisearch $MEILI_VERSION"
            fetch_verified "$MEILI_URL" "$MEILI_SHA256" "$WORK/meilisearch"
            install -m 755 "$WORK/meilisearch" "$TOOLS/bin/meilisearch"
        fi
        if ! have_tool caddy "$CADDY_VERSION"; then
            log "installing Caddy $CADDY_VERSION"
            fetch_verified "$CADDY_URL" "$CADDY_SHA256" "$WORK/caddy.tar.gz"
            tar -xzf "$WORK/caddy.tar.gz" -C "$WORK" caddy
            install -m 755 "$WORK/caddy" "$TOOLS/bin/caddy"
        fi
    fi
    install_node
    rm -rf "$WORK"
    log "tools:"
    check_tool erl "$OTP_VERSION"
    check_tool rebar3 "$REBAR3_VERSION"
    check_tool cargo "$RUST_VERSION"
    check_tool rustc "$RUST_VERSION"
    check_tool node "$NODE_VERSION"
    check_tool pnpm "$PNPM_VERSION"
    check_tool meilisearch "$MEILI_VERSION"
    [ "$LOCAL" = 1 ] || check_tool caddy "$CADDY_VERSION"
    for t in git curl jq cmake make cc; do
        PATH=$TOOL_PATH command -v "$t" >/dev/null || die "$t is missing"
    done
}

deployed_ref() { cat "$STATE/deployed-ref" 2>/dev/null || true; }

stage_fetch() {
    local src=$REPO ref=$REF sha clash bundle=$STATE/source.bundle
    if [ -z "$src" ]; then
        src=$(git -c safe.directory='*' -C "$SCRIPT_DIR" rev-parse --show-toplevel 2>/dev/null) ||
            die "this script is not in a git checkout: pass --repo"
    fi
    if [ ! -d "$APP/.git" ]; then
        [ -z "$(ls -A "$APP")" ] || die "$APP is not empty and not a checkout made by this script; not touching it"
        as_app git -c init.defaultBranch=deploy -C "$APP" init --quiet
    fi
    if [ -d "$src" ]; then
        # The service user may be unable to read a local repository: root
        # hands it over as a bundle.
        [ -n "$ref" ] || ref=$(git -c safe.directory='*' -C "$src" rev-parse HEAD)
        rm -f "$bundle"
        git -c safe.directory='*' -C "$src" bundle create --quiet "$bundle" --branches --remotes --tags HEAD
        if [ "$LOCAL" != 1 ]; then chown root:"$APP_USER" "$bundle"; chmod 640 "$bundle"; fi
        as_app git -C "$APP" fetch --quiet --force --prune "$bundle" '+refs/*:refs/source/*' HEAD
        rm -f "$bundle"
    else
        [ -n "$ref" ] || die "--repo is a URL: say which branch, tag or commit with --ref"
        as_app git -C "$APP" fetch --quiet --force --prune "$src" \
            '+refs/heads/*:refs/source/heads/*' '+refs/tags/*:refs/source/tags/*'
    fi
    # A branch of the source, a branch of its origin, a tag, or a commit.
    sha=$(as_app git -C "$APP" rev-parse --verify --quiet "refs/source/heads/$ref^{commit}" ||
        as_app git -C "$APP" rev-parse --verify --quiet "refs/source/remotes/origin/$ref^{commit}" ||
        as_app git -C "$APP" rev-parse --verify --quiet "refs/source/tags/$ref^{commit}" ||
        as_app git -C "$APP" rev-parse --verify --quiet "$ref^{commit}") ||
        die "cannot find $ref in $src"
    if [ "$(deployed_ref)" = "$sha" ]; then
        log "$APP is at $sha already"
        return 0
    fi
    # The node keeps its key and its stores in the checkout, untracked. A
    # commit that tracks files there would overwrite them.
    clash=$(as_app git -C "$APP" ls-tree --name-only "$sha" | grep -E '^(hyperbeam-key\.json|cache-.*)$' || true)
    [ -z "$clash" ] || die "$sha tracks $clash, where the node keeps its key and stores: not checking it out"
    if [ -n "$(deployed_ref)" ]; then
        ! svc_active node || die "the node is running: stop it before changing its code ($0 stop)"
        # rebar3 cannot move a patched dependency to another revision: back to
        # the stock kernel first. The build stage applies the patches again.
        if [ -d "$APP/_build/default/lib/hb/src/core" ]; then
            as_app_in "$APP" scripts/kernel-patches.sh revert
        fi
    fi
    # --force discards edits to tracked files. The node's key and stores are
    # untracked and ignored: a checkout does not touch them.
    as_app git -C "$APP" checkout --quiet --force --detach "$sha"
    printf '%s\n' "$sha" | install_public "$STATE/deployed-ref" 644
    log "$APP is at $sha"
}

stage_build() {
    [ -n "$(deployed_ref)" ] || die "nothing fetched yet: run the fetch stage"
    log "fetching the node's dependencies"
    as_app_in "$APP" rebar3 get-deps
    log "applying the kernel patches"
    as_app_in "$APP" scripts/kernel-patches.sh apply
    as_app_in "$APP" scripts/kernel-patches.sh status
    log "compiling the node"
    as_app_in "$APP" rebar3 compile
}

stage_config() {
    local index conf
    [ -f "$APP/config.json" ] || die "no $APP/config.json: run the fetch stage"
    [ -x "$NODE_DIR/bin/node" ] || die "no Node.js: run the toolchain stage"
    [ "$LOCAL" = 1 ] || [ -n "$NAME" ] || die "the node's config needs the public name: pass --name"
    ensure_master_key
    index=$(search_index)
    # The repository's config, with what differs on this host. `node-host`
    # keeps the name device from taking the first label of the public name for
    # a name to resolve. `http-trusted-proxies` makes the node take the
    # caller's address from the X-Real-IP that Caddy sets, so its rate limit
    # counts each visitor and not Caddy.
    conf=$(NODE_SEARCH_KEY=$(derived_key "$NODE_KEY_UID") jq \
        --argjson port "$NODE_PORT" --arg meili "$MEILI_API" --arg name "$NAME" '
        .port = $port
        | ."search-backend-url" = $meili
        | ."search-api-key" = $ENV.NODE_SEARCH_KEY
        | if $name == "" then . else ."node-host" = $name | ."http-trusted-proxies" = ["127.0.0.1"] end
    ' "$APP/config.json")
    printf '%s\n' "$conf" | install_private "$ETC/node.json"
    {
        printf 'MEILI_URL=%s\n' "$MEILI_API"
        printf 'MEILI_INDEX=%s\n' "$index"
        printf 'ODYSEE_SEARCH_API_KEY=%s\n' "$(derived_key "$WORKER_KEY_UID")"
    } | install_private "$ETC/worker.env"
    log "wrote $ETC/node.json (port $NODE_PORT, search index $index${NAME:+, name $NAME})"
    if jq -e '."relay-block-internal" == false and ((."relay-allowed-hosts" // []) | any(. == "127.0.0.1" or . == "localhost"))' \
        "$ETC/node.json" >/dev/null; then
        warn "this commit's config lets any caller use the node's relay to reach 127.0.0.1 (relay-allowed-hosts)"
    fi
}

stage_index() {
    local index copy=$PREFIX/data/meili/load.dump load_log=$PREFIX/data/meili/load.log pid t=0 before after task
    [ -f "$APP/config.json" ] || die "no $APP/config.json: run the fetch stage"
    index=$(search_index)
    if [ -e "$DB" ]; then
        log "a search database is at $DB already: leaving it as it is"
        return 0
    fi
    [ -n "$INDEX_FILE" ] || die "no search database yet: pass --index-file with the Meilisearch dump"
    [ -f "$INDEX_FILE" ] || die "--index-file: no such file: $INDEX_FILE"
    case "$INDEX_FILE" in *.dump) ;; *) die "--index-file must be a Meilisearch dump (.dump)" ;; esac
    [ -x "$NODE_DIR/bin/node" ] || die "no Node.js: run the toolchain stage"
    [ -z "$(listeners "$MEILI_PORT")" ] || die "port $MEILI_PORT is in use: $(listeners "$MEILI_PORT")"
    ensure_master_key
    meili_launcher

    # Load into a directory of its own, and give it its name only when it is
    # whole: an interrupted load leaves nothing that looks like a database.
    as_app rm -rf "$DB.loading" "$copy"
    as_app bash -c 'cat > "$1"' bash "$copy" < "$INDEX_FILE"
    log "loading $INDEX_FILE ($(($(wc -c < "$INDEX_FILE") / 1048576)) MiB) into Meilisearch $MEILI_VERSION"
    "${AS_APP[@]}" bash -c 'export ODYSEE_MEILI_DB=$1; exec "$2" --import-dump "$3" > "$4" 2>&1 < /dev/null' \
        bash "$DB.loading" "$PREFIX/bin/run-meilisearch" "$copy" "$load_log" &
    pid=$!
    LOADER=$pid
    # Meilisearch answers only when the whole dump is indexed.
    until [ "$(http_code "$MEILI_API/health" 5)" = 200 ]; do
        kill -0 "$pid" 2>/dev/null || die "Meilisearch stopped while loading the dump: see $load_log"
        sleep 2
        t=$((t + 2))
        [ $((t % 60)) != 0 ] || log "  still loading (${t}s)"
    done
    log "loaded in ${t}s"

    before=$(meili_json GET "/indexes/$index/stats" | jq -r '.numberOfDocuments // 0')
    [ "$before" != 0 ] || die "the dump has no documents in the index $index"
    # The node the index was copied from also indexed messages and uploads of
    # its own store, which this node does not have. The importer's documents
    # all carry source_system and none is an upload; those others go.
    task=$(meili_json POST "/indexes/$index/documents/delete" \
        '{"filter":"source_system NOT EXISTS OR schema = \"odysee-upload@1.0\""}' | jq -r '.taskUid // empty')
    if [ -n "$task" ] && meili_wait_task "$task"; then
        after=$(meili_json GET "/indexes/$index/stats" | jq -r '.numberOfDocuments')
        log "$after documents in $index ($((before - after)) that the source node wrote from its own store removed)"
    else
        warn "could not remove the source node's own documents from $index; all $before documents kept"
    fi
    ensure_search_keys

    kill "$pid"
    wait "$pid" 2>/dev/null || true
    LOADER=''
    as_app rm -f "$copy"
    as_app mv "$DB.loading" "$DB"
    log "the search database is at $DB"
}

# Start a service. One that runs already is restarted only when a file it
# reads at its start (launcher, unit, config) has changed since this script
# last started it. Fails when one of its ports belongs to something else.
bring_up() { # SERVICE CONFIG [PORT...]
    local svc=$1 conf=$2 port sum
    shift 2
    if [ "$LOCAL" = 1 ]; then sum=$(cat "$PREFIX/bin/run-$svc" "$conf" | sha256_of -)
    else sum=$(cat "$PREFIX/bin/run-$svc" "$conf" "$(unit_file "$svc")" | sha256_of -); fi
    if svc_active "$svc" && [ "$sum" != "$(cat "$STATE/started-$svc" 2>/dev/null)" ]; then svc_stop "$svc"; fi
    if ! svc_active "$svc"; then
        for port in "$@"; do
            [ -z "$(listeners "$port")" ] ||
                die "port $port is in use by something this script did not start: $(listeners "$port")"
        done
        svc_start "$svc"
    fi
    printf '%s\n' "$sum" | install_public "$STATE/started-$svc" 644
}

stage_services() {
    local listening
    [ -f "$ETC/node.json" ] || die "no node config: run the config stage"
    [ -e "$DB" ] || die "no search database: run the index stage"
    [ -d "$APP/_build/default/lib/hb/ebin" ] || die "the node is not built: run the build stage"
    if [ "$OS" = Linux ]; then
        # An unprivileged process may bind a socket to a device from Linux 5.7.
        [ "$(printf '%s\n' 5.7 "$(uname -r)" | sort -V | head -1)" = 5.7 ] ||
            die "Linux $(uname -r) is older than 5.7, which the loopback-only node needs"
    fi

    meili_launcher
    node_launcher
    worker_launcher
    if [ "$LOCAL" != 1 ]; then
        write_unit meilisearch "Odysee beta: Meilisearch on 127.0.0.1:$MEILI_PORT" ""
        write_unit node "Odysee beta: HyperBEAM node on 127.0.0.1:$NODE_PORT" odysee-meilisearch.service
        write_unit worker "Odysee beta: upload search worker" "odysee-node.service odysee-meilisearch.service"
        systemctl daemon-reload
        systemctl enable --quiet odysee-meilisearch odysee-node odysee-search-worker
    fi

    bring_up meilisearch "$ETC/meilisearch.env" "$MEILI_PORT"
    wait_http "$MEILI_API/health" 120 Meilisearch
    ensure_search_keys
    log "Meilisearch is up on 127.0.0.1:$MEILI_PORT"

    bring_up node "$ETC/node.json" "$NODE_PORT"
    log "waiting for the node on 127.0.0.1:$NODE_PORT"
    wait_http "$NODE_URL/~meta@1.0/info" 900 "the node"
    if [ "$OS" = Linux ]; then
        listening=$(listeners "$NODE_PORT" | awk '{print $4}')
        case "$listening" in
            127.0.0.1:*|*%lo:*) ;;
            *)
                svc_stop node
                [ "$LOCAL" = 1 ] || systemctl disable --quiet odysee-node
                die "the node was listening on $listening, not on loopback only: stopped it"
                ;;
        esac
    fi
    log "the node is up"

    bring_up worker "$ETC/worker.env"
    sleep 3
    svc_active worker || die "the upload search worker did not stay up: see its log"
    log "the upload search worker is up"
}

manifest_id() { cat "$STATE/manifest-id" 2>/dev/null || true; }
public_url() { if [ -n "$NAME" ] && [ "$LOCAL" != 1 ]; then echo "https://$NAME"; else echo "$NODE_URL"; fi; }

stage_ui() {
    local id out ids script plan
    [ -n "$(deployed_ref)" ] || die "nothing fetched yet: run the fetch stage"
    [ "$(http_code "$NODE_URL/~meta@1.0/info")" = 200 ] ||
        die "the node is not answering on $NODE_URL: run the services stage"
    id=$(manifest_id)
    if [ "$REPUBLISH" != 1 ] && [ -n "$id" ] && [ "$(cat "$STATE/manifest-ref" 2>/dev/null)" = "$(deployed_ref)" ] &&
        [ "$(http_code "$NODE_URL/$id/")" = 200 ]; then
        log "the UI of $(deployed_ref) is published already (--republish builds it again)"
    else
        log "installing the UI's dependencies"
        # The UI's lockfile names a public GitHub repository by its SSH
        # address, which only a GitHub key can fetch. The service user has
        # none: its git fetches GitHub over HTTPS.
        as_app git config --global url.https://github.com/.insteadOf git@github.com:
        as_app_in "$APP/odysee-frontend" pnpm install --frozen-lockfile
        log "storing the homepage inputs on $NODE_URL"
        ids=$(as_app_in "$APP" scripts/load-homepage.sh "$PREFIX/run/node.stdin")
        read -r script plan <<< "$ids"
        log "building the UI"
        as_app_in "$APP/odysee-frontend" env HOMEPAGE_SCRIPT_ID="$script" HOMEPAGE_PLAN_ID="$plan" pnpm run build:manifest
        log "publishing the UI to the node"
        out=$(as_app_in "$APP/odysee-frontend" node build/static-manifest.mjs --node "$NODE_URL")
        id=$(printf '%s\n' "$out" | sed -n 's/^Manifest ID: \([A-Za-z0-9_-]\{43\}\)$/\1/p' | head -1)
        [ -n "$id" ] || die "the publisher printed no manifest ID: $out"
        printf '%s\n' "$id" | install_public "$STATE/manifest-id" 644
        printf '%s\n' "$ids" | install_public "$STATE/homepage-ids" 644
        deployed_ref | install_public "$STATE/manifest-ref" 644
    fi
    # Caddy sends / to the current manifest.
    if [ "$LOCAL" != 1 ] && [ -f "$ETC/Caddyfile" ]; then stage_caddy; fi
    log "the application is at $(public_url)/$id/"
}

caddyfile() {
    local id
    id=$(manifest_id)
    printf '# Written by deploy/beta.sh.\n{\n\tadmin off\n'
    printf '\tstorage file_system {\n\t\troot %s\n\t}\n' "$PREFIX/data/caddy"
    printf '\tservers {\n\t\tprotocols h1 h2\n\t}\n'
    [ -z "$ACME_EMAIL" ] || printf '\temail %s\n' "$ACME_EMAIL"
    ! name_is_ip || printf '\tskip_install_trust\n'
    printf '}\n\n%s {\n' "$NAME"
    # No public authority signs a bare address without more setup: Caddy signs
    # it itself, and browsers warn.
    ! name_is_ip || printf '\ttls internal\n'
    [ -z "$id" ] || printf '\t@root path /\n\tredir @root /%s/ 302\n' "$id"
    printf '\treverse_proxy 127.0.0.1:%s {\n\t\theader_up X-Real-IP {remote_host}\n\t}\n}\n' "$NODE_PORT"
}

stage_caddy() {
    if [ "$LOCAL" = 1 ]; then
        log "--local: no Caddy. The node serves the application at $NODE_URL/$(manifest_id)/"
        return 0
    fi
    [ -n "$NAME" ] || die "Caddy needs the public name: pass --name"
    [ -x "$TOOLS/bin/caddy" ] || die "no Caddy: run the toolchain stage"
    caddyfile | install_public "$ETC/Caddyfile.new" 644
    as_app "$TOOLS/bin/caddy" validate --config "$ETC/Caddyfile.new" --adapter caddyfile >/dev/null 2>&1 ||
        die "Caddy rejects $ETC/Caddyfile.new: $TOOLS/bin/caddy validate --config $ETC/Caddyfile.new --adapter caddyfile"
    mv -f "$ETC/Caddyfile.new" "$ETC/Caddyfile"
    caddy_launcher
    write_unit caddy "Odysee beta: Caddy, HTTPS for $NAME" odysee-node.service \
        "AmbientCapabilities=CAP_NET_BIND_SERVICE"
    systemctl daemon-reload
    systemctl enable --quiet odysee-caddy
    bring_up caddy "$ETC/Caddyfile" 80 443
    sleep 3
    svc_active caddy || die "Caddy did not stay up: journalctl -u odysee-caddy"
    log "Caddy is up for https://$NAME (a first certificate can take a minute: journalctl -u odysee-caddy)"
}

FAILED=0
ok() { log "  ok    $*"; }
bad() { log "  FAIL  $*"; FAILED=$((FAILED + 1)); }
# Ask for a client wallet, then sign and store one small test message.
write_probe() { # BASE-URL [CURL-OPTIONS]
    local base=$1 headers cookie
    shift
    headers=$(curl -fsS -m 30 -o /dev/null -D - "$@" "$base/~secret@1.0/generate?persist=client") || return 1
    grep -qi '^set-cookie: wallet-.*; *secure' <<<"$headers" || return 1
    cookie=$(awk 'tolower($1)=="set-cookie:" {sub(/;.*/, "", $2); printf "%s%s",sep,$2; sep="; "}' <<<"$headers")
    curl -fsS -m 30 "$@" -H @- -H 'accept: application/json' -H 'content-type: application/json' \
        --data '{"payload":{"body":"deploy/beta.sh check"}}' \
        "$base/~message@1.0/commit&message-subject=payload&commitment-device=secret@1.0&cache-control=no-cache,store/id&committers=all" \
        <<<"cookie: $cookie" | jq -e '.body | test("^[A-Za-z0-9_-]{43}$")' >/dev/null
}

check_homepage() {
    local script plan hour headers
    read -r script plan < "$STATE/homepage-ids" || return 1
    hour=$(( $(date +%s) / 3600 ))
    headers=$(curl -fsS -m 600 -D - -o /dev/null -H 'accept: application/x.ao.httpsig' \
        "$NODE_URL/($script~lua@5.3a/homepage&language=en&hour+integer=$hour)" | tr -d '\r') || return 1
    grep -Fqx "plan: $plan" <<< "$headers" &&
        grep -Fqx "epoch-hour: $hour" <<< "$headers" &&
        grep -Fqx "complete: true" <<< "$headers"
}

stage_check() {
    local index id docs hits first code page s line addr port via seen=0
    index=$(search_index)
    id=$(manifest_id)

    docs=$(meili_json GET "/indexes/$index/stats" | jq -r '.numberOfDocuments // 0' 2>/dev/null || true)
    if [ "${docs:-0}" -gt 0 ]; then ok "Meilisearch: $docs documents in $index"
    else bad "Meilisearch: no documents in $index"; fi
    code=$(http_code "$MEILI_API/indexes")
    if [ "$code" = 401 ]; then ok "Meilisearch refuses a request that has no key"
    else bad "Meilisearch answered $code to a request that has no key"; fi

    code=$(http_code "$NODE_URL/~meta@1.0/info")
    if [ "$code" = 200 ]; then ok "node: /~meta@1.0/info 200"; else bad "node: /~meta@1.0/info $code"; fi

    hits=$(curl -s -m 30 -X POST "$NODE_URL/~search@1.0/query" -H 'accept: application/json' \
        -H 'content-type: application/json' -d '{"q":"bitcoin","limit":5}' || true)
    first=$(printf '%s' "$hits" | jq -r '."1" // empty' 2>/dev/null || true)
    if [ -n "$first" ]; then
        ok "search through the node: \"bitcoin\" gives $(printf '%s' "$hits" | jq '[keys[] | select(test("^[0-9]+$"))] | length') hits, the first $first"
    else
        bad "search through the node gave no hits: $(printf '%s' "$hits" | head -c 200)"
    fi
    # A page of the application's data: the first hit's claim, which the node's
    # stores fetch from the legacy network and verify.
    case "$first" in
        *:*)
            code=$(http_code "$NODE_URL/~cache@1.0/read?read=odysee/outpoint/${first%%:*}/${first##*:}&accept-bundle=true" 60)
            if [ "$code" = 200 ]; then ok "claim $first reads through the node"; else bad "claim $first: $code"; fi
            ;;
    esac

    if [ -z "$id" ]; then
        bad "no UI published: run the ui stage"
    else
        code=$(http_code "$NODE_URL/$id/")
        page=$(curl -s -m 20 "$NODE_URL/$id/" || true)
        case "$code $page" in
            200*__ODYSEE_MANIFEST_PREFIX__*) ok "application index: $NODE_URL/$id/ 200" ;;
            *) bad "application index: $NODE_URL/$id/ $code" ;;
        esac
    fi

    if check_homepage; then ok "homepage: complete for the current hour"
    else bad "homepage: no complete answer for the published inputs"; fi

    if write_probe "$NODE_URL"; then ok "write: signed by the cookie wallet, Secure cookie set"
    else bad "write: wallet setup or signed write failed"; fi

    for s in meilisearch node worker; do
        if svc_active "$s"; then ok "$s is running"; else bad "$s is not running"; fi
    done

    if [ "$LOCAL" = 1 ]; then
        log "  --local: no Caddy, and the node listens as the kernel does by default:"
        listeners "$NODE_PORT" | sed 's/^/    /'
    else
        # Every TCP port the service user listens on must be loopback only,
        # except Caddy's 80 and 443.
        while read -r line; do
            [ -n "$line" ] || continue
            seen=$((seen + 1))
            addr=$(printf '%s' "$line" | awk '{print $4}')
            port=${addr##*:}
            case "$addr" in
                127.0.0.1:*|'[::1]':*|*%lo:*) ok "listener $addr: loopback only" ;;
                *)
                    if [ "$port" = 80 ] || [ "$port" = 443 ]; then ok "listener $addr: Caddy"
                    else bad "listener $addr can be reached from outside"; fi
                    ;;
            esac
        done <<EOF
$(ss -H -ltne | grep -w "uid:$(id -u "$APP_USER")" || true)
EOF
        # The node and Meilisearch at least: fewer means the list is wrong.
        [ "$seen" -ge 2 ] || bad "found only $seen listeners of the service user"
    fi
    if [ "$LOCAL" != 1 ] && [ ! -f "$ETC/Caddyfile" ]; then
        log "  no Caddy on this host: the caddy stage has not run"
    elif [ "$LOCAL" != 1 ]; then
        if svc_active caddy; then ok "caddy is running"; else bad "caddy is not running"; fi
        # Through Caddy, under the public name: a DNS name on this host's
        # loopback, a bare address the way a visitor reaches it.
        if name_is_ip; then via=(-k)
        else via=(--resolve "$NAME:443:127.0.0.1" --resolve "$NAME:80:127.0.0.1"); fi
        code=$(curl -s "${via[@]}" -o /dev/null -m 20 -w '%{http_code}' "https://$NAME/$id/" || true)
        if [ "$code" = 200 ]; then ok "https://$NAME/$id/ 200"
        else bad "https://$NAME/$id/ gave $code (no certificate yet? journalctl -u odysee-caddy)"; fi
        code=$(curl -s "${via[@]}" -o /dev/null -m 20 -w '%{http_code} %{redirect_url}' "https://$NAME/" || true)
        if [ "$code" = "302 https://$NAME/$id/" ]; then ok "https://$NAME/ redirects to the application"
        else bad "https://$NAME/ gave $code"; fi
        if write_probe "https://$NAME" "${via[@]}"; then ok "write through Caddy: signed, sign-in cookie set"
        else bad "write through Caddy: wallet setup or signed write failed"; fi
        code=$(curl -s "${via[@]}" -o /dev/null -m 20 -w '%{http_code}' "http://$NAME/" || true)
        case "$code" in
            301|302|308) ok "http://$NAME/ redirects to HTTPS" ;;
            *) bad "http://$NAME/ gave $code" ;;
        esac
    fi

    [ -z "$id" ] || log "the application is at $(public_url)/$id/"
    [ "$FAILED" = 0 ] || die "$FAILED checks failed"
}

stage_status() {
    local s
    log "prefix $PREFIX, commit $(deployed_ref), UI manifest $(manifest_id)"
    for s in meilisearch node worker caddy; do
        if [ "$LOCAL" = 1 ] && [ "$s" = caddy ]; then continue; fi
        if svc_active "$s"; then log "  $s: running"; else log "  $s: stopped"; fi
    done
    for s in "$NODE_PORT" "$MEILI_PORT" 80 443; do
        listeners "$s" | sed "s/^/  port $s: /"
    done
    [ -z "$(manifest_id)" ] || log "the application is at $(public_url)/$(manifest_id)/"
}

run_stage() {
    local start=$SECONDS
    log "== $1"
    case "$1" in
        toolchain) stage_toolchain ;;
        fetch) stage_fetch ;;
        build) stage_build ;;
        config) stage_config ;;
        index) stage_index ;;
        services) stage_services ;;
        ui) stage_ui ;;
        caddy) stage_caddy ;;
        check) stage_check ;;
        status) stage_status ;;
        stop) svc_stop worker; svc_stop node ;;
        stop-all) svc_stop caddy; svc_stop worker; svc_stop node; svc_stop meilisearch ;;
    esac
    log "== $1 done in $((SECONDS - start))s"
    printf '%s %s %ss\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$((SECONDS - start))" >> "$STATE/timings"
}

ensure_dirs
save_settings
for stage in $STAGES; do
    if [ "$stage" = all ]; then
        for each in toolchain fetch build config index services ui caddy check; do run_stage "$each"; done
    else
        run_stage "$stage"
    fi
done
