#!/bin/sh
# Apply, revert or report the HyperBEAM changes this repository proposes
# upstream (patches/README.md) on the fetched dependency. The build never
# runs this: a stock kernel is the default.
#
#   scripts/kernel-patches.sh status|apply|revert
set -eu
cd "$(dirname "$0")/.."
D=_build/default/lib/hb
PATCHES="secret-default-persist reference-message-operations"

[ -d "$D/src/core" ] || {
    echo "no HyperBEAM dependency at $D: run 'rebar3 compile' first" >&2
    exit 1
}

applied() {
    git -C "$D" apply --reverse --check "$PWD/patches/$1.patch" >/dev/null 2>&1
}

case "${1:-status}" in
    status)
        for N in $PATCHES; do
            if applied "$N"; then echo "applied  $N"; else echo "stock    $N"; fi
        done ;;
    apply)
        for N in $PATCHES; do
            applied "$N" && continue
            git -C "$D" apply "$PWD/patches/$N.patch"
            echo "applied  $N"
        done ;;
    revert)
        for N in $(echo "$PATCHES" | tr ' ' '\n' | sed '1!G;h;$!d'); do
            applied "$N" || continue
            git -C "$D" apply --reverse "$PWD/patches/$N.patch"
            echo "stock    $N"
        done ;;
    *)
        echo "usage: $0 status|apply|revert" >&2
        exit 2 ;;
esac
