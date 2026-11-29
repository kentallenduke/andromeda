#!/usr/bin/bash
# Check the kernel isolation and the helper's real filter in disposable namespaces.
set -euo pipefail
if ! unshare -Urnm true 2>/dev/null; then
    echo 'SKIP: unshare -Urnm is unavailable'
    exit 0
fi
if ! rtnetlink=$(LC_ALL=C unshare -Urnm ip link show 2>&1); then
    if [[ $rtnetlink == 'Cannot open netlink socket: Operation not permitted' ]]; then
        echo 'SKIP: rtnetlink is blocked inside the test namespace'
        exit 0
    fi
    printf '%s\n' "$rtnetlink" >&2
    exit 1
fi
SRC=$(dirname "$(dirname "$(realpath "$0")")")
test_dir=$(mktemp -d)
trap 'rm -rf -- "$test_dir"' EXIT

cat > "$test_dir/tcp.py" <<'PY'
import errno
from pathlib import Path
import socket
import sys

verb, address, port, *options = sys.argv[1:]
device = options.pop(0) if options else ''
with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as stream:
    if device:
        stream.setsockopt(socket.SOL_SOCKET, 62, socket.if_nametoindex(device))  # SO_BINDTOIFINDEX
    stream.settimeout(2)
    if verb == 'listen':
        stream.bind((address, int(port)))
        stream.listen()
        Path(options[0]).touch()
        stream.settimeout(None)
        while True:
            connection, _ = stream.accept()
            connection.close()
    else:
        try:
            stream.connect((address, int(port)))
        except OSError as error:
            if isinstance(error, TimeoutError) or error.errno in (errno.ENETUNREACH, errno.EHOSTUNREACH):
                sys.exit(1)
            raise
PY

unshare -Urnm bash -se -- "$SRC" "$test_dir" <<'BASH_NS'
set -euo pipefail
src=$1
test_dir=$2
tcp=(python3 -I "$test_dir/tcp.py")
peer_listener=
host_listener=
trap 'for listener in "$peer_listener" "$host_listener"; do
    if [[ -n $listener ]]; then kill "$listener" 2>/dev/null || :; fi
done' EXIT
mount --make-rprivate /
mount -t tmpfs tmpfs /run
mkdir /run/netns
ip netns add peer
ip link set lo up
ip link add aqsd0 type veth peer name qspeer0 netns peer
ip -n peer link set lo up
ip -n peer link set qspeer0 up
ip -n peer addr add 192.168.49.1/24 dev qspeer0
ip link add lan0 type dummy
ip link set lan0 up
ip addr add 10.9.0.5/24 dev lan0
ip link add aqsvrf0 type vrf table 30561
ip link set aqsvrf0 up
ip link add qs-up type dummy
ip link set qs-up up
python3 -I - <<'PY'
import socket
import struct
import subprocess

# Track IFF_UP transitions for the port itself during the VRF attach.
header = struct.Struct('=IHHII')  # nlmsghdr
link = struct.Struct('=BBHiII')   # ifinfomsg


def attach(port, up):
    index = socket.if_nametoindex(port)
    states = [up]
    with socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, socket.NETLINK_ROUTE) as events:
        events.bind((0, 1))  # RTMGRP_LINK
        subprocess.run(['ip', 'link', 'set', port, 'master', 'aqsvrf0'], check=True)
        events.setblocking(False)
        while True:
            try:
                packet = events.recv(65536)
            except BlockingIOError:
                break
            offset = 0
            while offset < len(packet):
                length, kind, *_ = header.unpack_from(packet, offset)
                if kind == 16:  # RTM_NEWLINK
                    _, _, _, ifindex, flags, _ = link.unpack_from(packet, offset + header.size)
                    if ifindex == index and (is_up := bool(flags & 1)) != states[-1]:
                        states.append(is_up)
                offset += (length + 3) & ~3
    return states


assert attach('aqsd0', False) == [False], 'Enslaving a down port cycled it'
assert attach('qs-up', True) == [True, False, True], 'Enslaving an up port did not cycle it once'
PY
ip link del qs-up
ip link set aqsd0 up
ip addr add 10.9.0.7/24 dev aqsd0

