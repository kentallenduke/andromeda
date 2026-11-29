from datetime import datetime, timezone
import json
import math
import os
import re

import gi

gi.require_version('Adw', '1')
gi.require_version('Gdk', '4.0')
gi.require_version('Gtk', '4.0')
from gi.repository import Adw, Gdk, Gio, GLib, GObject, Gtk, Pango

from .callbacks import Signals, guarded
from .device import (
    COMPANY_SUFFIX, EXTENSION_DIR, HOSTNAME_BUS, HOSTNAME_PATH, device_model, device_title_caption,
    set_device_icon, trim_vendor,
)
from .drives import disk_caption, disk_line, read_root_disk

ABOUT_TITLE = 'About This Computer'
ABOUT_DESKTOP = 'gnome-about-panel.desktop'
SETTINGS_DESKTOP = 'org.gnome.Settings.desktop'
SWITCHEROO_BUS = 'net.hadess.SwitcherooControl'
SWITCHEROO_PATH = '/net/hadess/SwitcherooControl'
SHELL_BUS = 'org.gnome.Shell'
SHELL_PATH = '/org/gnome/Shell'
DISPLAY_BUS = 'org.gnome.Mutter.DisplayConfig'
DISPLAY_PATH = '/org/gnome/Mutter/DisplayConfig'
PCI_IDS = '/usr/share/hwdata/pci.ids'
HARDWARE = ('Model', 'Processor', 'Memory', 'Graphics', 'Display', 'Storage', 'Disk', 'Firmware')
SOFTWARE = ('Operating System', 'GNOME', 'Kernel', 'Windowing', 'Andromeda')


def processor_line(cpuinfo, count):
    match = re.search(r'^[ \t]*model name[ \t]*:([^\n]*)', cpuinfo, re.M)
    if match is None:
        return ''
    name = ' '.join(match[1].split()).replace('(R)', '®').replace('(TM)', '™')
    name = re.sub(r'\s*@\s*\d+(?:\.\d+)?\s*GHz$', '', name, flags=re.I)
    name = re.sub(r'(?:^|\s)CPU$', '', name, flags=re.I)
    return f'{name} × {count}' if name and count and count > 0 else name


def memory_line(meminfo):
    match = re.search(r'^MemTotal:[ \t]*(\d+)[ \t]+kB[ \t]*$', meminfo, re.M)
    if match is None or not (kib := int(match[1])):
        return ''
    gib = 1024 ** 2
    return f'{(kib + gib - 1) // gib} GB'


def gpu_name(name):
    name = ' '.join(name.split())
    company = re.match(rf'(.+?{COMPANY_SUFFIX})(?: \[[^\[\]]+\](?= ))?(?: |$)', name, re.I)
    vendor = trim_vendor(company[1]) if company else ''
    codename = name[company.end():] if company else name
    marketing = re.fullmatch(r'(.*?)\s*\[([^\[\]]+)\]', codename)
    if marketing and (label := marketing[2].strip()):
        code = marketing[1].strip()
        return f'{label} ({code})' if code else label
    return ' '.join(filter(None, (vendor, codename)))


def graphics_line(gpus):
    ordered = sorted(gpus or (), key=lambda gpu: not gpu.get('Default'))
    names = (gpu_name(gpu.get('Name') or '') for gpu in ordered)
    return ' · '.join(filter(None, names))


def pci_gpu_name(pci_ids, uevent):
    pci_id = re.search(r'^PCI_ID=([0-9a-f]{4}):([0-9a-f]{4})$', uevent, re.I | re.M)
    if pci_id is None:
        return ''
    vendor_id, device_id = (value.lower() for value in pci_id.groups())
    vendor = ''
    for line in pci_ids.splitlines():
        if not line or line.startswith('#'):
            continue
        if not line.startswith('\t'):
            if vendor:
                break
            if line.startswith(f'{vendor_id}  '):
                vendor = line[6:].strip()
        elif vendor and line.startswith(f'\t{device_id}  '):
            return gpu_name(f'{vendor} {line[7:].strip()}')
    return ''


