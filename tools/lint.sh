#!/bin/bash
# Lints the extension and tools with ESLint 9 (fetched by npx; no repo node_modules).
# usage: tools/lint.sh [paths...]
set -euo pipefail
cd "$(dirname "$(realpath "$0")")/.."
paths=("$@")
if [[ ${#paths[@]} -eq 0 ]]; then
    paths=(extension.js prefs.js features lib local-answer settings setup tools magic-pointer-helper.js tote-drag.js desktop-drop.js uninstall-cli.js)
    [[ -n $(find tips -type f -name '*.js' -print -quit) ]] && paths+=(tips)
fi
for optional in prefsPages.js prefsGalaxy.js prefsShortcuts.js magic-pointer-web.js magic-pointer-chromium.js magic-pointer-local.js; do
    [[ $# -eq 0 && -e $optional ]] && paths+=("$optional")
done
# ESLint does not resolve named imports; a missing export only fails when the shell loads it.
python3 -I tools/check-imports.py
python3 -I tools/stock-check/check.py
# Probe code, tests and the separate GTK drag process run outside the production
# Shell path. The greeter validator is part of the hash-pinned admin bundle.
decoders=$(grep -rnE --include='*.js' --exclude-dir=tools --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=wt \
    --exclude=tote-drag.js \
    '\b(new_from_stream[A-Za-z_]*|new_from_file(_[A-Za-z_]+)?|PixbufLoader|get_file_info[A-Za-z_]*)\b' . |
    grep -v '^\./lib/widgets/imageDecode\.js:') || [[ $? -eq 1 ]]
while IFS= read -r line; do
    case "$line" in
        ''|./lib/greeterTheme.js:*'const [format, w, h] = GdkPixbuf.Pixbuf.get_file_info(file.get_path());') ;;
        ./lib/widgets/imagePixbuf.js:*"'get_file_info_async', 'get_file_info_finish', file.get_path(), cancellable); // main-thread decode fallback") ;;
        ./lib/widgets/imagePixbuf.js:*"'new_from_stream_async', 'new_from_stream_finish', stream, cancellable); // main-thread decode fallback") ;;
        ./lib/widgets/imagePixbuf.js:*"'new_from_stream_at_scale_async', 'new_from_stream_finish', // main-thread decode fallback") ;;
        *)
            echo "Shell image decoders must use decodeImage: $line" >&2
            exit 1
            ;;
    esac
done <<< "$decoders"
if [[ ! -v npm_config_cache ]]; then
    npm_config_cache="$HOME/.npm"
    if [[ ! -d $npm_config_cache || ! -w $npm_config_cache ]]; then
        npm_config_cache="${ANDROMEDA_SCRATCH:-$HOME/ct}/npm-cache"
        mkdir -p "$npm_config_cache"
    fi
fi
export npm_config_cache npm_config_update_notifier=false npm_config_fund=false
npx -y eslint@9.17.0 -c tools/eslint.config.mjs --no-config-lookup "${paths[@]}"
# Connect checks need the vendored crates (gitignored; tools/vendor-connect.sh fetches them),
# so fresh worktrees skip them like meson does.
if ! command -v cargo >/dev/null 2>&1; then
    echo 'Skipping Connect checks: cargo is absent'
elif [[ ! -d connect/vendor ]]; then
    echo 'Skipping Connect checks: connect/vendor is absent (run tools/vendor-connect.sh)'
else
    (
        cd connect
        if command -v rustfmt >/dev/null 2>&1; then
            cargo fmt --check
        else
            echo 'Skipping Connect format check: rustfmt is absent (sudo dnf install rustfmt)'
        fi
        if command -v cargo-clippy >/dev/null 2>&1; then
            cargo clippy --offline --locked --all-targets -- -D warnings
        else
            echo 'Skipping Connect clippy check: clippy is absent (sudo dnf install clippy)'
        fi
        cargo test --offline --locked
        if command -v cargo-deny >/dev/null 2>&1; then
            cargo deny --offline check licenses bans
        else
            echo 'Skipping Connect license/bans check: cargo-deny is absent'
        fi
    )
fi
tools/check-public.sh
