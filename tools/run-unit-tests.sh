#!/bin/bash
# Run the display-free unit suite in this checkout or the optional checkout.
# unit_suite.py discovers tools/*-test.js, including drawer-row-pool-test.js, flight-event-test.js and overview-prebuild-test.js.
set -euo pipefail
exec python3 -B "$(dirname "$(realpath "$0")")/unit_suite.py" "$@"