def display_line(width_mm, height_mm, width, height, scale):
    if min(width_mm, height_mm, width, height, scale) <= 0:
        return ''
    inches = math.hypot(width_mm, height_mm) / 25.4
    return f'{inches:.1f}-inch · {round(width * scale)} × {round(height * scale)}'


def firmware_line(version, date_us):
    version = (version or '').strip()
    if not date_us or date_us < 0:
        return version
    try:
        month = datetime.fromtimestamp(date_us // 1_000_000, timezone.utc).strftime('%B %Y')
    except (OverflowError, OSError, ValueError):
        return version
    return f'{version} ({month})' if version else month


def storage_line(total, fs_type, encrypted=False):
    size = GLib.format_size(total) if total > 0 else ''
    return ' · '.join(filter(None, (size, disk_caption(fs_type, encrypted=encrypted))))


def extension_version(metadata):
    try:
        values = json.loads(metadata)
    except ValueError:
        return ''
    if not isinstance(values, dict):
        return ''
    name = values.get('version-name')
    if isinstance(name, str) and name.strip():
        return name.strip()
    version = values.get('version')
    return str(version) if type(version) is int else ''


def copy_text(title, rows):
    return '\n'.join([title, *(f'{label}: {value}' for label, value in rows if value)])


def root_mount(mountinfo):
    for line in mountinfo.splitlines():
        prefix, sep, suffix = line.partition(' - ')
        fields, fs = prefix.split(), suffix.split()
        if sep and len(fields) >= 6 and fields[4] == '/' and len(fs) >= 2:
            fs_type, device = fs[:2]
            device = re.sub(r'\\([0-7]{3})', lambda match: chr(int(match[1], 8)), device)
            return fs_type, device
    return '', ''


def _read_proxy(bus_type, name, path, cancellable, callback):
    @guarded
    def ready(_source, result):
        try:
            proxy = Gio.DBusProxy.new_for_bus_finish(result)
        except GLib.Error:
            proxy = None
        if not cancellable.is_cancelled():
            callback(proxy)

    Gio.DBusProxy.new_for_bus(bus_type, Gio.DBusProxyFlags.DO_NOT_CONNECT_SIGNALS, None,
                             name, path, name, cancellable, ready)


def _property(proxy, name, default=''):
    value = proxy.get_cached_property(name) if proxy is not None else None
    return value.unpack() if value is not None else default


def _load_text(path, cancellable, callback):
    @guarded
    def ready(file, result):
        try:
            _, contents, _ = file.load_contents_finish(result)
        except GLib.Error:
            contents = b''
        if not cancellable.is_cancelled():
            callback(contents.decode(errors='replace'))

    Gio.File.new_for_path(str(path)).load_contents_async(cancellable, ready)


def _read_filesystem(cancellable, callback):
    @guarded
    def ready(file, result):
        try:
            info = file.query_filesystem_info_finish(result)
        except GLib.Error:
            info = None
        if not cancellable.is_cancelled() and info is not None:
            callback(info.get_attribute_uint64('filesystem::size'), info.get_attribute_string('filesystem::type'))

    Gio.File.new_for_path('/').query_filesystem_info_async(
        'filesystem::size,filesystem::type', GLib.PRIORITY_DEFAULT, cancellable, ready)


def _read_drm_graphics(cancellable, callback):
    directory = Gio.File.new_for_path('/sys/class/drm')
    cards = []

    def read_cards(pci_ids):
        if not pci_ids:
            return
        ordered = iter(sorted(cards, key=lambda name: int(name[4:])))

        def next_card():
            if (card := next(ordered, None)) is not None:
                _load_text(f'/sys/class/drm/{card}/device/uevent', cancellable, card_ready)

        def card_ready(uevent):
            if name := pci_gpu_name(pci_ids, uevent):
                callback(name)
            else:
                next_card()

        next_card()

    @guarded
    def batch_ready(enumerator, result):
        try:
            files = enumerator.next_files_finish(result)
        except GLib.Error:
            files = []
        if files and not cancellable.is_cancelled():
            cards.extend(file.get_name() for file in files if re.fullmatch(r'card[0-9]+', file.get_name()))
            enumerator.next_files_async(32, GLib.PRIORITY_DEFAULT, cancellable, batch_ready)
            return
        enumerator.close_async(GLib.PRIORITY_DEFAULT, None, None)
        if cards and not cancellable.is_cancelled():
            _load_text(PCI_IDS, cancellable, read_cards)

    @guarded
    def listed(file, result):
        try:
            enumerator = file.enumerate_children_finish(result)
        except GLib.Error:
            return
        if cancellable.is_cancelled():
            enumerator.close_async(GLib.PRIORITY_DEFAULT, None, None)
        else:
            enumerator.next_files_async(32, GLib.PRIORITY_DEFAULT, cancellable, batch_ready)

    directory.enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                                       GLib.PRIORITY_DEFAULT, cancellable, listed)


