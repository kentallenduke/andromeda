# Fedora 45 / GNOME Shell 51
Name:           andromeda
Version:        1
# Keep this in sync with metadata.json's version.
Release:        68%{?dist}
Summary:        Andromeda desktop extension
License:        GPL-3.0-only AND Apache-2.0 AND MIT AND BSD-3-Clause AND CC-BY-4.0 AND ISC AND LGPL-2.1-or-later AND Unicode-3.0
Source0:        %{name}-%{version}.tar.gz
Source1:        andromeda-connect-vendor-%{version}.tar.zst

# Keep build outputs outside the helper's source/hash tree.
%global _vpath_builddir ../%{name}-%{version}-meson

BuildRequires:  meson >= 1.3.0
BuildRequires:  glib2-devel
BuildRequires:  python3
BuildRequires:  cargo
BuildRequires:  rust
BuildRequires:  gcc
BuildRequires:  zstd
BuildRequires:  gjs
BuildRequires:  dbus-daemon
BuildRequires:  python3-gobject
BuildRequires:  python3-cairo
BuildRequires:  librsvg2
BuildRequires:  python3-numpy
BuildRequires:  python3-pillow
BuildRequires:  firewalld-filesystem
BuildRequires:  systemd-rpm-macros
Requires:       gnome-shell >= 51
Requires:       gdm
Requires:       gjs
Requires:       gtk4
Requires:       libadwaita
Recommends:     webkitgtk6.0
Recommends:     fuse-sshfs
Recommends:     nautilus-python
Recommends:     poppler-glib
Recommends:     ddcutil
Recommends:     fwupd
Requires:       python3
Requires:       python3-gobject
Requires:       gstreamer1-plugins-good
Requires:       pipewire-gstreamer
Requires:       polkit
Requires:       dconf
Requires:       NetworkManager >= 1.58
Requires:       iproute
Requires:       iw
Requires:       nftables
Requires(post): firewalld-filesystem
Requires(postun): firewalld-filesystem
Recommends:     plymouth-plugin-two-step plymouth-scripts plymouth-theme-spinner
Recommends:     python3-openvino
Recommends:     tesseract tesseract-langpack-eng

%description
Andromeda brings an Android-style desktop to GNOME Shell. Its extension preferences
configure the desktop and its administrator helper configures the login screen.
The user session and GDM share the packaged system-wide extension.

%prep
%autosetup
metadata_version=$(%{__python3} -I -c 'import json; print(json.load(open("metadata.json"))["version"])')
if [ "%{release}" != "${metadata_version}%{?dist}" ]; then
    echo 'RPM Release must match the version in metadata.json.' >&2
    exit 1
fi
tar --zstd -xf %{SOURCE1} -C connect

%build
%meson -Dconnect=enabled
%meson_build

%install
%meson_install
install -Dm0644 /dev/null "%{buildroot}%{_datadir}/andromeda/packaged-rpm"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/andromeda-rambler.py"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/andromeda-voice.py"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/rambler_cleanup.py"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/andromeda_pip.py"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/andromeda-model-server.py"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/data/model-server.json"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/lib/modelServer.js"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/data/rambler-requirements.txt"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/data/voice-requirements.txt"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/lib/translationVoice.js"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/lib/rewrite.js"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/lib/selectedText.js"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/lib/quickInsertRewrite.js"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/lib/quickInsertSheet.js"
test -f "%{buildroot}%{_datadir}/gnome-shell/extensions/andromeda@kent/lib/clipboardPaste.js"
# A source checkout can omit either signed browser artifact.
: > browser-files.list
if test -f browser/andromeda-stash.crx || test -f browser/andromeda-stash.xpi; then
    echo '%dir /usr/share/andromeda/browser' >> browser-files.list
fi
if test -f browser/andromeda-stash.crx; then
    cat >> browser-files.list <<'EOF'
/usr/share/andromeda/browser/andromeda-stash.crx
/usr/share/chromium/extensions/capgaddkbamplhgooopknikmbilgjdgd.json
/usr/share/microsoft-edge/extensions/capgaddkbamplhgooopknikmbilgjdgd.json
EOF
fi
if test -f browser/andromeda-stash.xpi; then
    echo '/usr/share/andromeda/browser/andromeda-stash.xpi' >> browser-files.list
    echo '%config(noreplace) /etc/firefox/policies/policies.json' >> browser-files.list
fi
tools/connect-licenses.sh --install %{buildroot}%{_licensedir}/%{name}/connect-vendor > /dev/null

%check
tools/helper-test.sh
test -x "%{buildroot}%{_libexecdir}/andromeda-connectd"
probe_dir=$(mktemp -d)
trap 'rm -rf -- "$probe_dir"' EXIT
dbus-run-session -- %{__python3} -I tools/package-wifi-direct-test.py \
    "%{buildroot}%{_libexecdir}/andromeda-connectd" "$probe_dir"

%post
if [ -e /run/ostree-booted ]; then
    # Keep the fixed daily wallpaper in the deployment. The per-machine
    # calendar service skips its read-only directory when booted.
    cp -- "%{_datadir}/andromeda/andromeda-outline.xml" "%{_datadir}/backgrounds/andromeda/andromeda-outline.xml" || :
    # NetworkManager, firewalld and udev read the shipped files at boot.
    # A fresh layer has no old Wi-Fi grant to migrate; login setup can migrate
    # an older manual install. Plymouth stays stock.
    exit 0
