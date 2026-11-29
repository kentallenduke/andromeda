#!/usr/bin/env python3
"""Render the standalone Computer or Apps page on a Wayland display, including headless Mutter."""
import argparse
from contextlib import nullcontext
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import traceback
from unittest.mock import patch

# GTK's PyGObject override initializes GTK on import.
os.environ['GSETTINGS_BACKEND'] = 'memory'
sys.dont_write_bytecode = True

import gi

gi.require_version('Adw', '1')
gi.require_version('GioUnix', '2.0')
gi.require_version('Graphene', '1.0')
gi.require_version('Gtk', '4.0')
from gi.repository import Adw, Gio, GioUnix, GLib, Graphene, Gtk

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'nautilus'))

from files_computer.apps_fixture import APPS
from files_computer.apps_page import AppsGridPage
from files_computer.drives import Drive, DriveModel, DriveTarget, Group, SHOW_SYSTEM_KEY, Usage
from files_computer.pins import set_pins
from files_computer.settings import Settings
from files_computer.window import ComputerWindow

GB = 10 ** 9


class FixturePhones:
    def start(self, _changed):
        pass

    def stop(self):
        pass

    def list(self, _cancellable, callback):
        callback([('pixel', 'Pixel', True, 'sftp://pixel/files', True)])


class FixtureModel(DriveModel):
    def __init__(self):
        super().__init__(phones=FixturePhones())
        self.drives = [
            (Drive('root', 'File System', uri='file:///', path='/', device='/dev/mapper/luks-root',
                   fs_type='btrfs', caption='EG6 KIOXIA 512GB · Btrfs · Encrypted'),
             Usage(120 * GB, 512 * GB)),
            (Drive('swap', 'Swap', swap=Usage(6 * GB, 8 * GB)), None),
            (Drive('data', 'Data', uri='file:///mnt/data', path='/mnt/data'),
             Usage(410 * GB, 512 * GB)),
            (Drive('usb', 'USB Drive', uri='file:///media/USB', path='/media/USB',
                   icon='drive-removable-media', removable=True, can_eject=True),
             Usage(7 * GB, 128 * GB)),
            (Drive('sd', 'SD Card', icon='drive-removable-media', mounted=False, removable=True,
                   can_mount=True), None),
            (Drive('disc', 'Installation Disc', uri='file:///media/disc', path='/media/disc',
                   device='/dev/loop0', fs_type='iso9660', icon='media-optical', can_unmount=True),
             Usage(0, 4 * GB)),
            (Drive('nas', 'Shared Files', uri='smb://server/shared', icon='folder-remote',
                   can_unmount=True), Usage(1600 * GB, 2000 * GB)),
        ]
        self.usage = {drive.id: usage for drive, usage in self.drives}
        self.usage['phone:pixel'] = Usage(24 * GB, 128 * GB)

    def _read_drives(self, _cancellable, callback):
        callback([DriveTarget(drive) for drive, _usage in self.drives])

    def query_usage(self, target, _cancellable, callback):
        callback(self.usage[target.info.id])


def fixture_apps(directory):
    infos = []
    for app_id, (name, icon, _size, _source) in APPS.items():
        desktop = Path(directory, app_id)
        desktop.write_text(f'[Desktop Entry]\nType=Application\nName={name}\nIcon={icon}\nExec=/usr/bin/true\n',
                           encoding='utf-8')
        infos.append(GioUnix.DesktopAppInfo.new_from_filename(str(desktop)))
    return infos


