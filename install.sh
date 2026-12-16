#!/usr/bin/env bash

usage() {
    cat <<'EOF'
Usage: bash install.sh [--dry-run] [--skip-deps] [--build-only] [--check-version] [--uninstall] [--help]

  --dry-run     Print the commands without running them.
  --skip-deps   Use build dependencies you installed yourself.
  --build-only  Build an existing checkout and prepare the GNOME Shell drop-in for the next login.
  --check-version  Check the GNOME Shell version and exit.
  --uninstall   Restore stock GNOME and remove Andromeda.
  --help        Show this message.

ANDROMEDA_REF selects a branch or tag (default: stable).
Updates discard local edits in $HOME/.local/share/andromeda-source.

curl -fsSL https://raw.githubusercontent.com/kentallenduke/andromeda/stable/install.sh | bash -s -- --dry-run
EOF
}

run() {
    if [[ $dry_run == true ]]; then
        printf '%q' "$1"
        shift
        if (( $# )); then
            printf ' %q' "$@"
        fi
        printf '\n'
    else
        "$@"
    fi
}

# Keep traps local and clean up the terminal when the throbber ends, even with lastpipe.
throbber() (
    local label=$1 locale=${LC_ALL:-${LC_CTYPE:-${LANG:-}}}
    local frames=('|' / - '\')
    case ${locale,,} in
        *utf-8*|*utf8*) frames=(⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏) ;;
    esac

    local started=$SECONDS frame=0 resized=true pending=''
    local size width elapsed time label_width line status
    trap 'resized=true' WINCH
    trap 'exit 130' INT
    trap 'exit 143' TERM
    trap 'printf "\r\e[K\e[?25h"' EXIT
    printf '\e[?25l'

    while true; do
        if [[ $resized == true ]]; then
            resized=false
            # Read the terminal on stdout without taking input from the command's pipe.
            { size=$(stty size 2>/dev/null); } <&1 || size=
            width=${size##* }
            [[ $width =~ ^[1-9][0-9]*$ ]] || width=80
        fi

        elapsed=$((SECONDS - started))
        printf -v time '%d:%02d' "$((elapsed / 60))" "$((elapsed % 60))"
        # Leave one column free, plus room for the frame and two spaces.
        label_width=$((width - ${#time} - 4))
        printf '\r\e[K'
        if (( label_width >= 0 )); then
            printf '%s %s %s' "${frames[frame]}" "${label:0:label_width}" "$time"
        fi
        frame=$(((frame + 1) % ${#frames[@]}))

        if IFS= read -r -t 0.1 line; then
            printf '\r\e[K%s%s\n' "$pending" "$line"
            pending=''
        else
            status=$?
            pending+=$line
            (( status > 128 )) || break
        fi
    done
    if [[ -n $pending ]]; then
        printf '\r\e[K%s\n' "$pending"
    fi
)

run_with_throbber() {
    local label=$1
    shift
    if [[ $dry_run == true || ! -t 1 ]]; then
        run "$@"
    else
        "$@" 2>&1 | throbber "$label"
    fi
}

install_dependencies() {
    local packages=(meson glib2-devel python3 gjs cargo rust gcc
        python3-cairo python3-gobject librsvg2 python3-numpy python3-pillow
        gstreamer1-plugins-good pipewire-gstreamer git curl)
    local optional=(python3-openvino ddcutil)
    local install
    if command -v dnf >/dev/null; then
        install=(sudo dnf install -y)
    elif command -v pacman >/dev/null; then
        install=(sudo pacman -S --needed --noconfirm)
        # CachyOS package names (check), including ddcutil. OpenVINO availability (check).
        packages=(meson glib2 python gjs rust gcc python-cairo python-gobject librsvg python-numpy
            python-pillow gst-plugins-good gst-plugin-pipewire git curl iw nftables)
        optional=(ddcutil)
    elif command -v apt-get >/dev/null; then
        install=(sudo apt-get install -y)
        # Ubuntu package names (check).
        packages=(meson libglib2.0-bin python3 gjs cargo rustc gcc python3-cairo python3-gi python3-gi-cairo gir1.2-rsvg-2.0
            python3-numpy python3-pil gstreamer1.0-plugins-good gstreamer1.0-pipewire git curl iw nftables)
        # Setup uses Flatpak to get Chromium for Glint. Ubuntu has no Chromium package that Glint can use.
        # The lock screen clock is drawn in Adwaita Sans, which Ubuntu doesn't install.
        optional=(flatpak fonts-adwaita-sans)
    else
        printf 'Install these packages, then rerun with --skip-deps.\n%s\nOptional packages: %s\n' \
            "${packages[*]}" "${optional[*]}" >&2
        return 1
    fi

    echo 'Installing build packages'
    if [[ ${install[1]} == apt-get ]]; then
        run sudo apt-get update
    fi
    run "${install[@]}" "${packages[@]}"
    local package
    for package in "${optional[@]}"; do
        if ! run "${install[@]}" "$package"; then
            printf 'Could not install optional package %s.\n' "$package" >&2
        fi
    done
}

checkout_source() {
    local source=$1 ref=$2 repo=kentallenduke/andromeda
    if [[ -e $source/.git ]]; then
        echo "Updating Andromeda ($ref)"
        run git -C "$source" fetch --prune --tags origin
        local target="refs/remotes/origin/$ref"
        if [[ $dry_run == false ]] && ! git -C "$source" show-ref --verify --quiet "$target"; then
            target="refs/tags/$ref"
        fi
        run git -C "$source" reset --hard "$target"
    else
        echo "Cloning Andromeda ($ref)"
        run mkdir -p -- "${source%/*}"
        if ! run env GIT_TERMINAL_PROMPT=0 git clone --branch "$ref" "https://github.com/$repo.git" "$source"; then
            if ! gh auth status >/dev/null 2>&1; then
                echo 'Could not clone Andromeda. For a private repository, sign in with gh auth login and try again.' >&2
                return 1
            fi
            run env GIT_TERMINAL_PROMPT=0 gh repo clone "$repo" "$source" -- --branch "$ref"
        fi
    fi
}

remove_old_user_sounds() {
    local packaged=/usr/share/sounds/andromeda-os/index.theme
    local data=${XDG_DATA_HOME:-$HOME/.local/share}
    while [[ $data == */ && $data != / ]]; do
        data=${data%/}
    done
    local sounds=${data%/}/sounds
    local theme=$sounds/andromeda-os
    if [[ $dry_run == false && ! -f $packaged ]] || [[ ! -d $theme && ! -L $theme ]]; then
        return 0
    fi
    local parent
    for parent in "$data" "$sounds"; do
        if [[ -L $parent ]]; then
            echo "Warning: Leaving your old Andromeda OS sounds in place because $parent is a symlink." >&2
            return 0
        fi
    done
    if run rm -rf -- "$theme" && [[ $dry_run == false ]]; then
        echo 'Removed the old Andromeda OS sounds from your home folder'
    fi
}

finish_wallpaper_install() {
    local marker=$1 first_install=$2
    local uri="'file:///usr/share/backgrounds/andromeda/andromeda-outline.xml'"
    local slideshow=/usr/share/backgrounds/andromeda/andromeda-outline.xml
    if [[ -e $marker ]]; then
        return 0
    fi
    if [[ $first_install == true ]]; then
        # An older ANDROMEDA_REF installs no slideshow; never point the wallpaper at a missing file.
        if [[ $dry_run == false && ! -f $slideshow ]]; then
            return 0
        fi
        if [[ $dry_run == false ]] &&
            { ! command -v gsettings >/dev/null ||
                ! gdbus call --session --timeout 5 --dest org.freedesktop.DBus \
                    --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.GetId >/dev/null 2>&1; }; then
            echo 'Skipping the stock wallpaper setting because gsettings or the session bus is unavailable.' >&2
            return 0
        fi
        # Set all three keys or none: a locked key would otherwise leave a half-applied wallpaper.
        if [[ $dry_run == false ]] &&
            { [[ $(gsettings writable org.gnome.desktop.background picture-uri) != true ]] ||
                [[ $(gsettings writable org.gnome.desktop.background picture-uri-dark) != true ]] ||
                [[ $(gsettings writable org.gnome.desktop.screensaver picture-uri) != true ]]; }; then
            echo 'Skipping the stock wallpaper setting because a wallpaper key is locked.' >&2
            return 0
        fi
        if ! run gsettings set org.gnome.desktop.background picture-uri "$uri" ||
            ! run gsettings set org.gnome.desktop.background picture-uri-dark "$uri" ||
            ! run gsettings set org.gnome.desktop.screensaver picture-uri "$uri"; then
            echo 'Could not set the stock wallpaper.' >&2
            return 0
        fi
    fi
    if ! run mkdir -p -- "${marker%/*}" || ! run touch -- "$marker"; then
        echo 'Could not record the stock wallpaper installation.' >&2
    fi
}

# Sets the caller's answer and returns 2 if there is no foreground terminal.
ask_terminal() {
    local groups pgid tpgid
    groups=$(ps -o pgid= -o tpgid= -p "$$" 2>/dev/null) || return 2
    IFS=' ' read -r pgid tpgid <<< "$groups"
    [[ $pgid == "$tpgid" && $pgid =~ ^[1-9][0-9]*$ ]] || return 2

    # Under curl | bash, stdin is the installer.
    local prompt=$1 warning=${2:-} queued i status=2
    {
        status=1
        # A timed character read also drains input without a trailing newline.
        for ((i = 0; i < 100; i++)); do
            IFS= read -r -s -n 1000 -t 0.05 -u 3 queued || break
        done
        # If the drain limit was reached, input may still be queued.
        (( i < 100 )) || return 1
        if [[ -n $warning ]]; then
            printf '%s\n' "$warning" >&3 || return 1
        fi
        printf '%s' "$prompt" >&3 && IFS= TMOUT=0 read -r answer <&3
    } 2>/dev/null 3<>/dev/tty || return "$status"
}

enable_andromeda() {
    local key current updated output failed=false
    for key in enabled-extensions disabled-extensions; do
        if [[ $dry_run == true ]]; then
            run gsettings get org.gnome.shell "$key"
            printf 'gsettings set org.gnome.shell %s "$updated" # Only if the list changes.\n' "$key"
            continue
        fi

        if ! current=$(gsettings get org.gnome.shell "$key" 2>/dev/null) ||
            ! updated=$(python3 -I -c '
import ast
import json
import sys

key, value = sys.argv[1:]
uuids = ast.literal_eval(value.removeprefix("@as "))
andromeda = "andromeda@kent"
if key == "enabled-extensions":
    updated = uuids if andromeda in uuids else [*uuids, andromeda]
else:
    updated = [uuid for uuid in uuids if uuid != andromeda]
if updated != uuids:
    print(json.dumps(updated, ensure_ascii=False) if updated else "@as []")
' "$key" "$current" 2>/dev/null); then
            failed=true
            continue
        fi

        # dconf can report a failed write on stderr even when gsettings exits successfully.
        if [[ -n $updated ]] &&
            { ! output=$(gsettings set org.gnome.shell "$key" "$updated" 2>&1) || [[ -n $output ]]; }; then
            failed=true
        fi
    done

    if [[ $failed == true ]]; then
        echo 'Could not turn on Andromeda. Turn it on in the Extensions app after you log back in.' >&2
    fi
    if [[ $dry_run == true ]]; then
        run gnome-extensions enable andromeda@kent
        run gsettings get org.gnome.shell disable-user-extensions
    else
        gnome-extensions enable andromeda@kent >/dev/null 2>&1 || true
        if current=$(gsettings get org.gnome.shell disable-user-extensions 2>/dev/null) &&
            [[ $current == true ]]; then
            echo 'Extensions are turned off in GNOME. Turn on the main switch in the Extensions app after you log back in.' >&2
        fi
    fi
}

boot_animation_program() {
    command -v "$1" >/dev/null || [[ -f $2 && -x $2 ]] || [[ -f $3 && -x $3 ]]
}

uninstall() {
    local system_metadata=$1 owner
    if [[ -z ${DBUS_SESSION_BUS_ADDRESS:-} ]] ||
        ! owner=$(gdbus call --session --timeout 5 --dest org.freedesktop.DBus \
            --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.NameHasOwner org.gnome.Shell 2>/dev/null) ||
        [[ $owner != '(true,)' ]]; then
        echo 'Run the uninstall from a terminal in your GNOME session.' >&2
        return 1
    fi

    local data=${XDG_DATA_HOME:-$HOME/.local/share}
    local metadata=${data%/}/gnome-shell/extensions/andromeda@kent/metadata.json
    if [[ ! -f $metadata ]]; then
        metadata=$system_metadata
    fi
    if [[ ! -f $metadata ]]; then
        echo "Andromeda isn't installed."
        return 0
    fi
    local cli=${metadata%/*}/uninstall-cli.js
    if [[ ! -f $cli ]]; then
        echo "This version of Andromeda can't be uninstalled from the command line. Run the install command to update it, then run this command again, or use Uninstall in Andromeda Settings > About." >&2
        return 1
    fi
    if [[ $dry_run == true ]]; then
        printf 'gjs -m %q </dev/tty\n' "$cli"
        return 0
    fi

    local answer status=0 distro restore
    # shellcheck source=/dev/null
    distro=$(ID=; . /etc/os-release 2>/dev/null && printf '%s' "$ID") || distro=
    if [[ ! -e /run/ostree-booted && -d /usr/share/plymouth/themes/spinner ]] && {
        { [[ $distro =~ ^(fedora|cachyos)$ && ( -f /usr/lib64/plymouth/two-step.so || -f /usr/lib/plymouth/two-step.so ) ]] &&
            boot_animation_program plymouth-set-default-theme /usr/sbin/plymouth-set-default-theme /usr/bin/plymouth-set-default-theme; } ||
        { [[ $distro == ubuntu && ( -f /usr/lib/x86_64-linux-gnu/plymouth/two-step.so ||
            -f /usr/lib/aarch64-linux-gnu/plymouth/two-step.so ) ]] &&
            boot_animation_program update-alternatives /usr/sbin/update-alternatives /usr/bin/update-alternatives &&
            boot_animation_program update-initramfs /usr/sbin/update-initramfs /usr/bin/update-initramfs; }
    }; then
        restore='This restores stock GNOME, including the login screen and boot animation, and removes this extension.'
    else
        restore='This restores the stock GNOME login screen and removes this extension.'
    fi
    ask_terminal 'Uninstall Andromeda? [y/N] ' "$restore It also deletes your clipboard history, Stash pins, Glint sign-ins and downloaded models, and desk names. The files you pinned are not touched. This can't be undone." || status=$?
    if (( status == 2 )); then
        echo 'The uninstall needs a terminal to ask before it starts.' >&2
        return 1
    fi
    if (( status != 0 )) || [[ ${answer,,} != y && ${answer,,} != yes ]]; then
        echo 'Uninstall canceled.'
        return 1
    fi
    if [[ -t 1 ]]; then
        exec gjs -m "$cli" --throbber </dev/tty
    else
        exec gjs -m "$cli" </dev/tty
    fi
}

install_layered() (
    local version_id arch
    # shellcheck source=/dev/null
    version_id=$(. /etc/os-release && printf '%s' "${VERSION_ID:-}") || version_id=
    arch=$(uname -m)
    local no_asset="The latest Andromeda release has no single RPM for Fedora ${version_id:-unknown} on $arch."
    if [[ $arch != x86_64 || ! $version_id =~ ^[0-9]+$ ]]; then
        echo "$no_asset" >&2
        return 1
    fi

    local -a request=(curl -q -fsL --proto '=https' --proto-redir '=https')
    local api=https://api.github.com/repos/kentallenduke/andromeda/releases/latest
    local rpm='<downloaded-rpm>' temp release asset name url digest
    if [[ $dry_run == true ]]; then
        run "${request[@]}" "$api"
    else
        temp=$(mktemp -d) || return 1
        trap 'rm -rf -- "${temp:?}"' EXIT
        trap 'exit 130' INT
        trap 'exit 143' TERM
        if ! "${request[@]}" "$api" -o "$temp/release.json"; then
            echo 'Could not load the latest Andromeda release from GitHub.' >&2
            return 1
        fi
        release=$temp/release.json
        if ! asset=$(python3 -I - "$release" "$version_id" 2>/dev/null <<'PY'
import json
import re
import sys
from urllib.parse import urlsplit

with open(sys.argv[1]) as response:
    assets = json.load(response)['assets']
pattern = rf'andromeda-[0-9][A-Za-z0-9._+~^]*-[A-Za-z0-9._+~^]+\.fc{sys.argv[2]}\.x86_64\.rpm'
matches = [asset for asset in assets if re.fullmatch(pattern, asset['name'])]
if len(matches) != 1:
    sys.exit(1)
asset = matches[0]
url = asset['browser_download_url']
digest = asset.get('digest') or '-'
if urlsplit(url).scheme != 'https' or not re.fullmatch(r'https://[^\s]+', url):
    sys.exit(1)
if digest != '-' and not re.fullmatch(r'sha256:[a-fA-F0-9]{64}', digest):
    sys.exit(1)
print(asset['name'], url, digest.lower())
PY
        ); then
            echo "$no_asset" >&2
            return 1
        fi
        read -r name url digest <<< "$asset"
        rpm=$temp/$name
        if ! "${request[@]}" "$url" -o "$rpm"; then
            echo 'Could not download the Andromeda RPM from GitHub.' >&2
            return 1
        fi
        if [[ $digest != - ]] && ! python3 -I -c '
import hashlib
import sys

with open(sys.argv[1], "rb") as rpm:
    sys.exit(hashlib.file_digest(rpm, "sha256").hexdigest() != sys.argv[2])
' "$rpm" "${digest#sha256:}"; then
            echo 'The downloaded Andromeda RPM does not match the SHA-256 digest from GitHub.' >&2
            return 1
        fi
    fi

    if [[ -f /usr/share/andromeda/packaged-rpm ]]; then
        run sudo rpm-ostree uninstall andromeda "--install=$rpm" || return
    else
        run sudo rpm-ostree install "$rpm" || return
        enable_andromeda
    fi
    echo 'Restart your computer to apply the Andromeda RPM.'
)

install_user_malloc_drop_in() {
    if [[ $dry_run == true || -f $1 ]]; then
        run python3 -I "$1" --user
    fi
}

main() {
    set -euo pipefail
    local dry_run=false skip_deps=false build_only=false check_version=false uninstall_requested=false
    local option
    for option in "$@"; do
        case $option in
            --dry-run) dry_run=true ;;
            --skip-deps) skip_deps=true ;;
            --build-only) build_only=true ;;
            --check-version) check_version=true ;;
            --uninstall) uninstall_requested=true ;;
            --help) usage; return 0 ;;
            *) echo "Unknown option $option" >&2; usage >&2; return 2 ;;
        esac
    done
    if [[ $uninstall_requested == true && ( $build_only == true || $skip_deps == true || $check_version == true ) ]]; then
        echo 'The --uninstall option cannot be combined with --build-only, --skip-deps or --check-version.' >&2
        usage >&2
        return 2
    fi

    if (( EUID == 0 )); then
        echo 'Run the installer as your regular desktop user.' >&2
        return 1
    fi

    local system_metadata=/usr/share/gnome-shell/extensions/andromeda@kent/metadata.json
    if [[ $uninstall_requested == true ]]; then
        uninstall "$system_metadata"
        return
    fi

    local shell_version=unknown shell_major=0 shell_output
    if shell_output=$(gnome-shell --version 2>/dev/null) &&
        [[ $shell_output =~ ^GNOME[[:blank:]]+Shell[[:blank:]]+(([0-9]+)([.-][[:alnum:].+-]+)?)$ ]]; then
        shell_version=${BASH_REMATCH[1]}
        shell_major=${BASH_REMATCH[2]}
    fi
    if (( 10#$shell_major < 51 )); then
        echo "Andromeda needs GNOME 51 or later. This system has GNOME $shell_version." >&2
        return 1
    fi
    if [[ $check_version == true ]]; then
        return 0
    fi

    local source=$HOME/.local/share/andromeda-source
    if [[ $build_only == true ]]; then
        local script=${BASH_SOURCE[0]:-}
        if [[ -n $script && -f $script ]]; then
            local script_dir
            script_dir=$(dirname -- "$(realpath -- "$script")")
            if [[ -e $script_dir/.git ]]; then
                source=$script_dir
            fi
        fi
    else
        local mount_options
        if command -v rpm-ostree >/dev/null && [[ -e /run/ostree-booted ]]; then
            install_layered
            return
        fi
        if command -v rpm-ostree >/dev/null ||
            { mount_options=$(findmnt -n -o OPTIONS -T /usr 2>/dev/null) && [[ ,$mount_options, == *,ro,* ]]; }; then
            echo 'This installer writes to /usr, which is read-only on atomic systems such as Silverblue and Bazzite.' >&2
            return 1
        fi
        if [[ $skip_deps == false ]]; then
            install_dependencies
        fi
        checkout_source "$source" "${ANDROMEDA_REF:-stable}"
    fi

    local setup=(meson setup build --prefix=/usr)
    local malloc_installer=packaging/install-malloc-drop-in.py
    if [[ $dry_run == true || -f $source/$malloc_installer ]]; then
        setup+=(-Dsystem-malloc-drop-in=false)
    fi
    if [[ -d $source/build ]]; then
        # Not --wipe: that deletes the install log uninstall needs before the new build has succeeded.
        setup+=(--reconfigure)
    fi
    run cd -- "$source"
    echo 'Vendoring Andromeda Connect dependencies'
    run_with_throbber 'Vendoring Andromeda Connect dependencies' tools/vendor-connect.sh
    echo 'Building Andromeda'
    if [[ -d $source/build ]]; then
        # Meson rejects a -D option that an older build directory doesn't know; a plain reconfigure adds it first.
        run_with_throbber 'Building Andromeda' meson setup build --prefix=/usr --reconfigure
    fi
    run_with_throbber 'Building Andromeda' "${setup[@]}"
    run_with_throbber 'Building Andromeda' meson compile -C build
    if [[ $build_only == true ]]; then
        # The installed updater reloads the user manager after the system install.
        install_user_malloc_drop_in "$malloc_installer"
        return 0
    fi

    echo 'Installing Andromeda'
    local marker=${XDG_STATE_HOME:-$HOME/.local/state}/andromeda/stock-wallpaper-set
    local system_copy_absent=false first_install=false
    if [[ ! -e $system_metadata ]]; then
        system_copy_absent=true
    fi
    if [[ $system_copy_absent == true && ! -e $marker ]]; then
        first_install=true
    fi
    local install_status=0
    run sudo flock /run/andromeda-install.lock meson install -C build || install_status=$?
    if (( install_status == 0 )); then
        remove_old_user_sounds
    fi
    run sudo chown -R -- "$EUID:$(id -g)" build
    if (( install_status != 0 )); then
        return "$install_status"
    fi
    finish_wallpaper_install "$marker" "$first_install"
    # Swoop Share saves received files here (spec 59); the daemon recreates it if it goes missing.
    local downloads
    downloads=$(xdg-user-dir DOWNLOAD 2>/dev/null) || downloads=
    downloads=${downloads%/}
    [[ $downloads == /* && $downloads != "${HOME%/}" ]] || downloads=$HOME/Downloads
    if ! run mkdir -p -- "$downloads/Swoop Share"; then
        echo 'Could not create the Swoop Share folder; Swoop Share creates it when files arrive.' >&2
    fi
    run sudo udevadm control --reload || echo 'Could not reload udev rules; replug the Logi Bolt receiver' >&2
    run sudo udevadm trigger --subsystem-match=hidraw --action=change || echo 'Could not reload udev rules; replug the Logi Bolt receiver' >&2

    install_user_malloc_drop_in "$malloc_installer"
    if command -v systemctl >/dev/null && run systemctl --user daemon-reload 2>/dev/null; then
        if ! run systemctl --user try-restart andromeda-connectd.service; then
            echo 'Could not restart Andromeda Connect.' >&2
        fi
    fi

    echo 'Enabling Andromeda'
    enable_andromeda
    run python3 -c 'import json; version = json.load(open("metadata.json"))["version-name"]; print(f"Installed Andromeda {version}")'
    run git log -1 --format='Commit %H'
    if [[ $system_copy_absent == true ]]; then
        echo 'Log out and log back in. Andromeda will ask you to finish setting it up.'
    else
        echo 'Log out and log back in to finish updating Andromeda.'
    fi
}

# Braces: a download cut off after "main" must not run it.
{ main "$@"; }