def _read_display(parent, cancellable, callback):
    display = parent.get_display() if parent is not None else Gdk.Display.get_default()
    if display is None:
        return
    monitors = list(display.get_monitors())
    if not monitors:
        return

    def show(monitor):
        geometry = monitor.get_geometry()
        callback(display_line(monitor.get_width_mm(), monitor.get_height_mm(),
                              geometry.width, geometry.height, monitor.get_scale()))

    built_in = next((monitor for monitor in monitors
                     if (monitor.get_connector() or '').startswith(('eDP-', 'LVDS-'))), None)
    if built_in is not None or parent is None or len(monitors) == 1:
        show(built_in or monitors[0])
        return
    if display.__gtype__.name == 'GdkX11Display':
        gi.require_version('GdkX11', '4.0')
        from gi.repository import GdkX11

        show(GdkX11.X11Display.get_primary_monitor(display) or monitors[0])
        return

    surface = parent.get_surface()
    fallback = (display.get_monitor_at_surface(surface) if surface is not None else None) or monitors[0]

    @guarded
    def state_ready(proxy, result):
        try:
            _, _, logical, _ = proxy.call_finish(result).unpack()
        except GLib.Error:
            logical = ()
        if not cancellable.is_cancelled():
            connectors = {spec[0] for _x, _y, _scale, _transform, primary, specs, _props in logical
                          if primary for spec in specs}
            show(next((monitor for monitor in monitors if monitor.get_connector() in connectors), fallback))

    def proxy_ready(proxy):
        if proxy is None or proxy.get_name_owner() is None:
            show(fallback)
        else:
            proxy.call('GetCurrentState', None, Gio.DBusCallFlags.NONE, 5000, cancellable, state_ready)

    # GDK exposes no primary monitor for Wayland. Match Mutter's primary by connector.
    _read_proxy(Gio.BusType.SESSION, DISPLAY_BUS, DISPLAY_PATH, cancellable, proxy_ready)


class _AboutLayout(Gtk.LayoutManager):
    __gtype_name__ = 'AndromedaAboutLayout'

    def do_get_request_mode(self, _widget):
        return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH

    def do_measure(self, widget, orientation, for_size):
        child = widget.get_child()
        if child is None:
            return 0, 0, -1, -1
        minimum, natural, min_baseline, nat_baseline = child.measure(orientation, for_size)
        if orientation == Gtk.Orientation.HORIZONTAL:
            width = round(Adw.LengthUnit.to_px(Adw.LengthUnit.SP, 400, widget.get_settings()))
            natural = max(minimum, width)
        return minimum, natural, min_baseline, nat_baseline

    def do_allocate(self, widget, width, height, baseline):
        if (child := widget.get_child()) is not None:
            child.allocate(width, height, baseline, None)


