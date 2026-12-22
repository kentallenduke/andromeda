#!/bin/bash
set -euo pipefail

die() {
    echo "$*" >&2
    exit 1
}

usage() {
    die 'Usage: tools/release-stable.sh [--dry-run] [--yes] [--quiet [--add-items] [--rename-from <name>]] [--version-name <name>] "<version-name>: <summary>"'
}

dry_run=false
yes=false
version_name=
quiet=false
add_items=false
public_rename_from=
while [[ $# -gt 0 ]]; do
    case "$1" in
        --dry-run) dry_run=true ;;
        --yes) yes=true ;;
        --quiet) quiet=true ;;
        --add-items) add_items=true ;;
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
# --add-items puts Dev's newest What's New items at the top of public's newest entry (spec 122 Rev 9).
! $add_items || $quiet || die '--add-items only goes with --quiet.'
[[ -z $public_rename_from ]] || $quiet || die '--rename-from only goes with --quiet.'
message=$1

export GIT_TERMINAL_PROMPT=0
export LC_ALL=C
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
# A public release gets its own version-name (spec 122: never nightly-, which marks Dev builds in Quick Settings).
# Rename it in metadata.json and on the matching What's New entry; Dev keeps the nightly name.
# Public What's New keeps the newest PUBLIC_RELEASES entries (spec 122 Rev 8); Dev keeps 10 (tools/tips-catalog-test.js).
PUBLIC_RELEASES=3
helper=$(dirname "$(realpath "${BASH_SOURCE[0]}")")/../helper/andromeda-update
index=$(mktemp "$(git rev-parse --absolute-git-dir)/release-index.XXXXXX")
trap 'rm -f "$index"' EXIT
GIT_INDEX_FILE=$index git read-tree "$tree"
dev_name=
if [[ -n $version_name ]]; then
    dev_name=$(git show "$head:metadata.json" | python3 -c 'import json, sys; print(json.load(sys.stdin)["version-name"])')
fi
for path in metadata.json lib/whatsNew.js; do
    git cat-file -e "$head:$path" 2>/dev/null || continue
    [[ -n $version_name || $path == lib/whatsNew.js ]] || continue
    # --quiet starts with public stable's own What's New, trimmed to PUBLIC_RELEASES below.
    source=$head rename_from=$dev_name rename_to=$version_name
    if $quiet && [[ $path == lib/whatsNew.js ]]; then
        git cat-file -e "$parent:$path" 2>/dev/null || die "Public stable has no $path to keep."
        source=$parent rename_from=$public_rename_from rename_to=${public_rename_from:+$version_name}
    fi
    dev_catalog=
    if $add_items && [[ $path == lib/whatsNew.js ]]; then
        dev_catalog=$(git show "$head:$path" 2>/dev/null) && [[ -n $dev_catalog ]] ||
            die "--add-items needs Dev's $path."
    fi
    blob=$(git show "$source:$path" | DEV_CATALOG=$dev_catalog python3 -c '
import os, re, runpy, sys
dev, public, path, keep, helper = sys.argv[1:]
text = sys.stdin.read()
if path == "metadata.json":
    text, count = re.subn(r"(\"version-name\": )\"[^\"]*\"", lambda m: m.group(1) + "\"" + public + "\"", text, count=1)
    if not count:
        sys.exit(f"No {dev} in {path}")
else:
    if public:
        # Hand-written entries use version: 'name'; tools/promote.py writes "version": "name".
        text, count = re.subn(r"(version: \x27|\"version\": \")" + re.escape(dev) + r"([\x27\"])", lambda m: m.group(1) + public + m.group(2), text, count=1)
        if not count:
            sys.exit(f"No {dev} in {path}")
    catalog = re.fullmatch(r"(export const RELEASES = \[\n)((?:    \{\n.*?^    \},\n)*)(\];\n)", text, re.MULTILINE | re.DOTALL)
    if catalog is None:
        sys.exit(f"Could not read the release catalog in {path}")
    entries = re.findall(r"^    \{\n.*?^    \},\n", catalog[2], re.MULTILINE | re.DOTALL)
    if os.environ.get("DEV_CATALOG"):
        items = r"^        items: \[\n(.*?)^        \],\n"
        newest = re.search(r"^    \{\n.*?^    \},\n", os.environ["DEV_CATALOG"], re.MULTILINE | re.DOTALL)
        added = newest and re.search(items, newest[0], re.MULTILINE | re.DOTALL)
        if not added or not entries or not re.search(items, entries[0], re.MULTILINE | re.DOTALL):
            sys.exit(f"--add-items needs items in the newest entry of both catalogs in {path}")
        # A retried release must not add the same items twice: skip any item the public entry already has.
        new = [item for item in re.findall(r"^            \{\n.*?^            \},\n", added[1], re.MULTILINE | re.DOTALL)
               if item not in entries[0]]
        entries[0] = re.sub(r"^        items: \[\n", lambda m: m[0] + "".join(new), entries[0], count=1, flags=re.MULTILINE)
    kept = entries[:int(keep)]
    text = catalog[1] + "".join(kept) + catalog[3]
    # The update worker reads the catalog with its own parser; a count it disagrees with would publish the wrong list.
    try:
        valid = len(runpy.run_path(helper)["parse_releases"](text)) == len(kept)
    except ValueError:
        valid = False
    if not valid:
        sys.exit(f"The update worker reads {path} differently")
sys.stdout.write(text)' "$rename_from" "$rename_to" "$path" "$PUBLIC_RELEASES" "$helper" | git hash-object -w --stdin) ||
        die "Could not prepare $path for the public release."
    mode=$(git ls-tree "$head" -- "$path" | cut -d' ' -f1)
    GIT_INDEX_FILE=$index git update-index --cacheinfo "$mode,$blob,$path"
done
tree=$(GIT_INDEX_FILE=$index git write-tree)
if [[ -n $version_name ]]; then
    printf 'Public version-name: %s (Dev: %s)\n' "$version_name" "$dev_name"
fi
if $quiet && [[ -z $public_rename_from ]]; then
    check_quiet_name
fi
# Never publish a nightly- name: it would show the Dev build label in Quick Settings (spec 122 Rev 7).
if git cat-file -e "$tree:metadata.json" 2>/dev/null; then
    public_name=$(git cat-file -p "$tree:metadata.json" | python3 -c 'import json, sys; print(json.load(sys.stdin).get("version-name", ""))') ||
        die 'The public metadata.json does not parse.'
    [[ $public_name != nightly-* ]] || die "The public build would be named $public_name. Pass --version-name."
fi
[[ $tree != "$(git rev-parse --verify "$parent^{tree}")" ]] || die 'Public stable already has this tree.'

name='Kent Duke'
email='10662332+kentallenduke@users.noreply.github.com'
new=$(GIT_AUTHOR_NAME="$name" GIT_AUTHOR_EMAIL="$email" GIT_COMMITTER_NAME="$name" GIT_COMMITTER_EMAIL="$email" \
    git commit-tree "$tree" -p "$parent" -m "$message")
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
