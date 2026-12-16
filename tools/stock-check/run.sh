#!/bin/bash
set -euo pipefail
here=$(dirname "$(realpath "$0")")
exec python3 -I "$here/watch.py" "$@"