def render(args, settings=None, pin_count=0):
    gtk_settings = Gtk.Settings.get_default()
    if gtk_settings is None:
        raise RuntimeError('A Wayland display is required')
    Adw.init()
    gtk_settings.set_property('gtk-xft-dpi', round(96 * 1024 * args.text_scale))
    scheme = Adw.ColorScheme.FORCE_DARK if args.scheme == 'dark' else Adw.ColorScheme.FORCE_LIGHT
    Adw.StyleManager.get_default().set_color_scheme(scheme)

    if args.page == 'apps':
        page = AppsGridPage()
        toolbar = Adw.ToolbarView(content=page)
        toolbar.add_top_bar(Adw.HeaderBar(title_widget=Adw.WindowTitle(title='Apps')))
        window = Adw.Window(title='Apps', content=toolbar, default_width=args.width, default_height=540)
        fixed_hostname = nullcontext()
    else:
        window = ComputerWindow(settings, FixtureModel(), default_width=args.width,
                                default_height=round(1000 * max(1, args.text_scale)))
        fixed_hostname = patch.object(window.page, '_read_hostname', lambda _cancellable: window.page._set_device_header(
            vendor='Dell Inc.', model='XPS 13 DX13260', icon='computer-laptop', chassis='laptop'))
    paintable = Gtk.WidgetPaintable.new(window)
    loop = GLib.MainLoop()
    frames = 0
    saved = False
    timeout_id = 0
    tick_id = 0

    def expired():
        nonlocal timeout_id
        timeout_id = 0
        print(f'{window.get_title()} window did not render in time', file=sys.stderr)
        loop.quit()
        return GLib.SOURCE_REMOVE

    def tick(widget, _clock):
        nonlocal frames, saved, tick_id
        try:
            if args.page == 'computer':
                if len(window.page._pins) != pin_count or not window.page._groups[Group.PHONE][0].get_visible():
                    return GLib.SOURCE_CONTINUE
            elif page._filtered is None or page._filtered.get_n_items() != len(APPS):
                return GLib.SOURCE_CONTINUE
            frames += 1
            if frames < 3:
                return GLib.SOURCE_CONTINUE
            width, height = widget.get_width(), widget.get_height()
            if not width or not height:
                return GLib.SOURCE_CONTINUE
            snapshot = Gtk.Snapshot()
            paintable.snapshot(snapshot, width, height)
            node = snapshot.to_node()
            if node is None:
                return GLib.SOURCE_CONTINUE
            viewport = Graphene.Rect().init(0, 0, width, height)
            texture = window.get_renderer().render_texture(node, viewport)
            args.out.parent.mkdir(parents=True, exist_ok=True)
            if not texture.save_to_png(str(args.out)):
                raise RuntimeError(f'Could not save {args.out}')
            print(f'{args.out} ({texture.get_width()} × {texture.get_height()})')
            saved = True
        except Exception:
            traceback.print_exc()
        tick_id = 0
        loop.quit()
        return GLib.SOURCE_REMOVE

    tick_id = window.add_tick_callback(tick)
    timeout_id = GLib.timeout_add_seconds(15, expired)
    try:
        with fixed_hostname:
            window.present()
            loop.run()
    finally:
        if tick_id:
            window.remove_tick_callback(tick_id)
        if timeout_id:
            GLib.source_remove(timeout_id)
        paintable.set_widget(None)
        window.destroy()
    return 0 if saved else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--page', choices=('computer', 'apps'), default='computer')
    parser.add_argument('--scheme', choices=('light', 'dark'), default='light')
    parser.add_argument('--text-scale', type=float, default=1)
    parser.add_argument('--width', type=int, default=960)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    if not 0 < args.text_scale <= 10 or args.width <= 0:
        parser.error('--text-scale must be between 0 and 10 and --width must be positive')

    with TemporaryDirectory(prefix='andromeda-files-shot-') as directory:
        if args.page == 'apps':
            with patch.dict(os.environ, ANDROMEDA_FILES_FAKE_APPS='1'), patch.object(
                    Gio.AppInfo, 'get_all', return_value=fixture_apps(directory)):
                return render(args)
        subprocess.run(['glib-compile-schemas', '--strict', '--targetdir', directory,
                        str(ROOT / 'schemas')], check=True)
        settings = Settings(directory)
        settings.set(SHOW_SYSTEM_KEY, True)
        pins = [Path(directory, name) for name in ('Home', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos')]
        for path in pins:
            path.mkdir()
        set_pins(settings, [path.as_uri() for path in pins])
        return render(args, settings, len(pins))


if __name__ == '__main__':
    sys.exit(main())