class AboutDialog(Adw.Dialog):
    __gtype_name__ = 'AndromedaAboutComputer'

    def __init__(self, parent, release, launch_desktop_app):
        # Breakpoints replace the inferred minimum but leave the natural size in use.
        super().__init__(title=ABOUT_TITLE, follows_content_size=True, width_request=320, height_request=200)
        self._launch_desktop_app = launch_desktop_app
        self._cancellable = Gio.Cancellable()
        self._signals = Signals()
        self._rows = {}
        self._groups = []

        display = parent.get_display() if parent is not None else Gdk.Display.get_default()
        self._device_icon = Gtk.Image(pixel_size=128, valign=Gtk.Align.START)
        set_device_icon(self._device_icon, display, '', '')
        self._device_title = Gtk.Label(label='Computer', xalign=0, wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR)
        self._device_title.add_css_class('title-1')
        os_label = Gtk.Label(label=release, xalign=0, visible=bool(release), wrap=True,
                             wrap_mode=Pango.WrapMode.WORD_CHAR)
        os_label.add_css_class('dim-label')
        header = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        header.append(self._device_title)
        header.append(os_label)

        sections = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        sections.append(header)
        grid = Gtk.Grid(row_spacing=4, column_spacing=12)
        sections.append(grid)
        row = 0
        for title, labels in (('Hardware', HARDWARE), ('Software', SOFTWARE)):
            heading = Gtk.Label(label=title, xalign=0, margin_top=12 if row else 0, visible=False)
            heading.add_css_class('heading')
            heading.add_css_class('dim-label')
            grid.attach(heading, 0, row, 2, 1)
            self._groups.append((heading, labels))
            row += 1
            for label in labels:
                name = Gtk.Label(label=label, xalign=1, valign=Gtk.Align.START, visible=False)
                name.add_css_class('dim-label')
                value = Gtk.Label(xalign=0, valign=Gtk.Align.START, selectable=True, wrap=False,
                                  ellipsize=Pango.EllipsizeMode.END, hexpand=True, visible=False)
                grid.attach(name, 0, row, 1, 1)
                grid.attach(value, 1, row, 1, 1)
                self._rows[label] = (name, value)
                row += 1

        buttons = Adw.WrapBox(align=0, child_spacing=8, line_spacing=8)
        for label, callback in (('Copy Details', self._copy), ('More Info…', self._more_info)):
            button = Gtk.Button(label=label)
            button.add_css_class('pill')
            buttons.append(button)
            self._signals.connect(button, 'clicked', callback)
        sections.append(buttons)

        columns = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=24,
                          margin_top=24, margin_bottom=24, margin_start=24, margin_end=24)
        columns.append(self._device_icon)
        # The details prefer 400 sp but can still shrink on narrow windows.
        columns.append(Adw.Bin(child=sections, layout_manager=_AboutLayout(), hexpand=True))
        scroll = Gtk.ScrolledWindow(hscrollbar_policy=Gtk.PolicyType.NEVER, propagate_natural_width=True,
                                    propagate_natural_height=True, child=columns)
        self._toasts = Adw.ToastOverlay(child=scroll)
        toolbar = Adw.ToolbarView(content=self._toasts)
        toolbar.add_top_bar(Adw.HeaderBar())
        self.set_child(toolbar)

        narrow = Adw.Breakpoint.new(Adw.BreakpointCondition.parse('max-width: 420sp'))
        narrow.add_setter(columns, 'orientation', Gtk.Orientation.VERTICAL)
        narrow.add_setter(self._device_icon, 'halign', Gtk.Align.CENTER)
        narrow.add_setter(self._device_icon, 'pixel-size', 96)
        self.add_breakpoint(narrow)

        self._signals.connect(self, 'closed', self._closed)
        self._set_row('Operating System', release)
        self._set_row('Kernel', os.uname().release)
        backend = display.__gtype__.name
        self._set_row('Windowing', {'GdkWaylandDisplay': 'Wayland', 'GdkX11Display': 'X11'}.get(backend, ''))

    def load(self, parent, root):
        cancel = self._cancellable
        _read_proxy(Gio.BusType.SYSTEM, HOSTNAME_BUS, HOSTNAME_PATH, cancel, self._hostname_ready)
        _read_proxy(Gio.BusType.SYSTEM, SWITCHEROO_BUS, SWITCHEROO_PATH, cancel, self._graphics_ready)
        _read_proxy(Gio.BusType.SESSION, SHELL_BUS, SHELL_PATH, cancel,
                    lambda proxy: self._set_row('GNOME', _property(proxy, 'ShellVersion')))
        _load_text('/proc/cpuinfo', cancel, lambda text: self._set_row('Processor', processor_line(text, os.cpu_count())))
        _load_text('/proc/meminfo', cancel, lambda text: self._set_row('Memory', memory_line(text)))
        _load_text(EXTENSION_DIR / 'metadata.json', cancel,
                   lambda text: self._set_row('Andromeda', extension_version(text)))
        _read_display(parent, cancel, lambda value: self._set_row('Display', value))
        self._load_storage(root)

    def _set_row(self, label, value):
        name, detail = self._rows[label]
        visible = bool(value)
        detail.set_label(value)
        name.set_visible(visible)
        detail.set_visible(visible)
        for heading, labels in self._groups:
            if label in labels:
                heading.set_visible(any(self._rows[name][1].get_visible() for name in labels))
                break

    def _hostname_ready(self, proxy):
        pretty, vendor, model, icon, chassis = (
            _property(proxy, key) for key in ('PrettyHostname', 'HardwareVendor', 'HardwareModel', 'IconName', 'Chassis')
        )
        title, _ = device_title_caption(pretty, vendor, model)
        self._device_title.set_label(title)
        set_device_icon(self._device_icon, self.get_display(), chassis, icon)
        self._set_row('Model', device_model(vendor, model) if pretty.strip() else '')
        self._set_row('Firmware', firmware_line(_property(proxy, 'FirmwareVersion'),
                                                _property(proxy, 'FirmwareDate', 0)))
        if kernel := _property(proxy, 'KernelRelease').strip():
            self._set_row('Kernel', kernel)

    def _graphics_ready(self, proxy):
        if names := graphics_line(_property(proxy, 'GPUs', ())):
            self._set_row('Graphics', names)
        else:
            _read_drm_graphics(self._cancellable, lambda value: self._set_row('Graphics', value))

    def _load_storage(self, root):
        cancel = self._cancellable
        total = 0
        fs_type = root.fs_type if root is not None else ''
        encrypted = root.encrypted if root is not None else False

        def update():
            self._set_row('Storage', storage_line(total, fs_type, encrypted))

        def size_ready(size, fs):
            nonlocal total, fs_type
            total = size
            fs_type = fs_type or fs or ''
            update()

        def disk_ready(model, vendor, is_encrypted):
            nonlocal encrypted
            encrypted = is_encrypted
            self._set_row('Disk', disk_line(model, vendor))
            update()

        def mount_ready(text):
            nonlocal fs_type
            fs, device = root_mount(text)
            fs_type = fs or fs_type
            update()
            read_root_disk(device, cancel, disk_ready)

        update()
        _read_filesystem(cancel, size_ready)
        if root is not None:
            self._set_row('Disk', root.disk_model)
        else:
            _load_text('/proc/self/mountinfo', cancel, mount_ready)

    @guarded
    def _copy(self, _button):
        rows = ((label, value.get_label()) for label, (_, value) in self._rows.items() if value.get_visible())
        text = copy_text(self._device_title.get_label(), rows)
        self.get_display().get_clipboard().set(GObject.Value(str, text))
        self._toasts.add_toast(Adw.Toast.new('Copied'))

    @guarded
    def _more_info(self, _button):
        try:
            if not self._launch_desktop_app(ABOUT_DESKTOP):
                self._launch_desktop_app(SETTINGS_DESKTOP)
        finally:
            self.close()

    def _closed(self, _dialog):
        self._cancellable.cancel()
        self._signals.clear()


def present_about(parent, release, root, launch_desktop_app):
    dialog = AboutDialog(parent, release, launch_desktop_app)
    dialog.present(parent)
    dialog.load(parent, root)
