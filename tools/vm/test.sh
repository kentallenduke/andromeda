#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
umask 077

uuid=andromeda@kent
extension=/usr/share/gnome-shell/extensions/$uuid
sound_index=/usr/share/sounds/andromeda-os/index.theme
wallpaper=/usr/share/backgrounds/andromeda/andromeda-outline.xml
gdm_config=/etc/dconf/db/gdm.d/90-andromeda
gdm_locks=/etc/dconf/db/gdm.d/locks/90-andromeda
public_repo=https://github.com/kentallenduke/andromeda.git
public_installer=https://raw.githubusercontent.com/kentallenduke/andromeda/stable/install.sh
state=${XDG_STATE_HOME:-"$HOME/.local/state"}/andromeda-vm-test
data=${XDG_DATA_HOME:-"$HOME/.local/share"}
kit=$(dirname -- "$(realpath -- "${BASH_SOURCE[0]}")")
checks=install

usage() {
    echo 'Usage: bash test.sh [uninstall] [--dry-run]'
}

die() {
    printf '%s\n' "$1" >&2
    exit 1
}

exists() {
    stat -- "$1" >/dev/null 2>&1
}

atomic_system() {
    command -v rpm-ostree >/dev/null && exists /run/ostree-booted
}

set_stage() {
    printf '%s\n' "$1" > "$state/stage.new"
    mv -T -- "$state/stage.new" "$state/stage"
    stage=$1
}

