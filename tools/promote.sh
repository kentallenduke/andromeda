#!/bin/bash
set -euo pipefail
umask 077
exec python3 -I -B "$(dirname "$(realpath "$0")")/promote.py" "$@"
