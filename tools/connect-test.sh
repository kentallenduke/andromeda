#!/bin/bash
# Integration test: Claude/maintainers run outside the sandbox (needs private D-Bus).
# A fake Shell takes the name on each private session bus.
# Usage: tools/connect-test.sh [--quickshare|--localsend]
# For the phone stage, run tools/kdeconnect-root.sh <dir> and set
# ANDROMEDA_KDECONNECT_ROOT to the printed path. If unset, use the system kdeconnectd.
set -euo pipefail
repo=$(dirname "$(dirname "$(realpath "$0")")")
test_session="$repo/tools/connect_test_cleanup.py"
shell_call() { timeout 8s python3 "$repo/tools/connect_test_shell.py" "$@"; }
test_shell_exe() { python3 -c 'import os; print(os.readlink("/proc/self/exe"))'; }
quickshare_peer() {
    local peer
    peer=$("$repo/tools/quickshare-peer.sh" path 2>/dev/null) || peer=
    python3 "$repo/tools/connect-quickshare-test.py" --check-peer "$peer" || return
    printf '%s\n' "$peer"
}
if [[ (${1:-} == --quickshare || ${1:-} == --localsend) && $# == 1 ]] || [[ ${1:-} != --session && ${1:-} != --isolated && ${1:-} != --phone && ${1:-} != --phone-stage && ${1:-} != --features && ${1:-} != --quickshare && ${1:-} != --localsend ]]; then
    ANDROMEDA_QS_PEER=$(quickshare_peer)
    export ANDROMEDA_QS_PEER
    cd "$repo/connect"
    cargo build --offline --locked --features connect-test
    binary=$(realpath "${CARGO_TARGET_DIR:-target}/debug/andromeda-connectd")
    fixture=$(mktemp -d)
    trap 'rm -rf "$fixture"' EXIT
    # The default verifies the real 30-second timeout; use 3 for a quick run.
    export ANDROMEDA_CONNECT_IDLE_SECONDS=${ANDROMEDA_CONNECT_IDLE_SECONDS:-30}
    status=0
    timeout 1650s unshare --user --map-root-user --net -- "$repo/tools/connect-test.sh" --isolated "$binary" "$fixture" "${1:-}" || status=$?
    exit "$status"
fi
if [[ $1 == --isolated ]]; then
    ip link set lo up
    ip link add d0 type dummy
    ip addr add 10.99.0.1/24 dev d0
    ip link set d0 up
    ip route add 255.255.255.255 dev d0
    if [[ ${4:-} == --quickshare ]]; then
        exec timeout 900s "$0" --quickshare "$2" "$3/quickshare"
    fi
    localsend_addresses() {
        local address
        for address in 2 3 4 250; do
            ip addr add "10.99.0.$address/24" dev d0
        done
    }
    if [[ ${4:-} == --localsend ]]; then
        localsend_addresses
        exec timeout 150s "$0" --localsend "$2" "$3/localsend"
    fi
    status=0
    run_stage() {
        local name=$1 stage_status=0
        shift
        timeout "$@" || stage_status=$?
        if (( stage_status != 0 )); then
            printf '%s stage failed (exit %s)\n' "$name" "$stage_status" >&2
            if (( status == 0 )); then status=$stage_status; fi
        fi
    }
    # Phase 0 also enables phone, so it must share the network isolation.
    mkdir -p "$3/phase0-home/.config" "$3/phase0-home/.cache"
    HOME="$3/phase0-home" XDG_CONFIG_HOME="$3/phase0-home/.config" XDG_CACHE_HOME="$3/phase0-home/.cache" XDG_DATA_HOME="$3/data" \
        run_stage 'Phase 0' 100s python3 "$test_session" "$3" "$0" --session "$2" "$3"
    run_stage Phone 190s "$0" --phone "$2" "$3/phone"
    run_stage Features 180s "$0" --features "$2" "$3/features"
    run_stage 'Quick Share' 900s "$0" --quickshare "$2" "$3/quickshare"
    localsend_addresses
    run_stage LocalSend 150s "$0" --localsend "$2" "$3/localsend"
    exit "$status"
fi
if [[ $1 == --quickshare || $1 == --localsend ]]; then
    stage="$repo/tools/connect-${1#--}-test.py"
    peer=${ANDROMEDA_QS_PEER-}
    if [[ ! -v ANDROMEDA_QS_PEER ]]; then
        peer=$(quickshare_peer)
    fi
    mkdir -p "$3/connect-home/.config" "$3/connect-home/.local/share" "$3/connect-home/.cache" "$3/connect-runtime"
    chmod 700 "$3/connect-runtime"
    exec env -i HOME="$3/connect-home" XDG_CONFIG_HOME="$3/connect-home/.config" \
        XDG_DATA_HOME="$3/connect-home/.local/share" XDG_CACHE_HOME="$3/connect-home/.cache" \
        XDG_RUNTIME_DIR="$3/connect-runtime" PATH=/usr/bin:/bin LANG=C.UTF-8 \
        ANDROMEDA_QS_ALLOW_NO_PEER="${ANDROMEDA_QS_ALLOW_NO_PEER:-0}" \
        python3 "$test_session" "$3" python3 "$stage" "$2" "$3" "$peer"
fi
if [[ $1 == --features ]]; then
    mkdir -p "$3/connect-home/.config" "$3/connect-home/.local/share" "$3/connect-home/.cache" "$3/connect-runtime"
    chmod 700 "$3/connect-runtime"
    exec env -i HOME="$3/connect-home" XDG_CONFIG_HOME="$3/connect-home/.config" \
        XDG_DATA_HOME="$3/connect-home/.local/share" XDG_CACHE_HOME="$3/connect-home/.cache" \
        XDG_RUNTIME_DIR="$3/connect-runtime" DBUS_SYSTEM_BUS_ADDRESS="unix:path=$3/no-system-bus" \
        PATH=/usr/bin:/bin LANG=C.UTF-8 \
        python3 "$test_session" "$3" python3 "$repo/tools/connect-features-test.py" "$2" "$3"
fi
if [[ $1 == --phone ]]; then
    exec python3 "$test_session" --phone "$3" "$0" --phone-stage "$2" "$3"
fi
if [[ $1 == --phone-stage ]]; then
    connect_phone_stage() {
        local binary=$2 fixture=$3 shell_exe
        local phone_path=/usr/bin:/bin phone_root=${ANDROMEDA_KDECONNECT_ROOT-} phone_daemon
        local -a phone_env=()
        if [[ -n $phone_root ]]; then
            phone_path="$phone_root/usr/bin:$phone_path"
            phone_env=(
                "LD_LIBRARY_PATH=$phone_root/usr/lib64"
                "QT_PLUGIN_PATH=$phone_root/usr/lib64/qt6/plugins"
                "XDG_DATA_DIRS=$phone_root/usr/share:/usr/share"
            )
        fi
        if ! phone_daemon=$(PATH=$phone_path type -P kdeconnectd) || [[ ! -x $phone_daemon ]]; then
            printf '%s\n' 'Phone stage requires kdeconnectd.' \
                'Run tools/kdeconnect-root.sh <dir> and set ANDROMEDA_KDECONNECT_ROOT to the printed path.' >&2
            exit 1
        fi
        shell_exe=$(test_shell_exe)
        mkdir -p "$fixture"
        local service=org.gnome.Andromeda.Connect root=/org/gnome/Andromeda/Connect
        local iface=org.gnome.Andromeda.Connect1 device_iface=org.gnome.Andromeda.Connect1.Device
        local pid= phone_pid= monitor= device= peer= phone_device=
        local connect_bus=$DBUS_SESSION_BUS_ADDRESS phone_bus=$ANDROMEDA_TEST_PHONE_BUS_ADDRESS
        local connect_home="$fixture/connect-home" phone_home="$fixture/phone-home"
        local connect_config="$connect_home/.config" connect_data="$connect_home/.local/share"
        mkdir -p "$connect_config" "$connect_data" "$phone_home/.config/kdeconnect" "$fixture/connect-runtime" "$fixture/phone-runtime"
        chmod 700 "$fixture/"*-runtime
        phone_env+=(
            HOME="$phone_home" XDG_CONFIG_HOME="$phone_home/.config" XDG_DATA_HOME="$phone_home/.local/share"
            XDG_CACHE_HOME="$phone_home/.cache" XDG_RUNTIME_DIR="$fixture/phone-runtime" PATH="$phone_path"
            DBUS_SESSION_BUS_ADDRESS="$phone_bus" DBUS_SYSTEM_BUS_ADDRESS="unix:path=$fixture/no-system-bus"
            PLASMA_PLATFORM=phone QT_QPA_PLATFORM=offscreen LANG=C.UTF-8
        )
        run_phone() { env -i "${phone_env[@]}" "$@"; }
        ccall() { DBUS_SESSION_BUS_ADDRESS="$connect_bus" timeout 5s gdbus call --session --dest "$service" --object-path "$root" --method "$@"; }
        dcall() { DBUS_SESSION_BUS_ADDRESS="$connect_bus" timeout 5s gdbus call --session --dest "$service" --object-path "$device" --method "$@"; }
        pcall() { run_phone timeout 5s gdbus call --session --dest org.kde.kdeconnect --object-path "$phone_device" --method "$@"; }
        cget() { ccall org.freedesktop.DBus.Properties.Get "$iface" "$1"; }
        dget() { dcall org.freedesktop.DBus.Properties.Get "$device_iface" "$1"; }
        pget() { pcall org.freedesktop.DBus.Properties.Get org.kde.kdeconnect.device "$1"; }
        dmethod() { dcall "$device_iface.$1" "${@:2}"; }
        pmethod() { pcall "org.kde.kdeconnect.device.$1"; }
        wait_for() {
            local description=$1 deadline=$((SECONDS + 25)); shift
            while (( SECONDS < deadline )); do
                if "$@" >"$fixture/wait-result" 2>/dev/null; then return; fi
                sleep 0.1
            done
            echo "Timed out: $description" >&2
            cat "$fixture/connect.log" >&2
            if [[ -n $phone_pid ]]; then
                cat "$fixture/phone.log" "$fixture/phone-bus.log" >&2
            fi
            exit 1
        }
        phone_key_matches() { [[ $(pget verificationKey | string_value) == "$key" ]]; }
        accept_on_phone() { pmethod acceptPairing >/dev/null; property_is Paired true; }
        property_is() { [[ $(dget "$1") == *"<$2>"* ]]; }
        phone_property_is() { [[ $(pget "$1") == *"<$2>"* ]]; }
        string_value() { sed -n "s/^.*<'\([^']*\)'>.*$/\1/p"; }
        start_connect() {
            env -i HOME="$connect_home" XDG_CONFIG_HOME="$connect_config" XDG_DATA_HOME="$connect_data" \
                XDG_CACHE_HOME="$connect_home/.cache" XDG_RUNTIME_DIR="$fixture/connect-runtime" PATH=/usr/bin:/bin \
                DBUS_SESSION_BUS_ADDRESS="$connect_bus" DBUS_SYSTEM_BUS_ADDRESS="unix:path=$fixture/no-system-bus" \
                ANDROMEDA_CONNECT_TEST_SHELL_EXE="$shell_exe" \
                "$binary" >"$fixture/connect.log" 2>&1 &
            pid=$!
            wait_for 'connectd startup' cget Version
        }
        stop_connect() { kill -TERM "$pid"; wait "$pid"; pid=; }
        phone_features() { DBUS_SESSION_BUS_ADDRESS="$connect_bus" shell_call "$root" org.freedesktop.DBus.Properties.Set "$iface" Features "$1"; }
        import_pairings() { DBUS_SESSION_BUS_ADDRESS="$connect_bus" shell_call "$root" "$iface.ImportPairings" "$1"; }
        request_pair() { DBUS_SESSION_BUS_ADDRESS="$connect_bus" shell_call "$device" "$device_iface.RequestPair"; }
        accept_pair() { DBUS_SESSION_BUS_ADDRESS="$connect_bus" shell_call "$device" "$device_iface.AcceptPair" "$1"; }
        enable_phone() { phone_features "<['phone']>"; }
        refresh_phone() { run_phone timeout 5s kdeconnect-cli --refresh >/dev/null; }
        discovered() {
            local objects
            objects=$(ccall org.freedesktop.DBus.ObjectManager.GetManagedObjects)
            device=$(printf '%s' "$objects" | grep -oE "$root/device/[0-9a-zA-Z_]+" | head -n1) || return 1
            [[ -n $device ]] && property_is Reachable true
        }
        start_monitor() {
            DBUS_SESSION_BUS_ADDRESS="$connect_bus" stdbuf -oL gdbus monitor --session --dest "$service" --object-path "$device" >"$fixture/pair-signals" &
            monitor=$!
            wait_for 'device signal monitor' grep -q 'is owned by' "$fixture/pair-signals"
        }
        stop_monitor() { kill "$monitor"; wait "$monitor" 2>/dev/null || true; monitor=; }
        start_connect
        printf '[General]\nname=Andromeda Test Phone\n' >"$phone_home/.config/kdeconnect/config"
        env -i "${phone_env[@]}" "$phone_daemon" >"$fixture/phone.log" 2>&1 &
        phone_pid=$!
        phone_device=/modules/kdeconnect
        wait_for 'fake phone startup' pcall org.freedesktop.DBus.Peer.Ping
        enable_phone
        refresh_phone
        wait_for 'unpaired phone discovery' discovered
        property_is Paired false
        [[ $(dget Type) == *"<'phone'>"* ]]
        peer=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["deviceId"])' "$connect_data/andromeda/connect/state.json")
        phone_device="/modules/kdeconnect/devices/$peer"
        wait_for 'computer discovery on phone' pget isReachable
        # Accept/Reject must not manufacture an incoming request.
        if accept_pair 00000000 >"$fixture/error" 2>&1; then echo 'AcceptPair accepted without request' >&2; exit 1; fi
        grep -q 'no pending request' "$fixture/error"
        if dmethod RejectPair >"$fixture/error" 2>&1; then echo 'RejectPair accepted without request' >&2; exit 1; fi
        grep -q 'no pending request' "$fixture/error"
        if dmethod RequestPair >"$fixture/error" 2>&1; then echo 'Non-Shell caller requested pairing' >&2; exit 1; fi
        grep -q org.freedesktop.DBus.Error.AccessDenied "$fixture/error"
        [[ $(dget PairState) == *"<''>"* ]]
        request_pair
        [[ $(dget PairState) == *"outgoing"* ]]
        dmethod RejectPair >/dev/null
        [[ $(dget PairState) == *"<''>"* ]]
        [[ $(dget VerificationKey) == *"<''>"* ]]
        request_pair
        [[ $(dget PairState) == *"outgoing"* ]]
        local key
        key=$(dget VerificationKey | string_value)
        [[ $key =~ ^[0-9A-F]{8}$ ]]
        if pget verificationKey >"$fixture/phone-key" 2>/dev/null; then
            wait_for 'matching phone verification key' phone_key_matches
        else
            echo 'kdeconnectd does not expose verificationKey; equality check skipped'
        fi
        wait_for 'outgoing pairing confirmation' accept_on_phone
        wait_for 'phone paired' phone_property_is isPaired true
        property_is Connected true
        [[ $(dget VerificationKey) == *"<''>"* ]]
        local trust_file="$connect_data/andromeda/connect/devices/${device##*/}.json"
        [[ $(stat -c %a "$trust_file") == 600 ]]
        [[ $(stat -c %a "$(dirname "$trust_file")") == 700 ]]
        stop_connect
        start_connect
        ccall "$iface.Refresh" >/dev/null
        refresh_phone
        wait_for 'trusted reconnect after restart' property_is Connected true
        property_is Paired true
        wait_for 'phone reconnect after restart' phone_property_is isPaired true
        dmethod Unpair >/dev/null
        wait_for 'local unpair' property_is Paired false
        wait_for 'phone unpair' phone_property_is isPaired false
        [[ ! -f $trust_file ]]
        property_is Reachable true
        start_monitor
        pmethod requestPairing >/dev/null
        wait_for 'incoming PairRequested' grep -q PairRequested "$fixture/pair-signals"
        [[ $(dget PairState) == *"incoming"* ]]
        # Approval is bound to the key the user compared.
        if accept_pair 00000000 >"$fixture/error" 2>&1; then echo 'AcceptPair accepted a stale key' >&2; exit 1; fi
        grep -q 'verification key changed' "$fixture/error"
        key=$(dget VerificationKey | string_value)
        if dmethod AcceptPair "$key" >"$fixture/error" 2>&1; then echo 'Non-Shell caller approved pairing' >&2; exit 1; fi
        grep -q org.freedesktop.DBus.Error.AccessDenied "$fixture/error"
        property_is Paired false
        accept_pair "$key"
        wait_for 'incoming pairing accepted' property_is Paired true
        wait_for 'phone accepted' phone_property_is isPaired true
        grep -q 'PropertiesChanged.*VerificationKey' "$fixture/pair-signals"
        grep -q 'PropertiesChanged.*Paired' "$fixture/pair-signals"
        grep -q 'PropertiesChanged.*Connected' "$fixture/pair-signals"
        phone_features '<@as []>'
        wait_for 'phone feature disabled' property_is Reachable false
        property_is Paired true
        property_is Connected false
        grep -q 'PropertiesChanged.*Reachable' "$fixture/pair-signals"
        enable_phone
        refresh_phone
        wait_for 'phone feature enabled again' property_is Connected true
        stop_monitor
        dmethod Unpair >/dev/null
        wait_for 'phone unpaired before rejection' phone_property_is isPaired false
        # Let the per-device incoming request rate limit elapse.
        sleep 5
        start_monitor
        pmethod requestPairing >/dev/null
        wait_for 'second PairRequested' grep -q PairRequested "$fixture/pair-signals"
        dmethod RejectPair >/dev/null
        wait_for 'rejected locally' property_is Paired false
        wait_for 'rejected on phone' phone_property_is isPaired false
        [[ $(dget VerificationKey) == *"<''>"* ]]
        stop_monitor
        stop_connect
        python3 "$test_session" --pid "$phone_pid"
        wait "$phone_pid" 2>/dev/null || true; phone_pid=

        # Independent first-enable fixtures exercise legacy RSA import and the
        # mismatch fallback without a phone carrying trust from the earlier run.
        local legacy_id=0123456789abcdef0123456789abcdef legacy_cert legacy_key copied
        local scenario
        for scenario in matched mismatched; do
            connect_home="$fixture/$scenario-home"
            connect_config="$connect_home/.config" connect_data="$connect_home/.local/share"
            mkdir -p "$connect_config/andromeda/phone" "$connect_data"
            legacy_cert="$connect_config/andromeda/phone/certificate.pem"
            legacy_key="$connect_config/andromeda/phone/private.pem"
            openssl req -x509 -newkey rsa:2048 -keyout "$legacy_key" -out "$legacy_cert" -sha256 -days 2 -nodes -subj "/CN=$legacy_id" >"$fixture/openssl.log" 2>&1
            if [[ $scenario == mismatched ]]; then openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$legacy_key" >>"$fixture/openssl.log" 2>&1; fi
            chmod 600 "$legacy_cert" "$legacy_key"
            start_connect
            enable_phone
            copied="$connect_data/andromeda/connect/identity/kdeconnect-cert.pem"
            if [[ $scenario == matched ]]; then
                openssl x509 -in "$copied" -noout -subject | grep -q "$legacy_id"
                cmp "$copied" "$legacy_cert"
            else
                if openssl x509 -in "$copied" -noout -subject | grep -q "$legacy_id"; then echo 'Mismatched legacy identity imported' >&2; exit 1; fi
                openssl x509 -in "$copied" -text -noout | grep -q prime256v1
            fi
            stop_connect
        done
        # ImportPairings is refused unless the legacy identity was adopted.
        connect_home="$fixture/import-home"
        connect_config="$connect_home/.config" connect_data="$connect_home/.local/share"
        mkdir -p "$connect_config" "$connect_data"
        start_connect
        enable_phone
        local imported_id=fedcba9876543210fedcba9876543210 cert_literal batch
        openssl req -x509 -newkey rsa:2048 -keyout "$fixture/imported-key.pem" -out "$fixture/imported-cert.pem" -sha256 -days 2 -nodes -subj "/CN=$imported_id" >"$fixture/openssl.log" 2>&1
        cert_literal=$(python3 -c 'import sys; print(repr(open(sys.argv[1]).read()))' "$fixture/imported-cert.pem")
        batch="[('$imported_id', 'Imported Phone', 'phone', $cert_literal)]"
        if import_pairings "$batch" >"$fixture/error" 2>&1; then echo 'Import accepted without legacy identity' >&2; exit 1; fi
        grep -q org.freedesktop.DBus.Error.AccessDenied "$fixture/error"
        stop_connect
        # After adoption (matched fixture): one import, all-or-nothing, then closed for good.
        connect_home="$fixture/matched-home"
        connect_config="$connect_home/.config" connect_data="$connect_home/.local/share"
        start_connect
        batch="[('$imported_id', 'Valid', 'phone', $cert_literal), ('bad', 'Invalid', 'phone', $cert_literal)]"
        if import_pairings "$batch" >"$fixture/error" 2>&1; then echo 'Invalid import accepted' >&2; exit 1; fi
        grep -q org.freedesktop.DBus.Error.InvalidArgs "$fixture/error"
        [[ ! -f $connect_data/andromeda/connect/devices/$imported_id.json ]]
        batch="[('$imported_id', 'Imported Phone', 'phone', $cert_literal)]"
        if ccall "$iface.ImportPairings" "$batch" >"$fixture/error" 2>&1; then echo 'Non-Shell caller imported pairings' >&2; exit 1; fi
        grep -q org.freedesktop.DBus.Error.AccessDenied "$fixture/error"
        [[ ! -f $connect_data/andromeda/connect/devices/$imported_id.json ]]
        import_pairings "$batch" >/dev/null
        device="$root/device/$imported_id"
        property_is Paired true
        property_is Reachable false
        if import_pairings "$batch" >"$fixture/error" 2>&1; then echo 'Second import accepted' >&2; exit 1; fi
        grep -q org.freedesktop.DBus.Error.AccessDenied "$fixture/error"
        stop_connect
        start_connect
        property_is Paired true
        if import_pairings "$batch" >"$fixture/error" 2>&1; then echo 'Import reopened after restart' >&2; exit 1; fi
        stop_connect
        echo 'Connect phone integration: PASS (discovery, verification, pairing, restart, unpair, accept, reject, legacy, one-shot import, key-bound accept)'
    }
    connect_phone_stage "$@"
    exit
fi
binary=$2
fixture=$3
shell_exe=$(test_shell_exe)
export HOME="$fixture/phase0-home"
export XDG_CONFIG_HOME="$HOME/.config"
export XDG_CACHE_HOME="$HOME/.cache"
export XDG_DATA_HOME="$fixture/data"
unset JOURNAL_STREAM
mkdir -p "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"
mkdir -m 700 "$XDG_DATA_HOME"
service=org.gnome.Andromeda.Connect
root=/org/gnome/Andromeda/Connect
iface=org.gnome.Andromeda.Connect1
pid=
monitor=
cleanup() {
    if [[ -n $monitor ]]; then kill "$monitor" 2>/dev/null || true; wait "$monitor" 2>/dev/null || true; fi
    if [[ -n $pid ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
}
trap cleanup EXIT
call() { gdbus call --session --dest "$service" --object-path "$root" --method "$@"; }
get() { call org.freedesktop.DBus.Properties.Get "$iface" "$1"; }
setprop() {
    if [[ $1 == Features ]]; then
        shell_call "$root" org.freedesktop.DBus.Properties.Set "$iface" "$@"
    else
        call org.freedesktop.DBus.Properties.Set "$iface" "$@"
    fi
}
start() {
    ANDROMEDA_CONNECT_TEST_SHELL_EXE="$shell_exe" "$binary" >"$fixture/daemon.log" 2>&1 &
    pid=$!
    for ((i=0; i<100; i++)); do
        if get Version >"$fixture/version" 2>/dev/null; then return; fi
        if ! kill -0 "$pid" 2>/dev/null; then cat "$fixture/daemon.log" >&2; wait "$pid"; exit 1; fi
        sleep 0.1
    done
    echo 'Daemon did not acquire its name' >&2
    exit 1
}
expect_invalid() {
    if setprop "$1" "$2" >"$fixture/error" 2>&1; then
        echo "Invalid $1 accepted" >&2; exit 1
    fi
    grep -q org.freedesktop.DBus.Error.InvalidArgs "$fixture/error"
}
start
[[ $(gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.GetNameOwner "$service") == *':'* ]]
[[ $(cat "$fixture/version") == *'uint32 1'* ]]
[[ $(get Features) == *'@as []'* ]]
[[ $(get Errors) == *'@a{ss} {}'* ]]
[[ $(call org.freedesktop.DBus.ObjectManager.GetManagedObjects) == *'@a{oa{sa{sv}}} {}'* ]]
[[ ! -e $XDG_DATA_HOME/andromeda/connect/identity ]]
# Monitor property signals before changing either writable property.
stdbuf -oL gdbus monitor --session --dest "$service" --object-path "$root" >"$fixture/signals" &
monitor=$!
for ((i=0; i<50; i++)); do
    if grep -q 'is owned by' "$fixture/signals"; then break; fi
    sleep 0.1
done
grep -q 'is owned by' "$fixture/signals"
setprop Features "<['quick-share']>" >/dev/null
shell_call "$root" "$iface.EnableFeature" phone
[[ $(get Features) == *"['quick-share', 'phone']"* ]]
shell_call "$root" "$iface.EnableFeature" phone
[[ $(get Features) == *"['quick-share', 'phone']"* ]]
shell_call "$root" "$iface.DisableFeature" phone
shell_call "$root" "$iface.DisableFeature" phone
[[ $(get Features) == *"['quick-share']"* ]]
for method in EnableFeature DisableFeature; do
    if shell_call "$root" "$iface.$method" bogus >"$fixture/error" 2>&1; then
        echo "$method accepted invalid feature" >&2; exit 1
    fi
    grep -q org.freedesktop.DBus.Error.InvalidArgs "$fixture/error"
done
[[ $(get Features) == *"['quick-share']"* ]]
setprop Features "<['phone', 'phone', 'quick-share']>" >/dev/null
[[ $(get Features) == *"['phone', 'quick-share']"* ]]
expect_invalid Features "<['phone', 'bogus']>"
[[ $(get Features) == *"['phone', 'quick-share']"* ]]
setprop DeviceName "<'电脑 🪐'>" >/dev/null
[[ $(get DeviceName) == *'电脑 🪐'* ]]
expect_invalid DeviceName "<''>"
expect_invalid DeviceName "<'$(python3 -c 'print("x" * 33)')'>"
expect_invalid DeviceName "<'bad\nname'>"
for ((i=0; i<30; i++)); do
    if grep -q 'PropertiesChanged.*Features' "$fixture/signals" && grep -q 'PropertiesChanged.*DeviceName' "$fixture/signals"; then break; fi
    sleep 0.1
done
grep -q 'PropertiesChanged.*Features' "$fixture/signals"
grep -q 'PropertiesChanged.*DeviceName' "$fixture/signals"
kill "$monitor"; wait "$monitor" 2>/dev/null || true
monitor=
state_dir=$XDG_DATA_HOME/andromeda/connect
for path in state.json identity/kdeconnect-cert.pem identity/kdeconnect-key.pem; do
    [[ $(stat -c %a "$state_dir/$path") == 600 ]]
done
[[ $(stat -c %a "$state_dir") == 700 ]]
[[ $(stat -c %a "$state_dir/identity") == 700 ]]
python3 - "$state_dir/state.json" <<'PY'
import json, re, sys
state = json.load(open(sys.argv[1]))
assert re.fullmatch('[a-f0-9]{32}', state['deviceId'])
assert state['features'] == ['phone', 'quick-share']
assert state['deviceName'] == '电脑 🪐'
PY
if command -v openssl >/dev/null; then
    device_id=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["deviceId"])' "$state_dir/state.json")
    openssl x509 -in "$state_dir/identity/kdeconnect-cert.pem" -noout -subject | grep -q "$device_id"
    openssl x509 -in "$state_dir/identity/kdeconnect-cert.pem" -text -noout | grep -q prime256v1
    openssl verify -CAfile "$state_dir/identity/kdeconnect-cert.pem" "$state_dir/identity/kdeconnect-cert.pem" >/dev/null
    openssl x509 -in "$state_dir/identity/kdeconnect-cert.pem" -pubkey -noout >"$fixture/cert-public.pem"
    openssl pkey -in "$state_dir/identity/kdeconnect-key.pem" -pubout >"$fixture/key-public.pem"
    cmp "$fixture/cert-public.pem" "$fixture/key-public.pem"
fi
sha256sum "$state_dir"/identity/*.pem >"$fixture/identity-hashes"
kill -TERM "$pid"; wait "$pid"; pid=
start
[[ $(get Features) == *"['phone', 'quick-share']"* ]]
[[ $(get DeviceName) == *'电脑 🪐'* ]]
sha256sum --check "$fixture/identity-hashes" >/dev/null
# Non-empty Features keeps the daemon alive beyond its configured timeout.
sleep "$((ANDROMEDA_CONNECT_IDLE_SECONDS + 1))"
kill -0 "$pid"
setprop Features '<@as []>' >/dev/null
last_activity=$SECONDS
# Calls to built-in interfaces must re-arm idle too. Issue one halfway through,
# then verify the daemon survives the original deadline.
idle=$ANDROMEDA_CONNECT_IDLE_SECONDS
if (( idle >= 2 )); then
    sleep "$((idle / 2))"
    call org.freedesktop.DBus.Peer.Ping >/dev/null
    last_activity=$SECONDS
    sleep "$((idle / 2))"
    kill -0 "$pid"
fi
# Wait without sending another call; wait's exit status must be zero.
wait "$pid"; pid=
elapsed=$((SECONDS - last_activity))
(( elapsed >= idle - 1 && elapsed <= idle + 5 ))
# Restart once more to check that the empty feature list was persisted.
start
[[ $(get Features) == *'@as []'* ]]
sha256sum --check "$fixture/identity-hashes" >/dev/null
kill -TERM "$pid"; wait "$pid"; pid=
echo 'Connect integration: PASS (properties, signals, identity, restart, idle, SIGTERM)'
