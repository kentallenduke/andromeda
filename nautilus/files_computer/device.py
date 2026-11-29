from pathlib import Path
import re

import gi

gi.require_version('Gtk', '4.0')
from gi.repository import Gio, GLib, Gtk

from .callbacks import guarded

HOSTNAME_BUS = 'org.freedesktop.hostname1'
HOSTNAME_PATH = '/org/freedesktop/hostname1'
EXTENSION_DIR = Path(__file__).resolve().parents[2]
COMPANY_SUFFIX = r'(?:, Inc\.| Inc\.| Corporation| Corp\.| Co\., Ltd\.| GmbH| Ltd\.)'


def trim_vendor(vendor):
    return re.sub(rf'{COMPANY_SUFFIX}$', '', ' '.join((vendor or '').split()), flags=re.I)


def device_model(vendor, model):
    vendor = trim_vendor(vendor)
    model = ' '.join((model or '').split())
    if model and vendor and not re.search(rf'(?<!\w){re.escape(vendor)}(?!\w)', model, re.I):
        model = f'{vendor} {model}'
    return model


def os_release(name, version):
    return ' '.join(part.strip() for part in (name, version) if part and part.strip())


def device_title_caption(pretty='', vendor='', model='', os_name='', version=''):
    pretty = (pretty or '').strip()
    model = device_model(vendor, model)
    release = os_release(os_name, version)
    return pretty or model or 'Computer', ' · '.join(filter(None, (model if pretty else '', release)))


def is_laptop_chassis(chassis):
    return chassis in ('laptop', 'convertible', 'tablet', 'handset')


def device_icon(chassis, icon_name, has_icon):
    if is_laptop_chassis(chassis):
        return Path('andromeda-laptop.svg')
    if (icon_name and not icon_name.endswith(('-symbolic', '-symbolic-ltr', '-symbolic-rtl'))
            and has_icon(icon_name)):
        return icon_name
    return 'computer'


def bundled_icon(filename, fallback):
    path = EXTENSION_DIR / 'icons' / filename
    return str(path) if path.is_file() else fallback


def computer_symbolic_icon(chassis):
    name = 'computer-symbolic'
    if is_laptop_chassis(chassis):
        name = bundled_icon('andromeda-files-laptop-symbolic.svg', name)
    return Gio.Icon.new_for_string(name)


def read_hostname(cancellable, ready):
    @guarded
    def finished(_source, result):
        try:
            proxy = Gio.DBusProxy.new_for_bus_finish(result)
        except GLib.Error:
            proxy = None
        if not cancellable.is_cancelled():
            ready(proxy)

    Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.DO_NOT_CONNECT_SIGNALS, None,
                             HOSTNAME_BUS, HOSTNAME_PATH, HOSTNAME_BUS, cancellable, finished)


def hostname_property(proxy, name):
    item = proxy.get_cached_property(name) if proxy is not None else None
    return item.get_string() if item is not None else ''


def set_full_color_icon(image, theme, name):
    # GThemedIcon adds a symbolic variant that GTK can prefer from a child theme.
    image.set_from_paintable(theme.lookup_icon(name, None, image.get_pixel_size(), image.get_scale_factor(),
                                               image.get_direction(), Gtk.IconLookupFlags.NONE))


def set_device_icon(image, display, chassis, icon_name):
    theme = Gtk.IconTheme.get_for_display(display)
    name = device_icon(chassis, icon_name, theme.has_icon)
    if isinstance(name, Path):
        name = bundled_icon(name, 'computer')
        if name != 'computer':
            image.set_from_gicon(Gio.Icon.new_for_string(name))
            return
    set_full_color_icon(image, theme, name)