read_release() {
    local release key value build=''
    distro=unknown
    version=''
    release=$(cat /etc/os-release)
    while IFS='=' read -r key value; do
        value=${value#\"}
        value=${value%\"}
        value=${value#\'}
        value=${value%\'}
        [[ $value =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || continue
        case $key in
            ID) distro=$value ;;
            VERSION_ID) version=$value ;;
            BUILD_ID) build=$value ;;
        esac
    done <<< "$release"
    version=${version:-${build:-rolling}}
}

install_route() {
    if atomic_system; then
        if [[ -f $kit/andromeda.rpm ]]; then
            echo local-rpm
        else
            echo release-rpm
        fi
    elif [[ -f $kit/source.tar.gz ]]; then
        echo archive
    else
        echo public-source
    fi
}

shell_mode() {
    local reply mode parent=unknown
    if reply=$(gdbus call --session --timeout 5 --dest org.gnome.Shell \
        --object-path /org/gnome/Shell --method org.gnome.Shell.Eval \
        '[Main.sessionMode.currentMode, Main.sessionMode.parentMode]' 2>/dev/null) &&
        [[ $reply == '(true,'* && $reply =~ \"([a-zA-Z0-9_-]+)\" ]]; then
        mode=${BASH_REMATCH[1]}
        [[ $reply != *'",'*'"user"]'* ]] || parent=user
        printf '%s\t%s\t%s\n' "$mode" "$parent" 'Main.sessionMode'
    elif [[ ${GNOME_SHELL_SESSION_MODE:-} =~ ^[a-zA-Z0-9_-]+$ ]]; then
        printf '%s\tunknown\t%s\n' "$GNOME_SHELL_SESSION_MODE" 'GNOME_SHELL_SESSION_MODE'
    else
        printf 'unknown\tunknown\tunavailable\n'
    fi
}

bus_call() {
    gdbus call --session --timeout 5 --dest org.freedesktop.DBus \
        --object-path /org/freedesktop/DBus --method "org.freedesktop.DBus.$1" "${@:2}"
}

session_stamp() {
    local session=${XDG_SESSION_ID:-} reply
    if [[ -z $session ]]; then
        reply=$(bus_call GetConnectionUnixProcessID org.gnome.Shell 2>/dev/null) || return
        [[ $reply =~ ^\(uint32\ ([0-9]+),\)$ ]] || return 1
        session=${BASH_REMATCH[1]}
    fi
    printf '%s:%s\n' "$boot" "$session"
}

record_session() {
    local session
    session=$(session_stamp) || die 'Open a terminal in your GNOME session and run the command again.'
    printf '%s\n' "$session" > "$state/session"
}

wait_for_login() {
    local previous current
    previous=$(<"$state/session")
    if [[ $route == *-rpm && $stage != rpm-enabled ]]; then
        if [[ ${previous%%:*} == "$boot" ]]; then
            echo 'Restart, then run it again.'
            return 1
        fi
    else
        current=$(session_stamp) || die 'Open a terminal in your GNOME session and run the command again.'
        if [[ $previous == "$current" ]]; then
            echo 'Log out, log in, run it again.'
            return 1
        fi
    fi
}

# Keep baseline settings and filenames in private state. Reports only describe comparisons.
install_paths() {
    printf '%s\n' \
        "$extension" "$sound_index" "${sound_index%/*}" "${wallpaper%/*}" \
        /usr/share/andromeda /usr/share/icons/Andromeda /usr/local/share/icons/Andromeda \
        /usr/share/glib-2.0/schemas/20_andromeda.gschema.override \
        /usr/share/gnome-background-properties/andromeda.xml \
        /usr/share/dbus-1/services/org.gnome.Andromeda.{Connect,Promotion}.service \
        /usr/share/applications/org.gnome.Andromeda.Promotion.desktop \
        /usr/share/polkit-1/actions/io.github.kentallenduke.Andromeda.policy \
        /usr/libexec/andromeda /usr/libexec/andromeda-admin /usr/libexec/andromeda-connectd \
        /usr/lib/andromeda /usr/lib/andromeda-connectd /usr/lib/andromeda-admin \
        /usr/lib/systemd/user/andromeda-{connectd,wifi-direct-add,wifi-direct-del,promote}.service \
        /usr/lib/systemd/user/andromeda-promote.timer \
        /usr/lib/systemd/system/{,graphical.target.wants/}andromeda-wallpaper.service \
        /usr/lib/udev/rules.d/70-andromeda-logitech-bolt.rules \
        /usr/lib/firewalld/zones/andromeda-quickshare.xml \
        /etc/NetworkManager/conf.d/50-andromeda-quickshare.conf \
        /etc/{chromium,opt/chrome,opt/edge}/native-messaging-hosts/io.github.kentallenduke.andromeda_stash.json \
        /usr/lib{,64,/x86_64-linux-gnu}/mozilla/native-messaging-hosts/io.github.kentallenduke.andromeda_stash.json \
        /usr/share/{chromium,microsoft-edge}/extensions/capgaddkbamplhgooopknikmbilgjdgd.json \
        /etc/opt/chrome/policies/managed/00-andromeda-stash.json /etc/firefox/policies/policies.json \
        /etc/dconf/profile/gdm "$gdm_config" "$gdm_locks" /var/lib/andromeda \
        "$data/gnome-shell/extensions/$uuid" "$data/sounds/andromeda-os"
}

file_inventory() {
    local -a paths=()
    local path
    while IFS= read -r path; do
        if exists "$path"; then paths+=("$path"); fi
    done < <(install_paths)
    if (( ${#paths[@]} )); then
        find "${paths[@]}" -xdev \( -type f -o -type l \) -print | sort -u
    fi
}

enabled_extensions() {
    gnome-extensions list --enabled | sort -u
}

ensure_dconf() {
    if command -v dconf >/dev/null; then
        return
    fi
    if command -v apt-get >/dev/null; then
        logged install sudo apt-get update && logged install sudo apt-get install -y dconf-cli
    else
        die 'Install the dconf command before recording the GNOME settings.'
    fi
}

baseline() {
    local downloads path
    ensure_dconf
    gnome-shell --version > "$state/gnome"
    shell_mode > "$state/mode"
    enabled_extensions > "$state/enabled"
    dconf dump /org/gnome/ > "$state/dconf"
    file_inventory > "$state/files"
    downloads=$(xdg-user-dir DOWNLOAD 2>/dev/null) || downloads=''
    [[ $downloads == /* && $downloads != "$HOME" ]] || downloads=$HOME/Downloads
    {
        for path in "$HOME/.local/share/andromeda-source" "$downloads/Swoop Share" \
            "$data/sounds/andromeda-os" "${XDG_STATE_HOME:-"$HOME/.local/state"}/andromeda"; do
            if exists "$path"; then
                find "$path" -xdev \( -type f -o -type l \) -print
            fi
        done
    } | sort -u > "$state/installer-workspace"
    printf '%s\n' "$distro $version" > "$state/distribution"
}

sanitize() {
    python3 -I -c '
import os
import pwd
import re
import shlex
import socket
import sys
from urllib.parse import quote

account = pwd.getpwuid(os.getuid())
home = os.environ["HOME"]
homes = {home, os.path.realpath(home), account.pw_dir}
hostname = socket.gethostname()
names = {account.pw_name, os.getenv("USER"), os.getenv("LOGNAME"), hostname, hostname.split(".")[0]}
identities = sorted(filter(None, names), key=len, reverse=True)
personal = re.compile(r"(?<![\w-])(?:" + "|".join(map(re.escape, identities)) + r")(?![\w-])", re.I)
home_forms = {value for path in homes - {"", "/"}
              for value in (path, quote(path), quote(path, safe=""), shlex.quote(path))}
home_forms = sorted(home_forms, key=len, reverse=True)
for line in sys.stdin:
    line = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", line)
    for path in home_forms:
        line = line.replace(path, "~")
    sys.stdout.write(personal.sub("[redacted]", line))
'
}

record() {
    local status=$1 check=$2 evidence=$3
    evidence=${evidence//$'\n'/ }
    evidence=${evidence//$'\t'/ }
    printf '%s\t%s\t%s\n' "$status" "$check" "$evidence" >> "$state/$checks.tsv"
    printf '%s %s. %s\n' "$status" "$check" "$evidence" | sanitize
}

write_results() {
    local out=$kit probe item mode parent method
    if probe=$(mktemp "$kit/.andromeda-write.XXXXXXXX" 2>/dev/null); then
        rm -f -- "${probe:?}"
    else
        out=$HOME
        printf 'The ANDROMEDA disk is read-only or unavailable. Saving the report and logs in your home folder.\n'
    fi
    mkdir -p -- "$out/logs"
    {
        printf '# Andromeda VM test on %s %s\n\n' "$distro" "$version"
        IFS=$'\t' read -r mode parent method < "$state/mode"
        printf 'Baseline GNOME was %s. Session mode was %s with parent %s (%s).\n\n' \
            "$(<"$state/gnome")" "$mode" "$parent" "$method"
        printf '| Result | Check | Evidence |\n| --- | --- | --- |\n'
        for item in install desktop uninstall stock; do
            if [[ -f $state/$item.tsv ]]; then
                cat -- "$state/$item.tsv"
            fi
        done | awk -F '\t' '
            {
                gsub(/[|]/, "\\\\|", $3)
                gsub(/</, "\\&lt;", $3)
                row = "| " $1 " | " $2 " | " $3 " |\n"
                rows[$1] = rows[$1] row
            }
            END { printf "%s%s%s", rows["FAIL"], rows["PASS"], rows["SKIP"] }'
    } | sanitize > "$out/andromeda-$distro-$version.md"
    for item in install.log uninstall.log journal.log; do
        if [[ -f $state/logs/$item ]]; then
            cp -- "$state/logs/$item" "$out/logs/$item"
        fi
    done
    if [[ $out == "$kit" ]]; then
        printf 'Saved andromeda-%s-%s.md and logs on the ANDROMEDA disk.\n' "$distro" "$version"
    else
        printf 'Saved andromeda-%s-%s.md and logs in your home folder.\n' "$distro" "$version"
    fi
}

logged() {
    local log=$1 raw status=0
    shift
    raw=$(mktemp "$state/.output.XXXXXXXX")
    # Show output as it arrives, so prompts are visible. Only the saved log is sanitized.
    "$@" 2>&1 | tee "$raw" || status=$?
    sanitize < "$raw" >> "$state/logs/$log.log"
    rm -f -- "${raw:?}"
    return "$status"
}

bootstrap_git() {
    if command -v git >/dev/null; then
        return
    elif command -v dnf >/dev/null; then
        sudo dnf install -y git
    elif command -v pacman >/dev/null; then
        sudo pacman -S --needed --noconfirm git
    elif command -v apt-get >/dev/null; then
        sudo apt-get update && sudo apt-get install -y git
    else
        echo 'Install Git before using the source archive.' >&2
        return 1
    fi
}

archive_source() (
    local tmp commit
    [[ ! -f $state/source/install.sh ]] || return 0
    tmp=$(mktemp -d "$state/.source.XXXXXXXX") || return
    trap 'rm -rf -- "${tmp:?}"' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    tar -xzf "$kit/source.tar.gz" -C "$tmp" || return
    [[ -f $tmp/install.sh ]] || { echo 'The archive does not contain install.sh.' >&2; return 1; }
    commit=$(python3 -I -c '
import sys
import tarfile

with tarfile.open(sys.argv[1], "r:gz") as archive:
    print(archive.pax_headers.get("comment", ""))
' "$kit/source.tar.gz") || return
    if [[ $commit =~ ^[a-f0-9]{40}$ || $commit =~ ^[a-f0-9]{64}$ ]]; then
        printf 'Source archive commit %s\n' "$commit"
    fi
    # An archive excludes Git history. Give the installer a local stable branch to clone.
    git -C "$tmp" init -q --initial-branch=stable || return
    git -C "$tmp" add -f -- . || return
    git -C "$tmp" -c user.name=Andromeda -c user.email=vm-kit@localhost \
        -c commit.gpgSign=false -c core.hooksPath=/dev/null commit -qm 'Andromeda VM source archive' || return
    mv -T -- "$tmp" "$state/source"
)

fetch_installer() {
    if [[ -f $state/install.sh ]]; then
        return
    fi
    if command -v curl >/dev/null; then
        curl -q -fsSL --proto '=https' --proto-redir '=https' "$public_installer" \
            --output "$state/install.sh.new" || return
    else
        wget -q --https-only -O "$state/install.sh.new" "$public_installer" || return
    fi
    mv -T -- "$state/install.sh.new" "$state/install.sh"
}

uninstall_script() {
    if [[ -f $state/source/install.sh ]]; then
        bash "$state/source/install.sh" --uninstall
    elif [[ $route == local-rpm && -f $kit/source.tar.gz ]]; then
        tar -xOzf "$kit/source.tar.gz" install.sh > "$state/install.sh.new" || return
        mv -T -- "$state/install.sh.new" "$state/install.sh" || return
        bash "$state/install.sh" --uninstall
    else
        fetch_installer && bash "$state/install.sh" --uninstall
    fi
}

install_guest() {
    case $route in
        local-rpm)
            if [[ $(rpm -qp --queryformat '%{NAME}' "$kit/andromeda.rpm") != andromeda ]]; then
                echo 'The kit RPM must be the Andromeda package.' >&2
                return 1
            fi
            sudo rpm-ostree install "$kit/andromeda.rpm" ;;
        archive)
            bootstrap_git && archive_source || return
            ANDROMEDA_REF=stable GIT_CONFIG_COUNT=1 \
                GIT_CONFIG_KEY_0="url.$state/source.insteadOf" GIT_CONFIG_VALUE_0="$public_repo" \
                bash "$state/source/install.sh" || return
            git -C "$HOME/.local/share/andromeda-source" remote set-url origin "$state/source" ;;
        public-source|release-rpm)
            fetch_installer && ANDROMEDA_REF=stable bash "$state/install.sh" ;;
    esac
}

extension_state() {
    local info
    info=$(gnome-extensions info "$uuid" 2>/dev/null) || return
    awk -F ': *' '$1 ~ /^[[:space:]]*State$/ {print $2; exit}' <<< "$info"
}

check_extension() {
    local current
    current=$(extension_state) || current=unavailable
    if [[ $current == ACTIVE ]]; then
        record PASS 'Andromeda extension' 'gnome-extensions reports State: ACTIVE.'
    else
        record FAIL 'Andromeda extension' "gnome-extensions reports state ${current:-unknown}."
    fi
}

check_session_mode() {
    local mode parent method
    IFS=$'\t' read -r mode parent method < <(shell_mode)
    if [[ $mode == user || $parent == user || ( $mode == ubuntu && $parent == unknown ) ]]; then
        record PASS 'GNOME Shell session mode' "$mode, parent $parent ($method)."
    elif [[ $mode == unknown ]]; then
        record SKIP 'GNOME Shell session mode' 'Shell D-Bus evaluation and the session-mode environment variable were unavailable.'
    else
        record FAIL 'GNOME Shell session mode' "$mode, parent $parent ($method)."
    fi
}

check_installed_files() {
    local path missing=()
    local expected=("$extension/metadata.json" "$extension/uninstall-cli.js" "$extension/schemas/gschemas.compiled"
        "$sound_index" "$wallpaper" /usr/share/dbus-1/services/org.gnome.Andromeda.Connect.service)
    if [[ $route == *-rpm ]]; then
        expected+=(/usr/share/andromeda/packaged-rpm)
    fi
    for path in "${expected[@]}"; do
        exists "$path" || missing+=("$path")
    done
    if (( ${#missing[@]} )); then
        record FAIL 'Installed files' "Missing: ${missing[*]}."
    else
        record PASS 'Installed files' 'Found extension metadata, uninstall CLI, schemas, sound theme, wallpaper, and Connect service files.'
    fi
}

check_sound() {
    local theme
    if ! theme=$(gsettings get org.gnome.desktop.sound theme-name 2>/dev/null); then
        record SKIP 'Sound theme' 'The GNOME sound setting was unavailable.'
    elif [[ $theme == "'andromeda'" || $theme == "'andromeda-os'" ]]; then
        record PASS 'Sound theme' "GNOME uses $theme."
    else
        record FAIL 'Sound theme' "GNOME uses $theme."
    fi
}

check_login_screen() {
    if ! exists "$gdm_config" && ! exists "$gdm_locks"; then
        record SKIP 'Login screen settings' 'Andromeda login customization has not been configured.'
    elif grep -qE "^enabled-extensions=.*$uuid" "$gdm_config" &&
        grep -Fxq "theme-name='andromeda-os'" "$gdm_config" &&
        grep -Fxq '/org/gnome/shell/enabled-extensions' "$gdm_locks"; then
        record PASS 'Login screen settings' 'The GDM drop-in enables Andromeda, selects its sound theme, and locks the extension list.'
    else
        record FAIL 'Login screen settings' 'The GDM drop-in or its locks are missing expected settings.'
    fi
}

check_connect() {
    local reply status load_state
    load_state=$(systemctl --user show --property=LoadState --value andromeda-connectd.service 2>/dev/null) || load_state=''
    if [[ $load_state != loaded ]]; then
        record FAIL 'Andromeda Connect' "The systemd user service reports ${load_state:-unavailable}."
    elif reply=$(bus_call StartServiceByName org.gnome.Andromeda.Connect 0 2>/dev/null) &&
        [[ $reply == '(uint32 1,)' || $reply == '(uint32 2,)' ]] &&
        status=$(systemctl --user is-active andromeda-connectd.service) && [[ $status == active ]]; then
        record PASS 'Andromeda Connect' 'D-Bus activation succeeded and the systemd user service is active.'
    else
        record FAIL 'Andromeda Connect' 'D-Bus could not activate a running andromeda-connectd.service.'
    fi
}

check_replaced_extensions() {
    local enabled candidate id setting checked=() still_enabled=()
    local candidates=(
        'ubuntu-dock@ubuntu.com' 'dash-to-dock@micxgx.gmail.com' 'dash-to-panel@jderose9.github.com'
        'tiling-assistant@ubuntu.com' 'tiling-assistant@leleat-on-github' 'tilingshell@ferrarodomenico.com'
        'ubuntu-appindicators@ubuntu.com system-tray-enabled' 'appindicatorsupport@rgcjonas.gmail.com system-tray-enabled'
        'ding@rastersoft.com desktop-icons-enabled' 'gtk4-ding@smedius.gitlab.com desktop-icons-enabled'
    )
    if ! enabled=$(enabled_extensions); then
        record SKIP 'Replaced extensions' 'gnome-extensions could not list enabled extensions.'
        return
    fi
    for candidate in "${candidates[@]}"; do
        read -r id setting <<< "$candidate"
        if [[ -n $setting ]] &&
            [[ $(gsettings --schemadir "$extension/schemas" get org.gnome.shell.extensions.andromeda "$setting" 2>/dev/null) != true ]]; then
            continue
        fi
        if [[ $'\n'$enabled$'\n' == *$'\n'"$id"$'\n'* ]]; then
            still_enabled+=("$id")
        elif grep -Fxq -- "$id" "$state/enabled"; then
            checked+=("$id")
        fi
    done
    if (( ${#still_enabled[@]} )); then
        record FAIL 'Replaced extensions' "Still enabled: ${still_enabled[*]}."
    elif (( ${#checked[@]} )); then
        record PASS 'Replaced extensions' "Disabled: ${checked[*]}."
    else
        record SKIP 'Replaced extensions' 'No enabled extensions were replaced.'
    fi
}

check_journal() {
    local log=$state/logs/journal.log
    if ! journalctl --user -b --no-pager -o json --output-fields=MESSAGE |
        python3 -I -c '
import json
import re
import sys

for record in sys.stdin:
    message = json.loads(record).get("MESSAGE", "")
    if isinstance(message, str) and "andromeda" in message.lower() and re.search("JS ERROR|CRITICAL", message, re.I):
        for line in message.splitlines():
            if re.search("andromeda|JS ERROR|CRITICAL", line, re.I):
                print(line)
' | sanitize > "$log"; then
        record SKIP 'GNOME Shell journal' 'The current user journal could not be read.'
    elif [[ -s $log ]]; then
        record FAIL 'GNOME Shell journal' 'Found JS ERROR or CRITICAL messages mentioning Andromeda in logs/journal.log.'
    else
        record PASS 'GNOME Shell journal' 'No JS ERROR or CRITICAL messages mentioning Andromeda in the current user journal.'
    fi
}

check_coredumps() {
    local output
    if ! command -v coredumpctl >/dev/null; then
        record SKIP 'GNOME Shell coredumps' 'coredumpctl is unavailable.'
    elif output=$(coredumpctl --no-pager --no-legend list "_BOOT_ID=${boot//-/}" COREDUMP_COMM=gnome-shell 2>&1); then
        if [[ -n $output ]]; then
            record FAIL 'GNOME Shell coredumps' 'coredumpctl found a GNOME Shell crash on this boot.'
        else
            record PASS 'GNOME Shell coredumps' 'coredumpctl found no GNOME Shell crashes on this boot.'
        fi
    elif [[ $output == 'No coredumps found.' ]]; then
        record PASS 'GNOME Shell coredumps' 'coredumpctl found no GNOME Shell crashes on this boot.'
    else
        record SKIP 'GNOME Shell coredumps' 'coredumpctl could not read crash records.'
    fi
}

ask() {
    local check=$1 question=$2 answer detail
    while true; do
        printf '%s [y/n/s] ' "$question"
        if ! IFS= read -r answer; then
            printf '\n'
            record SKIP "$check" 'No answer was entered.'
            return
        fi
        case ${answer,,} in
            y|yes) record PASS "$check" 'Checked by the tester.'; return ;;
            n|no)
                printf 'What went wrong? '
                IFS= read -r detail || detail=''
                record FAIL "$check" "${detail:-The tester reported a failure.}"
                return ;;
            s|skip) record SKIP "$check" 'Skipped by the tester.'; return ;;
            *) echo 'Answer yes, no, or skip.' ;;
        esac
    done
}

desktop_checks() {
    checks=desktop
    : > "$state/$checks.tsv"
    check_extension
    check_session_mode
    check_installed_files
    check_sound
    check_login_screen
    check_connect
    check_replaced_extensions
    check_journal
    check_coredumps

    ask 'Taskbar' 'Is the Andromeda taskbar visible?'
    ask 'App drawer' 'Does the app drawer open?'
    ask 'Quick Settings' 'Does Quick Settings open with the Andromeda layout?'
    ask 'Overview and desks' 'Do the overview and desks work?'
    ask 'Notifications' 'Do notifications appear in the Andromeda style?'
    ask 'Lock screen' 'Can you lock and unlock with the Andromeda lock screen?'
    ask 'Wallpaper picker' 'Does the wallpaper picker open and apply a wallpaper?'
    ask 'Light and dark themes' 'Does the desktop recolor when you switch between light and dark?'
    ask 'Glint' 'Does Glint open?'
    ask 'Screenshot tool' 'Does the screenshot tool take a screenshot?'
    ask 'Sounds' 'Can you hear the Andromeda sounds?'
    ask 'Login screen' 'Did the Andromeda login screen appear after restarting?'

    write_results
    set_stage tested
    echo 'Run bash test.sh uninstall when you are ready to uninstall Andromeda.'
}

uninstall_guest() {
    if [[ ! -f $state/session-cleaned ]]; then
        uninstall_script || return
        touch -- "$state/session-cleaned" || return
    fi
    if [[ $route == *-rpm ]]; then
        sudo rpm-ostree uninstall andromeda
    fi
}

compare_baseline() {
    local check=$1 saved=$2
    shift 2
    if ! "$@" > "$state/after-$saved"; then
        record SKIP "$check" 'The current state could not be read.'
    elif cmp -s -- "$state/$saved" "$state/after-$saved"; then
        record PASS "$check" 'Matches the preinstall snapshot.'
    else
        record FAIL "$check" 'Differs from the preinstall snapshot.'
    fi
}

stock_checks() {
    checks=stock
    : > "$state/$checks.tsv"
    compare_baseline 'Stock session mode' mode shell_mode
    compare_baseline 'Stock enabled extensions' enabled enabled_extensions
    compare_baseline 'Stock GNOME dconf settings' dconf dconf dump /org/gnome/
    compare_baseline 'Stock installed files and greeter settings' files file_inventory
    write_results
    set_stage done
}

dry_run() {
    local action=$1
    printf 'Current stage: %s. Planned install route: %s.\n' "$stage" "$route"
    if [[ $action == uninstall && $stage != tested ]]; then
        echo 'Uninstall is available after the desktop checks.'
    elif [[ $action == uninstall ]]; then
        echo 'Run install.sh --uninstall in the GNOME session and record the result.'
        if [[ $route == *-rpm ]]; then
            echo 'Remove the RPM layer with rpm-ostree and ask for a restart.'
        else
            echo 'Ask for a fresh login.'
        fi
    else
        case $stage in
            install)
                echo 'Record the distro, GNOME version, session mode, enabled extensions, dconf and file inventory, then install.'
                echo 'After a fresh session, run automatic checks and ask the desktop questions.'
                echo 'After the uninstall command and another fresh session, compare stock GNOME with the baseline.' ;;
            installed|rpm-enabled) echo 'Wait for a fresh session, enable a locally layered RPM if needed, run the automatic checks, and ask the desktop questions.' ;;
            tested) echo 'Wait for the uninstall command.' ;;
            uninstalled) echo 'Wait for a fresh session, compare against the baseline, and update the report.' ;;
            done) echo 'The test is complete.' ;;
        esac
    fi
}

main() {
    local action=run dry=false option stage=install route boot
    if (( $# == 1 )) && [[ $1 == --help || $1 == -h ]]; then
        usage
        return
    fi
    for option in "$@"; do
        case $option in
            --dry-run) [[ $dry == false ]] || { usage >&2; return 2; }; dry=true ;;
            uninstall) [[ $action == run ]] || { usage >&2; return 2; }; action=uninstall ;;
            *) usage >&2; return 2 ;;
        esac
    done
    [[ ! -f $state/stage ]] || stage=$(<"$state/stage")
    if [[ $action == uninstall && $dry == false && $stage != tested ]]; then
        die 'Run the desktop checks before uninstalling.'
    fi
    route=$(install_route)
    [[ ! -f $state/route ]] || route=$(<"$state/route")
    if [[ $dry == true ]]; then
        dry_run "$action"
        return
    fi
    mkdir -p -- "$state/logs"
    exec 9>"$state/lock"
    flock -n 9 || die 'Another Andromeda VM test is running.'
    [[ ! -f $state/stage ]] || stage=$(<"$state/stage")
    [[ ! -f $state/route ]] || route=$(<"$state/route")
    if [[ $action == uninstall && $stage != tested ]]; then
        die 'Run the desktop checks before uninstalling.'
    fi
    read_release
    boot=$(cat /proc/sys/kernel/random/boot_id)
    if [[ $action == uninstall ]]; then
        checks=uninstall
        : > "$state/$checks.tsv"
        record_session
        printf 'If the uninstaller asks to restart now, answer no so this script can finish saving results.\n'
        if logged uninstall uninstall_guest; then
            record PASS 'Uninstall' 'The documented uninstall completed.'
            set_stage uninstalled
            write_results
            if [[ $route == *-rpm ]]; then
                echo 'Restart, then run it again.'
            else
                echo 'Log out, log in, run it again.'
            fi
        else
            record FAIL 'Uninstall' 'The uninstall did not finish. See logs/uninstall.log.'
            write_results
            return 1
        fi
        return
    fi
    case $stage in
        install)
            if [[ ! -f $state/route ]]; then
                baseline
                printf '%s\n' "$route" > "$state/route"
            fi
            record_session
            : > "$state/install.tsv"
            if logged install install_guest; then
                record PASS 'Install' "The installer completed using $route."
                set_stage installed
                write_results
            else
                record FAIL 'Install' "The installer failed using $route. See logs/install.log."
                write_results
                return 1
            fi
            if [[ $route == *-rpm ]]; then
                echo 'Restart, then run it again.'
            else
                echo 'Log out, log in, run it again.'
            fi ;;
        installed|rpm-enabled)
            wait_for_login || return 0
            if [[ $route == local-rpm && $stage == installed ]]; then
                gnome-extensions enable "$uuid" || die 'Could not enable the layered extension. Confirm the new deployment booted.'
                record_session
                set_stage rpm-enabled
                echo 'Log out, log in, run it again.'
            else
                desktop_checks
            fi ;;
        tested) echo 'Run bash test.sh uninstall when you are ready to uninstall Andromeda.' ;;
        uninstalled)
            wait_for_login || return 0
            stock_checks ;;
        done) echo 'The Andromeda VM test is complete.' ;;
        *) die 'The VM test state is invalid.' ;;
    esac
}

main "$@"
