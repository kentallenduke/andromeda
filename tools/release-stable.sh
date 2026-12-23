#!/bin/bash
set -euo pipefail

die() {
    echo "$*" >&2
    exit 1
}

usage() {
    die 'Usage: tools/release-stable.sh [--dry-run] [--yes] [--quiet [--add-items | --catalog <file>] [--rename-from <name>]] [--version-name <name>] "<version-name>: <summary>"'
}

dry_run=false
yes=false
version_name=
quiet=false
add_items=false
public_rename_from=
catalog_file=
while [[ $# -gt 0 ]]; do
    case "$1" in
        --dry-run) dry_run=true ;;
        --yes) yes=true ;;
        --quiet) quiet=true ;;
        --add-items) add_items=true ;;
        --catalog)
            [[ $# -ge 2 && -n $2 ]] || usage
            catalog_file=$2
            [[ $catalog_file == /* ]] || catalog_file=$PWD/$catalog_file
            shift ;;
        --rename-from)
            [[ $# -ge 2 && $2 =~ ^[A-Za-z0-9][A-Za-z0-9\ .+-]*$ ]] ||
                die 'A public --rename-from uses only letters, digits, spaces and . + -'
            public_rename_from=$2
            shift ;;
        --version-name)
            [[ $# -ge 2 && -n $2 && $2 != nightly-* ]] || die 'A public --version-name must not start with nightly-.'
            [[ $2 =~ ^[A-Za-z0-9][A-Za-z0-9\ .+-]*$ ]] || die 'A public --version-name uses only letters, digits, spaces and . + -'
            version_name=$2
            shift ;;
        -*) usage ;;
        *) break ;;
    esac
    shift
done
[[ $# -eq 1 && -n $1 ]] || usage
# --quiet ships a fix under the public build's current name (spec 122 Rev 8).
! $quiet || [[ -n $version_name ]] || die 'A --quiet release needs the current --version-name.'
# --add-items adds Dev's newest What's New items on their date (spec 122 Rev 12).
! $add_items || $quiet || die '--add-items only goes with --quiet.'
[[ -z $public_rename_from ]] || $quiet || die '--rename-from only goes with --quiet.'
if [[ -n $catalog_file ]]; then
    $quiet || die '--catalog only goes with --quiet.'
    ! $add_items || die '--catalog cannot go with --add-items.'
fi
message=$1

export GIT_TERMINAL_PROMPT=0
export LC_ALL=C
tools_dir=$(dirname "$(realpath "${BASH_SOURCE[0]}")")
cd "$(git rev-parse --show-toplevel)"
[[ $(git symbolic-ref --quiet HEAD) == refs/heads/master ]] || die 'Check out master first.'
changes=$(git status --porcelain)
[[ -z $changes ]] || die 'Commit or stash your changes first.'
head=$(git rev-parse --verify HEAD)

origin=origin
public=https://github.com/kentallenduke/andromeda.git
if [[ ${RELEASE_STABLE_TESTING-} == 1 ]]; then
    origin=${RELEASE_STABLE_TEST_ORIGIN-}
    public=${RELEASE_STABLE_TEST_PUBLIC-}
    [[ $origin == /* && $public == /* ]] || die 'Test remotes must be absolute paths.'
else
    dev_url='^(https://github\.com/|ssh://(git@)?github\.com/|(git@)?github\.com:)kentallenduke/andromeda-dev(\.git)?$'
    [[ $(git remote get-url origin) =~ $dev_url ]] || die "This checkout's origin isn't the Dev repository."
fi
listing=$(git -c http.followRedirects=false ls-remote --refs "$origin" refs/heads/master)
[[ $listing == "$head"$'\trefs/heads/master' ]] || die 'Push master to the Dev repository first.'

tools/check-public.sh "$head"
changes=$(git status --porcelain)
[[ -z $changes && $(git symbolic-ref --quiet HEAD) == refs/heads/master && $(git rev-parse HEAD) == "$head" ]] ||
    die 'The checkout changed during the public check. Review it and release again.'

# Git can apply URL rewrites when a destination is passed literally.
[[ $(git ls-remote --get-url "$public") == "$public" ]] || die 'Git rewrites the public repository URL.'
if git remote get-url --push --all "$public" >/dev/null 2>&1; then
    die 'Git rewrites the public repository URL.'
fi
while IFS= read -r -d '' entry; do
    [[ $public != "${entry#*$'\n'}"* ]] || die 'Git rewrites the public repository URL.'
done < <(git config --null --get-regexp '^url\..*\.pushinsteadof$')

ref=refs/heads/stable
git -c http.followRedirects=false fetch --no-tags --no-recurse-submodules "$public" "$ref"
parent=$(git rev-parse --verify 'FETCH_HEAD^{commit}')

check_quiet_name() {
    local current
    current=$(git cat-file -p "$parent:metadata.json" | python3 -c 'import json, sys; print(json.load(sys.stdin).get("version-name", ""))') ||
        die 'The public metadata.json does not parse.'
    [[ $current == "${public_rename_from:-$version_name}" ]] && return
    if [[ -n $public_rename_from ]]; then
        die "Public stable's current version-name is \"$current\". Pass --rename-from \"$current\"."
    fi
    die "A --quiet release keeps the public name $current; pass --version-name \"$current\"."
}

# Check a quiet rename before looking for the old name in the public catalog (spec 122 Rev 10).
[[ -z $public_rename_from ]] || check_quiet_name
tree=$(git rev-parse --verify "$head^{tree}")
temp=$(mktemp -d "$(git rev-parse --absolute-git-dir)/release.XXXXXX")
trap 'rm -rf -- "$temp"' EXIT
index=$temp/index
GIT_INDEX_FILE=$index git read-tree "$tree"
metadata=$head:metadata.json
if [[ -n $version_name ]]; then
    dev_name=$(git show "$metadata" | python3 -c 'import json, sys; print(json.load(sys.stdin)["version-name"])')
    metadata=$(git show "$metadata" | python3 -c '
import re, sys
dev, public = sys.argv[1:]
text = sys.stdin.read()
text, count = re.subn(r"(\"version-name\": )\"[^\"]*\"", lambda m: m.group(1) + "\"" + public + "\"", text, count=1)
if not count:
    sys.exit(f"No {dev} in metadata.json")
sys.stdout.write(text)' "$dev_name" "$version_name" | git hash-object -w --stdin) ||
        die 'Could not prepare metadata.json for the public release.'
    mode=$(git ls-tree "$head" -- metadata.json | cut -d' ' -f1)
    GIT_INDEX_FILE=$index git update-index --cacheinfo "$mode,$metadata,metadata.json"
    printf 'Public version-name: %s (Dev: %s)\n' "$version_name" "$dev_name"
fi
# Never publish a nightly- name: it would show the Dev build label in Quick Settings (spec 122 Rev 7).
public_name=
if git cat-file -e "$metadata" 2>/dev/null; then
    public_name=$(git cat-file -p "$metadata" | python3 -c 'import json, sys; print(json.load(sys.stdin).get("version-name", ""))') ||
        die 'The public metadata.json does not parse.'
    [[ $public_name != nightly-* ]] || die "The public build would be named $public_name. Pass --version-name."
fi

# Public history starts from stable and keeps seven days (spec 122 Rev 12).
PUBLIC_RELEASES=7
path=lib/whatsNew.js
base_catalog=$catalog_file
if git cat-file -e "$parent:$path" 2>/dev/null; then
    if [[ -z $base_catalog ]]; then
        base_catalog=$temp/public.js
        git show "$parent:$path" >"$base_catalog"
    fi
elif $quiet; then
    die "Public stable has no $path to keep."
fi

dev_catalog=
if ! $quiet || $add_items; then
    if git cat-file -e "$head:$path" 2>/dev/null; then
        dev_catalog=$temp/dev.js
        git show "$head:$path" >"$dev_catalog"
    fi
    if $add_items && [[ ! -s $dev_catalog ]]; then
        die "--add-items needs Dev's $path."
    fi
fi
if [[ -n $base_catalog || -n $dev_catalog ]]; then
    blob=$(python3 "$tools_dir/public_whats_new.py" "$base_catalog" "$dev_catalog" "$public_name" \
        "$PUBLIC_RELEASES" "$quiet" "$add_items" "$public_rename_from" | git hash-object -w --stdin) ||
        die "Could not prepare $path for the public release."
    mode=$(git ls-tree "$head" -- "$path" | cut -d' ' -f1)
    if [[ -z $mode ]]; then
        mode=$(git ls-tree "$parent" -- "$path" | cut -d' ' -f1)
    fi
    GIT_INDEX_FILE=$index git update-index --add --cacheinfo "$mode,$blob,$path"
fi
tree=$(GIT_INDEX_FILE=$index git write-tree)
if $quiet && [[ -z $public_rename_from ]]; then
    check_quiet_name
fi
[[ $tree != "$(git rev-parse --verify "$parent^{tree}")" ]] || die 'Public stable already has this tree.'

name='Kent Duke'
email='10662332+kentallenduke@users.noreply.github.com'
new=$(GIT_AUTHOR_NAME="$name" GIT_AUTHOR_EMAIL="$email" GIT_COMMITTER_NAME="$name" GIT_COMMITTER_EMAIL="$email" \
    git commit-tree "$tree" -p "$parent" -m "$message")
tools/check-public.sh "$new" || die 'The release commit failed the public-content check.'
printf 'Release commit: %s\n' "$new"
git diff --stat "$parent" "$new" --

if $dry_run; then
    exit 0
fi
if ! $yes; then
    read -r -p 'Push to public stable? [y/N] ' reply </dev/tty || die 'Release cancelled.'
    case "$reply" in
        y|Y|yes|Yes|YES) ;;
        *) die 'Release cancelled.' ;;
    esac
fi

if [[ ${RELEASE_STABLE_TESTING-} != 1 ]]; then
    exec 9>"${XDG_RUNTIME_DIR:-/run/user/$UID}/andromeda-push.lock"
    flock -n 9 || die 'Another Andromeda publish is already running.'
fi
if ! output=$(git -c http.followRedirects=false -c core.abbrev=no push --no-recurse-submodules \
    --no-follow-tags --porcelain --force-with-lease="$ref:$parent" "$public" "$new:$ref"); then
    printf '%s\n' "$output" >&2
    exit 1
fi
printf '%s\n' "$output" >&2
summary=$(awk -F '\t' -v target="$new:$ref" '$2 == target {print $1 "\t" $3}' <<<"$output")
[[ $summary == $' \t'"$parent..$new" ]] || die 'Git did not confirm the release commit was pushed.'
printf 'Public stable: %s\n' "$new"
