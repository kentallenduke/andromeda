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

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    # Unpacked source archive: scan the files on disk with the same exclusion.
    if grep -rnIiE "${grep_patterns[@]}" --exclude=check-public.sh --exclude-dir=.git --exclude-dir=node_modules .; then
        exit 1
    fi
    exit 0
fi

if git grep -nIiE "${grep_patterns[@]}" -- . ':(exclude)tools/check-public.sh'; then
    exit 1
else
    status=$?
    if [[ $status -ne 1 ]]; then
        exit "$status"
    fi
fi