local_routes=$(ip -4 route show table local)
[[ $local_routes != *10.9.0.7* ]]
[[ $(ip -4 route get 10.9.0.7) == *' dev lan0 '* ]]
[[ $(ip -4 route show table 30561) == *'local 10.9.0.7 dev aqsd0'* ]]
ip addr del 10.9.0.7/24 dev aqsd0
ip addr add 192.168.49.50/24 dev aqsd0
ip -n peer route add 10.9.0.0/24 dev qspeer0
printf '0\n' > /proc/sys/net/ipv4/tcp_l3mdev_accept

expect_blocked() {
    local result=0
    "$@" || result=$?
    if (( result != 1 )); then
        printf 'Expected blocking (status 1), got %s from %s\n' "$result" "$*" >&2
        exit 1
    fi
}

wait_for_listener() {
    local ready=$1 pid=$2
    for _ in {1..100}; do
        [[ -f $ready ]] && return 0
        kill -0 "$pid"
        sleep 0.02
    done
    echo "Listener did not start: $ready" >&2
    exit 1
}

ip netns exec peer "${tcp[@]}" listen 0.0.0.0 6000 '' "$test_dir/peer-ready" &
peer_listener=$!
"${tcp[@]}" listen 0.0.0.0 5001 aqsd0 "$test_dir/host-ready" &
host_listener=$!
wait_for_listener "$test_dir/peer-ready" "$peer_listener"
wait_for_listener "$test_dir/host-ready" "$host_listener"

expect_blocked "${tcp[@]}" connect 192.168.49.1 6000
"${tcp[@]}" connect 192.168.49.1 6000 aqsd0
# Prove the unsolicited connection and ping reach the station before filtering.
ip netns exec peer "${tcp[@]}" connect 192.168.49.50 5001
ip netns exec peer ping -q -c1 -W1 192.168.49.50

printf '0\n' > /proc/sys/net/ipv4/conf/all/arp_ignore
printf '0\n' > /proc/sys/net/ipv4/conf/aqsd0/arp_ignore
ip netns exec peer arping -q -I qspeer0 -c1 -w1 10.9.0.5
printf '1\n' > /proc/sys/net/ipv4/conf/aqsd0/arp_ignore
ip -n peer neigh flush all
expect_blocked ip netns exec peer arping -q -I qspeer0 -c1 -w1 10.9.0.5
ip netns exec peer arping -q -I qspeer0 -c1 -w1 192.168.49.50

# Use the installed helper's rules verbatim, including the two hook names.
python3 -I - "$src/helper/andromeda-wifi-direct" <<'PY' | nft -f -
import importlib.machinery
import importlib.util
import os
import sys

sys.dont_write_bytecode = True
loader = importlib.machinery.SourceFileLoader('station', sys.argv[1])
spec = importlib.util.spec_from_loader(loader.name, loader)
station = importlib.util.module_from_spec(spec)
loader.exec_module(station)
print(station.nft_rules(os.getuid()), end='')
PY
# Change TCP ports to avoid accepting a test packet from a previously tracked flow.
kill "$host_listener"
wait "$host_listener" || :
"${tcp[@]}" listen 0.0.0.0 5002 aqsd0 "$test_dir/filter-ready" &
host_listener=$!
wait_for_listener "$test_dir/filter-ready" "$host_listener"
expect_blocked ip netns exec peer "${tcp[@]}" connect 192.168.49.50 5002
expect_blocked ip netns exec peer ping -q -c1 -W1 192.168.49.50
expect_blocked ping -q -I aqsd0 -c1 -W1 192.168.49.1
"${tcp[@]}" connect 192.168.49.1 6000 aqsd0
nft list chain inet andromeda_qs qs_input | grep -E 'counter packets [1-9][0-9]* .* drop'
nft list chain inet andromeda_qs qs_output | grep -E 'counter packets [1-9][0-9]* .* drop'
echo 'PASS: VRF attachment, routes, bound sockets, nftables and ARP isolation'
BASH_NS
