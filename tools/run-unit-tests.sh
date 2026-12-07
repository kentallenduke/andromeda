#!/bin/bash
# Run the display-free unit suite in this checkout or the optional checkout.
set -euo pipefail
exec python3 -B "$(dirname "$(realpath "$0")")/unit_suite.py" "$@"
