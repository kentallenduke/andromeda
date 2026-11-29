#!/usr/bin/env python3
"""Run a command with a fake Apps service on its nested session bus."""

import os
from pathlib import Path
import sys

from gi.repository import Gio, GLib

from files_computer.apps_fixture import APPS, REMOVABLE_ID, SYSTEM_ID, UNKNOWN_ID
from files_computer.apps_proxy import BUS_NAME, OBJECT_PATH, SHELL_NAME

TEST_INTERFACE = f'{BUS_NAME}.Test'
XML = f'''<node>
  <interface name="{BUS_NAME}">
    <method name="CanUninstall">
      <arg type="s" direction="in"/><arg type="b" direction="out"/><arg type="s" direction="out"/>
    </method>
    <method name="Uninstall"><arg type="s" direction="in"/></method>
    <method name="GetAppState">
      <arg type="s" direction="in"/><arg type="b" direction="out"/><arg type="b" direction="out"/>
      <arg type="b" direction="out"/><arg type="b" direction="out"/>
      <arg type="b" direction="out"/><arg type="b" direction="out"/>
      <arg name="can_favorite" type="b" direction="out"/>
    </method>
    <method name="NewWindow"><arg type="s" direction="in"/></method>
    <method name="CloseApp"><arg type="s" direction="in"/></method>
    <method name="ShowDetails"><arg type="s" direction="in"/></method>
    <method name="SetFavorite"><arg type="s" direction="in"/><arg type="b" direction="in"/></method>
    <signal name="Uninstalled"><arg type="s"/></signal>
    <signal name="AppStateChanged"><arg type="s"/></signal>
  </interface>
  <interface name="{TEST_INTERFACE}">
    <method name="GetUninstallCalls"><arg type="as" direction="out"/></method>
    <method name="GetMenuCalls"><arg type="a(ssb)" direction="out"/></method>
    <method name="EmitUninstalled"><arg type="s" direction="in"/></method>
  </interface>
</node>'''


def main(command):
    if os.environ.get('ANDROMEDA_FILES_FAKE_APPS') != '1' or not command:
        raise SystemExit('Run the fake Apps service with ANDROMEDA_FILES_FAKE_APPS=1 and a command')
    home = Path(os.environ['HOME']).resolve()
    runtime = Path(os.environ['XDG_RUNTIME_DIR']).resolve()
    data = Path(os.environ['XDG_DATA_HOME'])
    if (not runtime.name.startswith('afn.') or (home != runtime / 'home' and not home.name.startswith('afn-home.'))
            or data != home / '.local' / 'share' or data.resolve() != data):
        raise SystemExit('The fake Apps service needs the private HOME from tools/files-nested.sh')
    connection = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    calls = []
    menu_calls = []
    running = {REMOVABLE_ID}
    favorites = set()

    def state_changed(app_id):
        connection.emit_signal(None, OBJECT_PATH, BUS_NAME, 'AppStateChanged', GLib.Variant('(s)', (app_id,)))

    def method(_connection, _sender, _path, _interface, name, parameters, invocation):
        if name == 'GetUninstallCalls':
            invocation.return_value(GLib.Variant('(as)', (calls,)))
            return
        if name == 'GetMenuCalls':
            invocation.return_value(GLib.Variant('(a(ssb))', (menu_calls,)))
            return
        app_id, *arguments = parameters.unpack()
        if app_id not in APPS:
            invocation.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', 'Unknown fixture app')
            return
        if name == 'CanUninstall':
            ok = app_id == REMOVABLE_ID
            invocation.return_value(GLib.Variant('(bs)', (ok, 'flatpak-user' if ok else 'none')))
        elif name == 'Uninstall':
            calls.append(app_id)
            invocation.return_value(None)
        elif name == 'GetAppState':
            # The fake knows about customization only for the private fixtures.
            user_entry = data / 'applications' / app_id
            try:
                fields = set(user_entry.read_text().splitlines())
            except FileNotFoundError:
                fields = set()
            customized = any(f'X-Andromeda-Custom{suffix}=true' in fields for suffix in ('', '-Name', '-Icon'))
            active = app_id in running
            invocation.return_value(GLib.Variant('(bbbbbbb)', (active, app_id in favorites, customized,
                                                               app_id == REMOVABLE_ID, active, True, app_id != UNKNOWN_ID)))
        elif name in ('NewWindow', 'CloseApp', 'ShowDetails', 'SetFavorite'):
            if name == 'NewWindow' and app_id not in running:
                invocation.return_dbus_error('org.freedesktop.DBus.Error.Failed', 'The fixture cannot open a new window')
                return
            if name == 'SetFavorite' and app_id == UNKNOWN_ID:
                invocation.return_dbus_error('org.freedesktop.DBus.Error.Failed', 'Favorites are locked for this fixture')
                return
            on = arguments[0] if arguments else False
            menu_calls.append((name, app_id, on))
            if name == 'SetFavorite':
                (favorites.add if on else favorites.discard)(app_id)
                state_changed(app_id)
            elif name == 'CloseApp':
                running.discard(app_id)
                state_changed(app_id)
            invocation.return_value(None)
        elif name == 'EmitUninstalled':
            connection.emit_signal(None, OBJECT_PATH, BUS_NAME, 'Uninstalled', parameters)
            invocation.return_value(None)

    node = Gio.DBusNodeInfo.new_for_xml(XML)
    for interface in node.interfaces:
        connection.register_object(OBJECT_PATH, interface, method, None, None)
    for name in (SHELL_NAME, BUS_NAME):
        reply = connection.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                                     'RequestName', GLib.Variant('(su)', (name, 4)),
                                     GLib.VariantType.new('(u)'), Gio.DBusCallFlags.NONE, 5000, None)
        if reply.unpack() != (1,):
            raise SystemExit(f'{name} already has an owner')

    user_entries = data / 'applications'
    system_data = data / 'fixture' / 'apps-system'
    system_entries = system_data / 'applications'
    for entries in (user_entries, system_entries):
        if entries.resolve() != entries:
            raise SystemExit('Fixture application directories must be inside the private data directory')
        entries.mkdir(parents=True, exist_ok=True)
    for app_id, (name, icon, _size, source) in APPS.items():
        # Bridge exercises an override of a system entry. Keep the other fixtures user-owned.
        entries = system_entries if app_id == SYSTEM_ID else user_entries
        with (entries / app_id).open('x', encoding='utf-8') as entry:
            entry.write(f'[Desktop Entry]\nType=Application\nName={name}\nIcon={icon}\nExec=/usr/bin/true\n')
            if app_id == REMOVABLE_ID:
                entry.write('Actions=Fixture;\n')
            if source == 'flatpak':
                entry.write(f'X-Flatpak={app_id.removesuffix(".desktop")}\n')
            if app_id == REMOVABLE_ID:
                entry.write('\n[Desktop Action Fixture]\nName=Fixture Shortcut\nExec=/usr/bin/true\n')

    loop = GLib.MainLoop()
    launcher = Gio.SubprocessLauncher.new(Gio.SubprocessFlags.NONE)
    launcher.setenv('XDG_DATA_DIRS', os.pathsep.join([str(system_data), *GLib.get_system_data_dirs()]), True)
    child = launcher.spawnv(command)

    def exited(process, result):
        try:
            process.wait_finish(result)
        finally:
            loop.quit()

    child.wait_async(None, exited)
    loop.run()
    return child.get_exit_status() if child.get_if_exited() else 128 + child.get_term_sig()


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
