#!/bin/bash
# NETWORK REQUIRED: a maintainer or Claude runs this outside Codex sandboxes.
# usage: tools/vendor-connect.sh [--tarball OUTDIR]
set -euo pipefail
repo=$(dirname "$(dirname "$(realpath "$0")")")
outdir=
if [[ $# -gt 0 ]]; then
    [[ $# -eq 2 && $1 == --tarball ]] || { echo "usage: $0 [--tarball OUTDIR]" >&2; exit 2; }
    mkdir -p "$2"
    outdir=$(realpath "$2")
fi
cd "$repo/connect"
# Ignore the existing source replacement while refreshing vendor/. Keep the
# checked-in config intact; its relative directory must remain simply 'vendor'.
cargo vendor --locked vendor
if [[ -n $outdir ]]; then
    version=$(python3 -c 'import re; print(re.search(r"^Version:\s+(\S+)", open("../packaging/andromeda.spec").read(), re.M)[1])')
    # Normalized ownership, ordering and timestamps; single-threaded zstd.
    tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \
        --format=gnu --mode='u=rwX,go=rX' -cf - vendor | zstd -T1 -19 -o "$outdir/andromeda-connect-vendor-$version.tar.zst" -f
fi
