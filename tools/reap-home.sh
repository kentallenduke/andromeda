#!/bin/bash
# usage: tools/reap-home.sh <private-home> [--probe-out <output-directory>] [--keep PID]...
# Kills this user's processes still running with HOME=<private-home>, except the reaper
# itself and any --keep PIDs. This catches session services (evolution, gvfs volume monitors,
# goa, portals, calendar server) that a nested or probe shell's private D-Bus activated.
# They outlive the shell and each holds inotify
# instances; after a few dozen runs the 128-instance limit is exhausted and GIO file
# monitors fail ("Unable to find default local file monitor type").
set -u
usage='usage: reap-home.sh <private-home> [--probe-out <output-directory>] [--keep PID]...'
HOME_DIR=${1:?$usage}
shift
PROBE_OUT=
declare -A keep_pids=(["$$"]=1)
while [ "$#" -gt 0 ]; do
  case "$1" in
    --probe-out)
      [ "$#" -ge 2 ] || { echo "$usage" >&2; exit 2; }
      PROBE_OUT=$2
      shift 2 ;;
    --keep)
      [[ "${2:-}" =~ ^[1-9][0-9]*$ ]] || { echo "$usage" >&2; exit 2; }
      keep_pids["$2"]=1
      shift 2 ;;
    *) echo "$usage" >&2; exit 2 ;;
  esac
done
if [[ $HOME_DIR != /tmp/* ]] &&
   [[ -z $PROBE_OUT || ${HOME_DIR%/*} != "$PROBE_OUT" ||
      ${HOME_DIR##*/} != probe-home.???? || ! -d $HOME_DIR || ! -O $HOME_DIR || -L $HOME_DIR ]]; then
  echo "refusing to reap a non-temporary home: $HOME_DIR" >&2
  exit 2
fi
scan() {
  pids=()
  local dir pid home
  for dir in /proc/[0-9]*; do
    pid=${dir#/proc/}
    [[ ${keep_pids[$pid]:-} ]] && continue
    [ -O "$dir" ] && [ -r "$dir/environ" ] || continue
    home=$( { tr '\0' '\n' < "$dir/environ"; } 2>/dev/null | sed -n 's/^HOME=//p')
    [ "$home" = "$HOME_DIR" ] && pids+=("$pid")
  done
}
scan
[ ${#pids[@]} -eq 0 ] && exit 0
kill "${pids[@]}" 2>/dev/null || true
sleep 1
# Rescan: a service may have spawned a helper while it was stopping.
scan
[ ${#pids[@]} -eq 0 ] || kill -KILL "${pids[@]}" 2>/dev/null || true
