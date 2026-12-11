#!/bin/bash
set -euo pipefail

die() {
    echo "$*" >&2
    exit 1
}

usage() {
    die 'Usage: tools/publish-dev.sh status | publish | undo <old-sha> <new-sha>'
}

[[ $# -ge 1 ]] || usage
case "$1" in
    status|publish) [[ $# -eq 1 ]] || usage ;;
    undo) [[ $# -eq 3 ]] || usage ;;
    *) usage ;;
esac

export GIT_TERMINAL_PROMPT=0
export LC_ALL=C
cd "$(git rev-parse --show-toplevel)"
dev_origin_error="This checkout's origin isn't the Dev repository."
dev_origin() {
    local urls entry
    mapfile -t urls < <(git remote get-url --push --all origin 2>/dev/null)
    [[ ${#urls[@]} -eq 1 ]] || die "$dev_origin_error"
    local url=${urls[0]}
    local dev_url='^(https://github\.com/|ssh://(git@)?github\.com/|(git@)?github\.com:)kentallenduke/andromeda-dev(\.git)?$'
    if [[ ! $url =~ $dev_url ]]; then
        [[ ${PUBLISH_DEV_TESTING-} == 1 && $url == "${PUBLISH_DEV_TEST_REMOTE-}" &&
            ( $url == /* || $url == file:///* ) ]] || die "$dev_origin_error"
    fi
    # Git can apply URL rewrites again when the resolved URL is passed literally.
    [[ $(git ls-remote --get-url "$url") == "$url" ]] || die "$dev_origin_error"
    if git remote get-url --push --all "$url" >/dev/null 2>&1; then
        die "$dev_origin_error"
    fi
    while IFS= read -r -d '' entry; do
        [[ $url != "${entry#*$'\n'}"* ]] || die "$dev_origin_error"
    done < <(git config --null --get-regexp '^url\..*\.pushinsteadof$')
    printf '%s' "$url"
}
origin=$(dev_origin)
ref=$(git symbolic-ref --quiet HEAD) || die 'Check out a branch first.'
branch=${ref#refs/heads/}
blocked=''
if [[ $branch == stable ]]; then
    blocked='Stable is released to the public repository with tools/release-stable.sh.'
    [[ $1 != publish ]] || die "$blocked"
fi

lock_push() {
    if [[ ${PUBLISH_DEV_TESTING-} != 1 ]]; then
        exec 9>"${XDG_RUNTIME_DIR:-/run/user/$UID}/andromeda-push.lock"
        flock -n 9 || die 'Another Andromeda publish is already running.'
    fi
}
head=$(git rev-parse --verify HEAD)
commit_id() { [[ $1 =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]]; }

remote_head() {
    local listing
    listing=$(git -c http.followRedirects=false ls-remote --refs "$origin" "$ref") || return
    printf '%s' "${listing%%$'\t'*}"
}

step() { printf 'step\t%s\t%s\t%s\n' "$1" "$2" "${3-}"; }
result() { printf 'result\t%s\t%s\t%s\t%s\t%s\n' "$1" "${2-}" "${3-}" "$branch" "$origin"; }
require_clean() {
    local changes
    changes=$(git status --porcelain)
    [[ -z $changes ]] || die 'Commit or stash your changes first.'
}

case "$1" in
    status)
        upstream=''
        if [[ -n $blocked ]]; then
            range="$head..$head"
        else
            upstream=$(remote_head)
            range=$head
            if [[ -n $upstream ]]; then
                git -c http.followRedirects=false fetch --no-tags --no-recurse-submodules --no-write-fetch-head "$origin" "$upstream" >&2
                range="$upstream..$head"
            fi
        fi
        is_dirty=false
        changes=$(git status --porcelain)
        if [[ -n $changes ]]; then is_dirty=true; fi
        git -c i18n.logOutputEncoding=UTF-8 log --format=%s -z "$range" -- |
            python3 -c '
import json
import sys

branch, head, origin, upstream, dirty, blocked = sys.argv[1:]
subjects = sys.stdin.buffer.read().decode("utf-8", errors="replace").split("\0")[:-1]
print(json.dumps(dict(branch=branch, head=head, origin=origin, upstream=upstream or None,
                      commits=subjects, dirty=dirty == "true", blocked=blocked or None)))
' "$branch" "$head" "$origin" "$upstream" "$is_dirty" "$blocked"
        ;;
    publish)
        require_clean
        if [[ ${PUBLISH_DEV_BRANCH-$branch} != "$branch" || ${PUBLISH_DEV_HEAD-$head} != "$head" ||
            ${PUBLISH_DEV_ORIGIN-$origin} != "$origin" ]]; then
            die 'The checkout changed. Review it and publish again.'
        fi
        upstream=$(remote_head)
        [[ $head != "$upstream" ]] || die 'Nothing to publish.'

        log=$(mktemp)
        trap 'rm -f -- "$log"' EXIT
        check_pid=''
        trap 'if [[ -n $check_pid ]]; then kill "$check_pid" 2>/dev/null || true; fi; exit 130' INT TERM HUP
        run_check() {
            "$@" >"$log" 2>&1 &
            check_pid=$!
            local status=0
            wait "$check_pid" || status=$?
            check_pid=''
            cat "$log" >&2
            return "$status"
        }
        test_command=(tools/run-unit-tests.sh)
        lint_command=(tools/lint.sh)
        if [[ ${PUBLISH_DEV_TESTING-} == 1 ]]; then
            [[ -z ${PUBLISH_DEV_TEST_CMD-} ]] || test_command=("$PUBLISH_DEV_TEST_CMD")
            [[ -z ${PUBLISH_DEV_LINT_CMD-} ]] || lint_command=("$PUBLISH_DEV_LINT_CMD")
        fi
        step unit-tests active
        tests=complete
        run_check "${test_command[@]}" || tests=failed
        counts=$(sed -nE 's/^Unit suite: ([0-9]+) passed, ([0-9]+) failed$/\1 \2/p' "$log" | tail -n 1)
        count=''
        if [[ -n $counts ]]; then
            read -r passed failed <<<"$counts"
            count="$passed/$((passed + failed))"
        fi
        step unit-tests "$tests" "$count"
        [[ $tests == complete ]] || exit 1

        step lint active
        lint=complete
        run_check "${lint_command[@]}" || lint=failed
        count=$(sed -nE 's/.*✖ ([0-9]+ problems?).*/\1/p' "$log" | tail -n 1)
        if [[ -z $count && $lint == complete ]]; then count='0 issues'; fi
        step lint "$lint" "$count"
        [[ $lint == complete ]] || exit 1

        require_clean
        current_origin=$(dev_origin)
        [[ $(git symbolic-ref --quiet HEAD) == "$ref" && $(git rev-parse HEAD) == "$head" &&
            $current_origin == "$origin" ]] ||
            die 'The checkout or remote changed. Review it and publish again.'
        step push active
        lock_push
        if ! output=$(git -c http.followRedirects=false -c core.abbrev=no push --no-recurse-submodules --porcelain "$origin" "$head:$ref"); then
            printf '%s\n' "$output" >&2
            step push failed
            exit 1
        fi
        printf '%s\n' "$output" >&2
        # Porcelain reports the tip the remote actually replaced, even if it moved during checks.
        summary=$(awk -F '\t' -v target="$head:$ref" '$2 == target {print $1 "\t" $3}' <<<"$output")
        case "$summary" in
            $'*\t[new branch]') old='new branch' ;;
            $'=\t[up to date]') step push failed; die 'Nothing to publish.' ;;
            $' \t'*..*)
                range=${summary#*$'\t'}
                old=${range%%..*}
                if ! commit_id "$old" || [[ $range != "$old..$head" ]]; then
                    step push failed
                    die 'Git did not confirm the reviewed commit was pushed.'
                fi
                ;;
            *)
                step push failed
                die 'Git did not confirm the reviewed commit was pushed.'
                ;;
        esac
        result published "$old" "$head"
        step push complete
        ;;
    undo)
        commit_id "$2" && commit_id "$3" && [[ $2 != "$3" ]] || die 'Undo requires two different commit IDs.'
        if [[ -v PUBLISH_DEV_UNDO_BRANCH ]]; then
            [[ $branch == "$PUBLISH_DEV_UNDO_BRANCH" ]] || die 'The checkout branch changed since publishing.'
        fi
        if [[ -v PUBLISH_DEV_UNDO_ORIGIN ]]; then
            [[ $origin == "$PUBLISH_DEV_UNDO_ORIGIN" ]] ||
                die 'The checkout remote changed since publishing.'
        fi
        lock_push
        git -c http.followRedirects=false push --no-recurse-submodules "--force-with-lease=$ref:$3" "$origin" "$2:$ref" >&2
        result undone
        ;;
esac
