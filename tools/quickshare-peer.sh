#!/bin/bash
# Build or locate the test-only Quick Share reference peer (rqs_lib at the revision Packet pins).
# NETWORK REQUIRED for `build`: a maintainer or Claude runs it outside Codex sandboxes.
# usage: tools/quickshare-peer.sh build   -> builds into ${XDG_CACHE_HOME:-~/.cache}/andromeda/quickshare-peer
#        tools/quickshare-peer.sh path    -> prints the binary path, exit 1 if not built
#        tools/quickshare-peer.sh bwu-version -> confirms Phase 4A scripted-peer support
# QUICKSHARE_PEER_TARGET_DIR overrides the build/cache directory.
# rqs_lib's build script runs protoc: set PROTOC=/path/to/protoc if it isn't on PATH.
set -euo pipefail
repo=$(dirname "$(dirname "$(realpath "$0")")")
cache=${QUICKSHARE_PEER_TARGET_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/andromeda/quickshare-peer}
bin=$cache/release/quickshare-peer
case ${1:-} in
build)
    mkdir -p "$cache"
    CARGO_TARGET_DIR=$cache cargo build --release --manifest-path "$repo/tools/quickshare-peer/Cargo.toml"
    echo "$bin" ;;
bwu-version)
    "$bin" --bwu-version ;;
path)
    [[ -x $bin ]] && echo "$bin" ;;
*) echo "usage: $0 build|path|bwu-version" >&2; exit 2 ;;
esac
