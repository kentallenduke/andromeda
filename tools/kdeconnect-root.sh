#!/bin/bash
# Usage: tools/kdeconnect-root.sh <dir>
# Extract a private kdeconnectd for the integration tests so there is no system
# install or autostart. DNF fetches kde-connect and only dependencies missing on the host.
set -euo pipefail

if [[ $# != 1 || -z $1 ]]; then
    echo 'Usage: tools/kdeconnect-root.sh <dir>' >&2
    exit 2
fi

dir=$(realpath -m -- "$1")
root="$dir/root"
mkdir -p -- "$dir"
exec {root_lock}<"$dir"
flock "$root_lock"
if [[ -e $root/usr/bin/kdeconnectd ]]; then
    printf '%s\n' "$root"
    exit 0
fi

mkdir -p -- "$dir/rpms"
dnf download --resolve kde-connect --destdir "$dir/rpms" >&2
shopt -s nullglob
packages=("$dir/rpms/"*.rpm)
if (( ${#packages[@]} == 0 )); then
    echo 'No KDE Connect RPMs were downloaded.' >&2
    exit 1
fi
rpm -K --define '_pkgverify_level all' -- "${packages[@]}" >&2

# Publish the root only after all payloads have been extracted successfully.
staging_root=$(mktemp -d -- "$dir/.root.XXXXXX")
trap 'rm -rf -- "$staging_root"' EXIT
for package in "${packages[@]}"; do
    rpm2cpio "$package" | cpio -idm --no-absolute-filenames --no-preserve-owner -D "$staging_root"
done
if [[ ! -x $staging_root/usr/bin/kdeconnectd ]]; then
    echo 'The RPMs did not contain an executable usr/bin/kdeconnectd.' >&2
    exit 1
fi
mv -T -- "$staging_root" "$root"
printf '%s\n' "$root"
