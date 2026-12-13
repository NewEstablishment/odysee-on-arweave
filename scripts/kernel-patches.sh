#!/bin/sh
# Apply, revert or report the HyperBEAM changes this repository proposes
# upstream (patches/README.md) on the fetched dependency. The build never
# runs this: a stock kernel is the default.
#
#   scripts/kernel-patches.sh status|apply|revert
set -eu
cd "$(dirname "$0")/.."
D=_build/default/lib/hb
PATCHES="hb-http-single-range dev-cache-forward-range"

[ -d "$D/src/core" ] || {
    echo "no HyperBEAM dependency at $D: run 'rebar3 compile' first" >&2
    exit 1
}

applied() {
    git -C "$D" apply --reverse --check "$PWD/patches/$1.patch" >/dev/null 2>&1
}

# rebar3 rebuilds a dependency only when a module's beam is missing, so drop
# the beam of each core module a patch touches. Devices under src/preloaded
# are compiled from source by Forge on every `rebar3 device` run.
drop_beams() {
    grep -h '^+++ b/src/core/.*\.erl$' "patches/$1.patch" |
        while read -r _ F; do
            rm -f "$D/ebin/$(basename "$F" .erl).beam"
        done
}

case "${1:-status}" in
    status)
        for N in $PATCHES; do
            if applied "$N"; then echo "applied  $N"; else echo "stock    $N"; fi
        done
        # These devices must also be pristine on a stock write node.
        for F in src/preloaded/auth/dev_secret.erl src/preloaded/name/dev_reference.erl; do
            if git -C "$D" diff --quiet HEAD -- "$F"; then
                echo "stock    ${F##*/}"
            else
                echo "modified ${F##*/}"
            fi
        done ;;
    apply)
        for N in $PATCHES; do
            applied "$N" && continue
            git -C "$D" apply "$PWD/patches/$N.patch"
            drop_beams "$N"
            echo "applied  $N"
        done ;;
    revert)
        for N in $(echo "$PATCHES" | tr ' ' '\n' | sed '1!G;h;$!d'); do
            applied "$N" || continue
            git -C "$D" apply --reverse "$PWD/patches/$N.patch"
            drop_beams "$N"
            echo "stock    $N"
        done ;;
    *)
        echo "usage: $0 status|apply|revert" >&2
        exit 2 ;;
esac
