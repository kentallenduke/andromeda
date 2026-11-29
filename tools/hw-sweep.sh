#!/bin/bash
# Usage: tools/hw-sweep.sh [OUTDIR]
set -euo pipefail
exec python3 -B "$(dirname "$(realpath "$0")")/probe/probe_lanes.py" hw-sweep "$@"
