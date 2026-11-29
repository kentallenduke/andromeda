#!/bin/sh
set -eu
repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$repo_dir/docs/widgets/samples"
exec gjs -m "$repo_dir/tools/andromeda-widget" pack com.andromeda.sample.Hello
