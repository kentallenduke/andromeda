#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
    echo 'Usage: tools/build-rpm.sh OUTDIR' >&2
    exit 2
fi

repo=$(git -C "$(dirname -- "$0")" rev-parse --show-toplevel)
changes=$(git --no-optional-locks -C "$repo" status --porcelain --untracked-files=all)
if [[ -n $changes ]]; then
    echo 'Build the Andromeda RPM from a clean checkout.' >&2
    exit 1
fi
commit=$(git -C "$repo" rev-parse HEAD)

mkdir -p -- "$1"
outdir=$(realpath -- "$1")
topdir=$(mktemp -d "$outdir/.andromeda-rpmbuild.XXXXXXXX")
trap 'rm -rf -- "${topdir:?}"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir -- "$topdir/SOURCES"

source=$topdir/SOURCES/andromeda-1.tar.gz
git -C "$repo" archive --format=tar.gz --prefix=andromeda-1/ -o "$source" "$commit"
tar -xzf "$source" -C "$topdir"
export CARGO_BUILD_JOBS=2
"$topdir/andromeda-1/tools/vendor-connect.sh" --tarball "$topdir/SOURCES" >&2
rpmbuild -bb --nocheck --define "_topdir $topdir" "$topdir/andromeda-1/packaging/andromeda.spec" >&2

shopt -s nullglob
rpms=("$topdir"/RPMS/x86_64/andromeda-1-*.fc*.x86_64.rpm)
if [[ ${#rpms[@]} -ne 1 ]]; then
    echo 'The build did not produce a single Andromeda RPM for Fedora x86_64.' >&2
    exit 1
fi
mv -- "${rpms[0]}" "$outdir/"
printf '%s\n' "$outdir/${rpms[0]##*/}"
