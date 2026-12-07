#!/usr/bin/env bash
set -euo pipefail

patterns=(
    # Private source archives and inspection terminology.
    'googlebook-recovery|jadx|decompil|obfuscated|recovery (image|dump)'
    # Private packages, classes and generated identifiers.
    'ExternalSyntheticLambda|NexusLauncher|SystemUITitan|\bTitan\b|\bSatin\b|QuickSettingsShadeOverlay|InternetAdapter|SettingsGoogle|GoogleKeepPrebuilt|TaskHeaderView|RingAppearAnimation|ComposeSnackbar'
    # Personal and scratch paths.
    '/home/kaduke|~/ct/'
)

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

grep_patterns=()
for pattern in "${patterns[@]}"; do
    grep_patterns+=(-e "$pattern")
done

tree=()
if [[ $# -eq 1 ]]; then
    commit=$(git rev-parse --verify --end-of-options "$1^{commit}")
    tree=("$commit")
elif [[ $# -ne 0 ]]; then
    echo 'Usage: tools/check-public.sh [<commit>]' >&2
    exit 1
elif ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    # Unpacked source archive: scan the files on disk with the same exclusion.
    if grep -rnIiE "${grep_patterns[@]}" --exclude=check-public.sh --exclude-dir=.git --exclude-dir=node_modules .; then
        exit 1
    fi
    exit 0
fi

if git grep -nIiE "${grep_patterns[@]}" "${tree[@]}" -- . ':(exclude)tools/check-public.sh'; then
    exit 1
else
    status=$?
    if [[ $status -ne 1 ]]; then
        exit "$status"
    fi
fi
