#!/bin/bash
set -euo pipefail

die() {
    echo "$*" >&2
    exit 1
}

usage() {
    die 'Usage: tools/release-stable.sh [--dry-run] [--yes] "<version-name>: <summary>"'
}

dry_run=false
yes=false
while [[ $# -gt 0 ]]; do
    case "$1" in
        --dry-run) dry_run=true ;;
        --yes) yes=true ;;
        -*) usage ;;
        *) break ;;
    esac
    shift
done
[[ $# -eq 1 && -n $1 ]] || usage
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
tree=$(git rev-parse --verify "$head^{tree}")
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
