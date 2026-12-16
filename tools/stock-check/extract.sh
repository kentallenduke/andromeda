#!/bin/bash
# Cache the JS resources embedded in an installed, unpacked or packaged libshell.
set -euo pipefail

cache=${ANDROMEDA_STOCK_CACHE:-"$HOME/.cache/andromeda-stock"}
watch_dir=${ANDROMEDA_STOCK_WATCH_DIR:-/usr/lib64/gnome-shell}
from=
name=
while (($#)); do
    case "$1" in
        --from|--name)
            if (($# < 2)); then
                echo "extract.sh: $1 needs a value" >&2
                exit 2
            fi
            if [[ $1 == --from ]]; then from=$2; else name=$2; fi
            shift 2
            ;;
        *)
            if [[ $name || $1 == -* ]]; then
                echo 'Usage: extract.sh [--from <libshell.so | rpm>] [--name <tree name> | <version>]' >&2
                exit 2
            fi
            name=$1
            shift
            ;;
    esac
done

if [[ ! $name && ! $from ]]; then
    shell_version=$(gnome-shell --version)
    name=${shell_version##* }
fi
if [[ ! $name && $from == *.rpm ]]; then
    name=$(rpm -qp --queryformat '%{VERSION}' "$from")
fi
if [[ ! $name =~ ^[0-9]+(\.[0-9]+)*(-[a-zA-Z0-9][a-zA-Z0-9.-]*)?$ ]]; then
    echo 'extract.sh: specify a valid tree name with --name' >&2
    exit 2
fi
[[ ! -d $cache/$name ]] || exit 0

mkdir -p -- "$cache"
tmp=$(mktemp -d -- "$cache/.extract.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
shopt -s nullglob
if [[ $from == *.rpm ]]; then
    archive=$(realpath -- "$from")
    mkdir -- "$tmp/rpm"
    (
        cd "$tmp/rpm"
        rpm2cpio "$archive" | cpio -id --quiet --no-absolute-filenames './usr/lib64/gnome-shell/libshell-*.so'
    )
    libraries=("$tmp"/rpm/usr/lib64/gnome-shell/libshell-*.so)
elif [[ $from ]]; then
    libraries=("$from")
else
    libraries=("$watch_dir"/libshell-*.so)
fi

if (("${#libraries[@]}" != 1)); then
    echo 'extract.sh: expected exactly one libshell library' >&2
    exit 1
fi
library=${libraries[0]}
prefix=/org/gnome/shell/
gresource list "$library" > "$tmp/resources"
tree=$tmp/tree
mkdir -- "$tree"
count=0
while IFS= read -r resource; do
    [[ $resource == "$prefix"*.js ]] || continue
    relative=${resource#"$prefix"}
    [[ /$relative/ != */../* ]] || exit 1
    mkdir -p -- "$tree/$(dirname -- "$relative")"
    gresource extract "$library" "$resource" > "$tree/$relative"
    count=$((count + 1))
done < "$tmp/resources"
if ((count == 0)); then
    echo 'extract.sh: libshell contains no Shell JavaScript resources' >&2
    exit 1
fi
if ! mv -T --no-clobber -- "$tree" "$cache/$name"; then
    [[ -d $cache/$name ]]
fi