fi
# Adopt an existing helper copy without retaining permission to delete RPM files.
rm -f -- "%{_datadir}/gnome-shell/extensions/andromeda@kent/.andromeda-admin-copy"
rm -f -- "%{_datadir}/sounds/andromeda-os/.andromeda-managed"
rm -f -- "%{_libexecdir}/andromeda/.andromeda-helper-installed"
rm -f -- "%{_datadir}/andromeda/andromeda-prism-ember.xml"
rm -f -- "%{_datadir}/backgrounds/andromeda/andromeda-prism-ember.xml"
rm -f -- "%{_datadir}/backgrounds/andromeda/prism-light.jxl"
rm -f -- "%{_datadir}/backgrounds/andromeda/prism-dark.jxl"
rm -f -- "%{_datadir}/backgrounds/andromeda/ember-light.jxl"
rm -f -- "%{_datadir}/backgrounds/andromeda/ember-dark.jxl"
"%{_libexecdir}/andromeda/andromeda-admin" migrate-wifi-direct
"%{_libexecdir}/andromeda/andromeda-admin" refresh-boot-animation || :
/usr/bin/nmcli general reload conf || :
/usr/bin/udevadm trigger --subsystem-match=hidraw --action=change || :
%firewalld_reload
%{__python3} -I "%{_libexecdir}/andromeda/wallpaper-calendar.py" \
    "%{_datadir}/andromeda/andromeda-outline.xml" \
    "%{_datadir}/backgrounds/andromeda/andromeda-outline.xml"

%preun
# rpm-ostree does not run this on removal. Run Uninstall in Andromeda first.
if [ "$1" -eq 0 ]; then
    "%{_libexecdir}/andromeda/andromeda-admin" purge --package-erase || "%{_libexecdir}/andromeda/andromeda-admin" remove || :
fi

%postun
if [ "$1" -eq 0 ] && [ ! -e /run/ostree-booted ]; then
    %firewalld_reload
    /usr/bin/nmcli general reload conf || :
fi

%files -f browser-files.list
%license LICENSE NOTICE.md
%license %{_licensedir}/%{name}/connect-vendor
%{_datadir}/gnome-shell/extensions/andromeda@kent/
%{_datadir}/glib-2.0/schemas/20_andromeda.gschema.override
%dir %{_datadir}/backgrounds/andromeda
%{_datadir}/backgrounds/andromeda/andromeda-outline-day.jxl
%{_datadir}/backgrounds/andromeda/prism-beta-outline-light.jxl
%{_datadir}/backgrounds/andromeda/prism-beta-outline-dark.jxl
%{_datadir}/backgrounds/andromeda/ember-beta-outline-light.jxl
%{_datadir}/backgrounds/andromeda/ember-beta-outline-dark.jxl
%ghost %attr(0644,root,root) %{_datadir}/backgrounds/andromeda/andromeda-outline.xml
%{_datadir}/gnome-background-properties/andromeda.xml
%{_datadir}/sounds/andromeda-os/
%{_datadir}/icons/Andromeda/
%dir %{_datadir}/andromeda
%{_datadir}/andromeda/packaged-rpm
%{_datadir}/andromeda/andromeda-outline.xml
%dir %{_libexecdir}/andromeda
%{_libexecdir}/andromeda/andromeda-admin
%{_libexecdir}/andromeda/paths.json
%{_libexecdir}/andromeda/treehash.py
%{_libexecdir}/andromeda/verify.py
%{_libexecdir}/andromeda/browser_packages.py
%{_libexecdir}/andromeda/install-greeter-assets.js
%{_libexecdir}/andromeda/greeterTheme.js
%{_libexecdir}/andromeda/wallpaper-calendar.py
%{_unitdir}/andromeda-wallpaper.service
%{_unitdir}/graphical.target.wants/andromeda-wallpaper.service
%if "%{_libexecdir}" != "/usr/libexec"
%dir /usr/libexec/andromeda
%endif
/usr/libexec/andromeda/andromeda-stash-host
/usr/libexec/andromeda/andromeda-update
/etc/chromium/native-messaging-hosts/io.github.kentallenduke.andromeda_stash.json
/etc/opt/chrome/native-messaging-hosts/io.github.kentallenduke.andromeda_stash.json
%config(noreplace) /etc/opt/chrome/policies/managed/00-andromeda-stash.json
/etc/opt/edge/native-messaging-hosts/io.github.kentallenduke.andromeda_stash.json
%{_libdir}/mozilla/native-messaging-hosts/io.github.kentallenduke.andromeda_stash.json
/usr/libexec/andromeda/andromeda-wifi-direct
/usr/libexec/andromeda/andromeda-wifi-direct-access
/usr/libexec/andromeda/49-andromeda-wifi-direct.rules
%{_libexecdir}/andromeda-admin
%{_libexecdir}/andromeda-connectd
%{_datadir}/dbus-1/services/org.gnome.Andromeda.Connect.service
%{_userunitdir}/andromeda-connectd.service
%{_userunitdir}/andromeda-wifi-direct-add.service
%{_userunitdir}/andromeda-wifi-direct-del.service
%dir %{_userunitdir}/org.gnome.Shell@.service.d
%{_userunitdir}/org.gnome.Shell@.service.d/50-andromeda-malloc.conf
%{_prefix}/lib/firewalld/zones/andromeda-quickshare.xml
%config %{_sysconfdir}/NetworkManager/conf.d/50-andromeda-quickshare.conf
%{_datadir}/polkit-1/actions/io.github.kentallenduke.Andromeda.policy
%{_udevrulesdir}/70-andromeda-logitech-bolt.rules
%ghost %attr(0644,root,root) %{_sysconfdir}/polkit-1/rules.d/49-andromeda-wifi-direct.rules
# The helper creates the greeter child with the installing user's ownership.
%dir %attr(0755,root,root) %{_sharedstatedir}/andromeda
