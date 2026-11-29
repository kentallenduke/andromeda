"""Installed desktop entries and sizes for the nested Files check."""

REMOVABLE_ID = 'org.gnome.Andromeda.Test.Zenith.desktop'
SYSTEM_ID = 'org.gnome.Andromeda.Test.Bridge.desktop'
UNKNOWN_ID = 'org.gnome.Andromeda.Test.Archive.desktop'

# Name, icon, bytes, source.
APPS = {
    UNKNOWN_ID: ('Archive', 'system-file-manager', None, None),
    SYSTEM_ID: ('Bridge', 'utilities-system-monitor', 250_000_000, 'package'),
    REMOVABLE_ID: ('Zenith', 'applications-graphics', 1_400_000_000, 'flatpak'),
}
