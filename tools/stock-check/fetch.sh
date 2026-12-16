#!/bin/bash
# Fetch one anonymous Fedora Koji build. This is the only online stock-check tool.
set -euo pipefail
if (($# != 1)) || [[ ! $1 =~ ^[0-9]+(\.[0-9]+)*$ ]]; then
    echo 'Usage: fetch.sh <version>' >&2
    exit 2
fi

here=$(dirname "$(realpath "$0")")
cache=${ANDROMEDA_STOCK_CACHE:-"$HOME/.cache/andromeda-stock"}
version=$1
[[ ! -d $cache/$version ]] || exit 0
base=https://kojipkgs.fedoraproject.org/packages/gnome-shell/$version
# Disable curlrc so requests use no configured credentials or redirects.
release=$(curl -q --fail --silent --show-error -- "$base/" | python3 -I "$here/fedora-release.py")
rpm=gnome-shell-$version-$release.x86_64.rpm
mkdir -p -- "$cache/rpms"
tmp=$(mktemp -d -- "$cache/rpms/.fetch.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [[ -f $cache/rpms/$rpm ]]; then
    "$here/extract.sh" --from "$cache/rpms/$rpm" --name "$version"
else
    curl -q --fail --silent --show-error --output "$tmp/$rpm" -- "$base/$release/x86_64/$rpm"
    "$here/extract.sh" --from "$tmp/$rpm" --name "$version"
    mv -T --no-clobber -- "$tmp/$rpm" "$cache/rpms/$rpm"
fi
